"""The voice manager: status and configuration, clips, defaults, profiles and the worker process.

The manager owns the one long-lived worker of the voice runtime. A speak request resolves its
voice inline, then from the named profile, then from the default profile, then from the saved
default; an inline voice never changes any saved state. A profile with no voice, or a clip with no
part, is unconfigured: it speaks only with an inline voice and cannot be made the default. While any
profile exists one is the default. A clip folder stays while a profile or the saved defaults name its
clip; once a write drops the last reference, and at server start for uploads never saved and
unchanged for SWEEP_AGE seconds, the folder goes to the trash or is deleted, by the server's
delete_to_trash setting. A save of a configured profile, whose model groups are ready, prepares its
voice in the worker in the background, so its next speak prepares nothing (ACC-VOICE-173). A profile
also carries an optional style hint, trimmed and at most STYLE_WORDS words; it is metadata, stored and
listed but never sent to the worker (ACC-VOICE-195). A speak request names the style that applies: its
own hint, else the profile's, else "neutral", and the answer carries it (ACC-VOICE-196). A speak
streams its WAV to the player from memory, so nothing is kept; with WAV retention on, the WAV stays
under the contents root for the saved keep time instead (ACC-VOICE-228, ACC-VOICE-233).
"""

import base64
import io
import json
import logging
import math
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid
import wave
from pathlib import Path

import json5
from send2trash import send2trash

from . import CACHE, CLIPS, CORE, DEFAULT_PRESET, DEFAULTS, ENHANCER, LOG, PRESETS, PROFILES, REFENHANCER, data_dir
from . import runtime
from .media import RATE, cut, decode, segment, write

OUTPUTS = ".jupyterlab-dictation-voice/outputs"  # under the contents root, where the player reads a kept WAV
EPHEMERAL = "ephemeral-voice-"  # the fallback WAV under OUTPUTS, deleted once its playback starts
SETTINGS = Path("@stellarshenson") / "jupyterlab-dictation-extension" / "plugin.jupyterlab-settings"
KEEP_HOURS = 72  # the default and the maximum of the WAV keep time
RELEASE_POLL = 0.2  # seconds between player status reads while a fallback WAV waits to start
RELEASE_WAIT = 300  # seconds; a playback that never starts leaves the file to the start sweep
RECEIVED = "received"  # the uploaded file as received, in its clip folder
CANDIDATES = "candidates.json"  # the candidate list of an upload, in its clip folder
SWEEP_AGE = 3600  # seconds; the start sweep keeps a younger unsaved upload, which another server's user may be editing
STYLE_WORDS = 100  # the cap of a profile's style hint
log = logging.getLogger(__name__)
SOURCES = ("predefined", "clone", "describe")
PRESET_NAMES = {preset["name"] for preset in PRESETS}
DEFAULT_VOICE = {
    "source": "predefined", "preset": DEFAULT_PRESET, "speed": 1.0, "pitch": 1.0, "enhance": True, "normalise": True,
}
# The steps of a voice preparation, in order, as the status names them.
STEPS = {"load": "Loading the voice models", "clean": "Cleaning the reference clip"}


def audio_file(folder, stem):
    """A clip folder's stored audio: stem.m4a, else stem.wav in a folder saved before the m4a files."""
    path = folder / f"{stem}.m4a"
    return path if path.is_file() else folder / f"{stem}.wav"


def _stream_name(data):
    """The audio player's status name for a streamed WAV: '<stream wav 48000 Hz 1 ch 16 bit 1.400 s>'."""
    with wave.open(io.BytesIO(data)) as audio:
        rate = audio.getframerate()
        return (
            f"<stream wav {rate} Hz {audio.getnchannels()} ch {audio.getsampwidth() * 8} bit "
            f"{audio.getnframes() / rate:.3f} s>"
        )


class VoiceManager:
    """The voice API's state: the files in the cache, the clips, the saved config and one worker process."""

    def __init__(self, root_dir, runner=None, delete_to_trash=True, settings_dir=None):
        self.root_dir = Path(root_dir)
        self.data = data_dir()
        self.clips_dir = self.data / CLIPS
        self.delete_to_trash = delete_to_trash
        self.settings_dir = Path(settings_dir) if settings_dir is not None else None
        self.runner = runner or self._run_worker
        self._worker = None
        self._lock = threading.Lock()  # one worker request at a time
        self._preparation = {}  # profile name to its voice preparation since the server started, kept in memory only

    def status(self):
        """The runtime status and each saved profile's voice preparation since the server started: preparing with
        the step that runs, ready, or failed with the error; a profile with no entry counts as ready."""
        return {**runtime.status(), "preparation": {name: dict(entry) for name, entry in self._preparation.items()}}

    def configure(self, model, accept_licence=False):
        return runtime.configure(model, accept_licence)

    def reset(self, model):
        """Delete one group's files and keep its licence acceptance; refused while a speech or a voice preparation
        holds the worker."""
        if not self._lock.acquire(blocking=False):
            raise runtime.AlreadyRunning("a speech or a voice preparation runs; reset the voice model after it ends")
        try:
            runtime.reset(model)
        finally:
            self._lock.release()

    def defaults(self):
        """The saved default voice, flags and default profile name; until a client saves one, anna at 1.0 with the
        enhancer and normalisation on. While any profile exists one is the default: the saved one, else the first
        (ACC-VOICE-166)."""
        path = self.data / DEFAULTS
        saved = json.loads(path.read_text("utf-8")) if path.is_file() else dict(DEFAULT_VOICE)
        names = list(self.profiles())
        if names and saved.get("default_profile") not in names:
            saved["default_profile"] = names[0]
        return saved

    def save_defaults(self, payload):
        """Save the default voice; the payload may name a ready saved profile as the default, and null only while
        no profile exists."""
        config = self._config(payload)
        before = self._referenced()
        profiles = self.profiles()
        previous = self.defaults().get("default_profile")
        if "default_profile" in payload:
            name = payload["default_profile"]
            if name is None and profiles:
                raise ValueError("while profiles exist one of them is the default; name the profile to make the default")
            if name is not None:
                if name not in profiles:
                    raise KeyError(f"unknown voice profile {name!r}")
                if lacks := self.lacks(profiles[name]):
                    raise RuntimeError(f"voice profile {name!r} is unconfigured: it has no {lacks}")
            config["default_profile"] = name
        elif previous is not None:
            config["default_profile"] = previous  # a save of the voice fields alone keeps the default profile
        self._write(self.data / DEFAULTS, config)
        self._remove_clips(before - self._referenced())
        return config

    def profiles(self):
        path = self.data / PROFILES
        return json.loads(path.read_text("utf-8")) if path.is_file() else {}

    @staticmethod
    def lacks(config):
        """What a profile's voice lacks, or None when it is complete: a preset, a description, or a clip with a
        candidate or the full reference (ACC-VOICE-150)."""
        if "source" not in config:
            return "voice (a preset, a description or a clip)"
        if config["source"] == "clone" and not config.get("full") and "candidate" not in config:
            return "candidate or full reference of its clip"
        return None

    def listed(self, config):
        """A profile as the API lists it: its fields, pitch 1.0 for one saved before pitch existed, and its status,
        computed on read, never stored."""
        return {**config, "pitch": config.get("pitch", 1.0), "status": "unconfigured" if self.lacks(config) else "ready"}

    def save_profile(self, name, payload):
        """Save a profile; one with no voice, or a clip with no part, is kept and lists as unconfigured. A
        configured one starts its voice preparation."""
        if not isinstance(name, str) or not name.strip():
            raise ValueError("a profile needs a name")
        config = self._config(payload, partial=True)
        before = self._referenced()
        profiles = self.profiles()
        profiles[name] = config
        self._write(self.data / PROFILES, profiles)
        self._remove_clips(before - self._referenced())
        self._prepare(name)
        return config

    def _prepare(self, name):
        """Start preparing a saved profile's voice in a background thread (ACC-VOICE-173). An unconfigured profile,
        or one whose model groups are not ready, gets no entry: Play downloads the groups first. A newer save or a
        delete replaces or drops the entry, and the older thread then stops before its next step; a rename moves the
        entry, so its thread runs on under the new name."""
        self._preparation.pop(name, None)
        try:
            resolved = self.resolve({"profile": name})
            self._check(resolved)
            resolved.pop("style")  # a prepare request carries no style either
        except RuntimeError:
            return
        steps = ["load", "clean"] if resolved["voice"].get("ref_enhance") else ["load"]
        entry = self._preparation[name] = {"state": "preparing", "step": STEPS[steps[0]], "error": None}
        threading.Thread(target=self._run_preparation, args=(name, entry, steps, resolved), daemon=True).start()

    def _run_preparation(self, name, entry, steps, resolved):
        """The thread: one worker request per step; each holds the worker as a speech does, so a speech waits."""
        try:
            for step in steps:
                if not any(current is entry for current in self._preparation.values()):
                    return
                entry.update(step=STEPS[step])
                answer = self.runner({"id": uuid.uuid4().hex, "action": "prepare", "step": step, **resolved})
                if not answer.get("ok"):
                    raise RuntimeError(answer.get("error") or "the voice worker failed")
            entry.update(state="ready", step=None)
        except Exception as error:  # the thread has no caller to raise to; status reports the error
            entry.update(state="failed", step=None, error=str(error))

    def delete_profile(self, name):
        """Delete a profile; a deleted default passes to the next profile in the list, or the previous one when it
        was last (ACC-VOICE-166)."""
        before = self._referenced()
        profiles = self.profiles()
        if name not in profiles:
            raise KeyError(f"unknown voice profile {name!r}")
        saved = self.defaults()
        names = list(profiles)
        del profiles[name]
        self._write(self.data / PROFILES, profiles)
        self._preparation.pop(name, None)
        if saved.get("default_profile") == name:
            index = names.index(name)
            if len(names) > 1:
                saved["default_profile"] = names[index + 1] if index + 1 < len(names) else names[index - 1]
            else:
                del saved["default_profile"]
            self._write(self.data / DEFAULTS, saved)
        self._remove_clips(before - self._referenced())

    def rename_profile(self, name, new_name):
        """Rename a profile, keeping its voice, its clip and its default status (ACC-VOICE-219); a blank name or one
        the list already holds is refused."""
        if not isinstance(new_name, str) or not new_name.strip():
            raise ValueError("a profile needs a name")
        profiles = self.profiles()
        if name not in profiles:
            raise KeyError(f"unknown voice profile {name!r}")
        if new_name in profiles:
            raise ValueError(f"voice profile {new_name!r} already exists")
        saved = self.defaults()
        renamed = {new_name if key == name else key: value for key, value in profiles.items()}
        self._write(self.data / PROFILES, renamed)
        if saved.get("default_profile") == name:
            saved["default_profile"] = new_name
            self._write(self.data / DEFAULTS, saved)
        if name in self._preparation:
            self._preparation[new_name] = self._preparation.pop(name)
        return renamed[new_name]

    def sweep(self):
        """At server start: remove the clip folders no profile and no saved default names, the uploads never saved,
        once the newest file of the folder is SWEEP_AGE seconds old; remove the fallback WAVs a crash left behind
        and the retained WAVs older than the keep time."""
        try:
            referenced = self._referenced()
        except ValueError:
            log.warning("voice clips not swept: the profiles or defaults file is not valid JSON")
            referenced = None  # an unreadable file may name any clip, so none is removed
        if referenced is not None:
            cutoff = time.time() - SWEEP_AGE
            old = {folder.name for folder in self.clips_dir.glob("*") if folder.is_dir()
                   and max(path.stat().st_mtime for path in (folder, *folder.iterdir())) < cutoff}
            self._remove_clips(old - referenced)
        for path in self.outputs().glob(f"{EPHEMERAL}*.wav"):
            path.unlink(missing_ok=True)  # a fallback lives only during its playback; a restart ends playback
        self._prune(self._retention()[1])

    def _referenced(self):
        """The clip ids the saved defaults and the profiles name."""
        return {config.get("clip") for config in (self.defaults(), *self.profiles().values())}

    def _remove_clips(self, clips):
        """Send each named clip folder to the trash when delete_to_trash is on, else delete it; only folders
        directly under the clips directory match, so a stored id can never reach outside it."""
        for folder in self.clips_dir.glob("*"):
            if folder.name in clips and folder.is_dir():
                try:
                    send2trash(str(folder)) if self.delete_to_trash else shutil.rmtree(folder)
                except OSError as error:  # the save stands; the next start sweep tries again
                    log.warning("voice clip %s not removed: %s", folder, error)

    def save_clip(self, body, name=None):
        """Decode an uploaded clip and keep the bytes as received beside its decoded copy and its
        candidates cut in gaps between words, both as m4a. The received file is named received, with the extension of
        the client's file name only when that extension is 1 to 5 ASCII letters or digits; the answer's
        path is its absolute path."""
        pcm = decode(io.BytesIO(body))
        clip_id = uuid.uuid4().hex
        folder = self.clips_dir / clip_id
        folder.mkdir(parents=True)
        suffix = Path(name or "").suffix
        if not re.fullmatch(r"\.[A-Za-z0-9]{1,5}", suffix):
            suffix = ""  # the client's name gives at most a plain extension, never a path
        received = folder / (RECEIVED + suffix)
        received.write_bytes(body)
        write(folder / "full.m4a", pcm)
        candidates = segment(pcm)
        for candidate in candidates:
            write(folder / f"candidate-{candidate['index']}.m4a", cut(pcm, candidate))
        (folder / CANDIDATES).write_text(json.dumps(candidates), "utf-8")
        return {
            "clip_id": clip_id, "duration": round(len(pcm) / 2 / RATE, 3), "candidates": candidates,
            "path": str(received.absolute()),
        }

    def clip(self, clip_id):
        """A stored clip's duration, candidates and path, as its upload answered them. A folder uploaded before
        the candidates were kept lists its candidate files, without times."""
        folder = self.clips_dir / clip_id
        if not folder.is_dir():
            raise KeyError(f"unknown voice clip {clip_id!r}")
        full = audio_file(folder, "full")
        duration = round(len(decode(str(full))) / 2 / RATE, 3)
        if (folder / CANDIDATES).is_file():
            candidates = json.loads((folder / CANDIDATES).read_text("utf-8"))
        else:
            found = (re.fullmatch(r"candidate-(\d+)\.wav", path.name) for path in folder.iterdir())
            candidates = [{"index": index} for index in sorted(int(match[1]) for match in found if match)]
        # A folder with no received file, from before it was kept, shows its decoded copy.
        received = next(folder.glob(RECEIVED + "*"), full)
        return {"clip_id": clip_id, "duration": duration, "candidates": candidates, "path": str(received.absolute())}

    def resolve(self, payload):
        """The worker voice, speed and flags: inline, then the named profile, the default profile and the saved
        default; and the style the speech is rephrased in: the request's hint over the profile's, else "neutral".
        The style is metadata: no worker request carries it (ACC-VOICE-196)."""
        saved = self.defaults()
        name = payload.get("profile") or saved.get("default_profile")
        profile = {}
        if name:
            profiles = self.profiles()
            if name not in profiles:
                raise KeyError(f"unknown voice profile {name!r}")
            profile = profiles[name]
            # An unconfigured profile never falls back to the saved voice; only a voice in the request completes it
            if (lacks := self.lacks(profile)) and not self._inline(payload).get("source"):
                raise RuntimeError(f"voice profile {name!r} is unconfigured: it has no {lacks}")
        merged = {**DEFAULT_VOICE}
        for layer in (saved, profile, self._inline(payload)):
            if layer.get("clip") is not None and layer["clip"] != merged.get("clip"):
                merged.pop("full", None)
                merged.pop("candidate", None)
            if layer.get("full"):
                merged.pop("candidate", None)
            elif "candidate" in layer:
                merged.pop("full", None)
            merged.update(layer)
        for factor in ("speed", "pitch"):
            if factor in payload:
                merged[factor] = payload[factor]
        config = self._config(merged)
        if config["source"] == "predefined":
            voice = {"type": "preset", "name": config["preset"]}
        elif config["source"] == "clone":
            folder = self.clips_dir / config["clip"]
            path = audio_file(folder, "full" if config.get("full") else f"candidate-{config['candidate']}")
            voice = {"type": "reference", "path": str(path), "ref_enhance": config["ref_enhance"]}
        else:
            voice = {"type": "describe", "description": config["description"]}
        hint = str(payload.get("style") or "").strip()
        style = hint or profile.get("style") or "neutral"
        return {
            "voice": voice, "speed": config["speed"], "pitch": config["pitch"], "enhance": config["enhance"],
            "normalise": config["normalise"], "style": style,
        }

    def speak(self, payload, player):
        """Generate the text in the resolved voice and hand the WAV to the audio extension's player: streamed from
        memory by default, so nothing is kept (ACC-VOICE-233), or kept under the contents root for the keep time
        with WAV retention on (ACC-VOICE-228). The answer carries the style the speech is rephrased in
        (ACC-VOICE-196)."""
        text = payload.get("text")
        if not isinstance(text, str) or not text.strip():
            raise ValueError("the text to speak is empty")
        resolved = self.resolve(payload)  # an unconfigured profile is refused whatever the model's state
        self._check(resolved)
        style = resolved.pop("style")  # for the caller, never for the worker
        retain, hours = self._retention()
        request = {"id": uuid.uuid4().hex, "action": "speak", "text": text, **resolved}
        if not retain:
            request["memory"] = True  # the default stream path writes no WAV at all
        answer = self.runner(request)
        if not answer.get("ok"):
            raise RuntimeError(answer.get("error") or "the voice worker failed")
        if retain:
            path = answer["path"]
            state = player.play(path)
            self._prune(hours, state)
            return {"path": path, "seconds": answer.get("seconds"), "style": style}
        data = base64.b64decode(answer["wav"])
        if hasattr(player, "play_bytes"):
            player.play_bytes(data)
            path = _stream_name(data)
        else:
            ephemeral = self.outputs() / f"{EPHEMERAL}{uuid.uuid4().hex}.wav"
            ephemeral.parent.mkdir(parents=True, exist_ok=True)
            ephemeral.write_bytes(data)
            try:
                player.play(str(ephemeral))
            except Exception:
                ephemeral.unlink(missing_ok=True)
                raise
            self._release(player, str(ephemeral))
            path = str(ephemeral)
        return {"path": path, "seconds": answer.get("seconds"), "style": style}

    @staticmethod
    def _check(resolved):
        """Raise RuntimeError while a model group the resolved voice needs is not ready."""
        state = runtime.status()
        if not state["usable"]:
            raise RuntimeError("the voice model is not ready; configure it first")
        if resolved["enhance"] and not state["enhancer"]["usable"]:
            raise RuntimeError("the voice enhancer is not ready; configure it first")
        if resolved["voice"].get("ref_enhance") and not (
            state["refenhancer"]["usable"] and state["refenhancer_licence_accepted"]
        ):
            raise RuntimeError(
                f"reference enhancement needs the {REFENHANCER['name']}; download it and accept its licence, "
                "or turn reference enhancement off"
            )

    def outputs(self):
        """The contents-root directory whose WAVs the audio extension plays."""
        return self.root_dir / OUTPUTS

    def _retention(self):
        """The saved WAV retention switch and its keep time in hours; an absent file or key means off and 72 hours."""
        saved = {}
        if self.settings_dir is not None:
            path = self.settings_dir / SETTINGS
            try:
                saved = json5.loads(path.read_text("utf-8")) if path.is_file() else {}
            except (OSError, ValueError) as error:
                log.warning("voice WAV retention settings not read: %s", error)
        keep = saved.get("retainHours", KEEP_HOURS)
        try:
            keep = min(max(float(keep), 1), KEEP_HOURS)
        except (TypeError, ValueError):
            keep = KEEP_HOURS
        return saved.get("retainWavs") is True, keep

    def _prune(self, hours, state=None):
        """Delete retained WAVs older than the keep time, never one the player holds in its playing or queue list;
        with no state, as at server start, the keep time is the only rule (ACC-VOICE-231)."""
        cutoff = time.time() - hours * 3600
        held = set()
        if state is not None:
            held = {os.path.realpath(entry["path"]) for entry in state["playing"] + state["queue"]}
        for path in self.outputs().glob("voice-*.wav"):
            try:
                if path.stat().st_mtime < cutoff and os.path.realpath(path) not in held:
                    path.unlink()
            except OSError:
                pass

    def _release(self, player, path):
        """Delete a fallback WAV one poll after a status read saw the path leave the player's queue; the poll
        sleep gives paplay the same start grace the player keeps for it, since the queue drops before the file is
        opened. A status read that raises, and a wait that expires with the path still queued, end the thread and
        leave the file to the start sweep."""
        def release():
            deadline = time.time() + RELEASE_WAIT
            while time.time() < deadline:
                try:
                    queued = any(
                        os.path.realpath(entry["path"]) == os.path.realpath(path)
                        for entry in player.status()["queue"]
                    )
                except Exception:  # the player answered nothing; the start sweep removes the file
                    return
                if not queued:
                    time.sleep(RELEASE_POLL)
                    break
                time.sleep(RELEASE_POLL)
            else:
                return  # the wait expired with the path still queued; the start sweep removes the file
            try:
                os.unlink(path)
            except OSError:
                pass

        threading.Thread(target=release, daemon=True).start()

    @staticmethod
    def _write(path, value):
        path.parent.mkdir(parents=True, exist_ok=True)
        part = path.with_name(path.name + ".part")
        part.write_text(json.dumps(value, indent=2), "utf-8")
        part.replace(path)

    @staticmethod
    def _speed(value, name="speed"):
        try:
            speed = float(value)
        except (TypeError, ValueError):
            raise ValueError(f"{name} must be a number")
        if not math.isfinite(speed) or speed <= 0:
            raise ValueError(f"{name} must be a positive number")
        return speed

    def _config(self, payload, partial=False):
        """A stored voice config: the source, that source's fields, a positive speed and pitch, 1.0 when missing,
        and the enhancer and normalisation flags. partial, for a profile, keeps a config with no voice or a clip
        with no part, and keeps its style hint trimmed, absent when empty and refused over STYLE_WORDS words."""
        if not isinstance(payload, dict):
            raise ValueError("a voice config must be an object")
        enhance = payload.get("enhance", True)
        if not isinstance(enhance, bool):
            raise ValueError("enhance must be true or false")
        normalise = payload.get("normalise", True)
        if not isinstance(normalise, bool):
            raise ValueError("normalise must be true or false")
        ref_enhance = payload.get("ref_enhance", False)
        if not isinstance(ref_enhance, bool):
            raise ValueError("ref_enhance must be true or false")
        source = payload.get("source")
        if source is None:
            source = (
                "describe" if payload.get("description")
                else "clone" if payload.get("clip")
                else None if partial and not payload.get("preset")
                else "predefined"
            )
        if source is not None and source not in SOURCES:
            raise ValueError(f"unknown voice source {source!r}")
        config = {
            "source": source,
            "speed": self._speed(payload.get("speed", 1.0)),
            "pitch": self._speed(payload.get("pitch", 1.0), "pitch"),
            "enhance": enhance,
            "normalise": normalise,
        }
        if source is None:
            del config["source"]  # no voice yet: the profile lists as unconfigured
        elif source == "predefined":
            preset = payload.get("preset") or DEFAULT_PRESET
            if preset not in PRESET_NAMES:
                raise ValueError(f"unknown preset {preset!r}")
            config["preset"] = preset
        elif source == "clone":
            clip = payload.get("clip")
            if not isinstance(clip, str) or not clip or clip in (".", "..") or "/" in clip or "\\" in clip:
                raise ValueError("a clip voice needs a clip id")
            config["clip"] = clip
            config["ref_enhance"] = ref_enhance
            if payload.get("full"):
                config["full"] = True
            elif "candidate" in payload or not partial:
                try:
                    candidate = int(payload.get("candidate", 1))
                except (TypeError, ValueError):
                    raise ValueError("a candidate number must be an integer")
                if candidate < 1:
                    raise ValueError("a candidate number starts at 1")
                config["candidate"] = candidate
            # a clip with no part yet must exist all the same
            folder = self.clips_dir / clip
            stem = f"candidate-{config['candidate']}" if "candidate" in config else "full"
            if not audio_file(folder, stem).is_file():
                listed = (
                    json.loads((folder / CANDIDATES).read_text("utf-8"))
                    if (folder / CANDIDATES).is_file() else None
                )
                if listed is not None and "candidate" in config:
                    if not listed:
                        raise ValueError("the clip has no part cut at silence; use the Full clip instead")
                    raise ValueError(
                        f"the clip has no part {config['candidate']}; it has {len(listed)} part"
                        f"{'' if len(listed) == 1 else 's'}; use the Full clip instead"
                    )
                raise ValueError(f"the clip file {stem}.m4a is missing; choose the Full clip or upload the clip again")
        else:
            description = str(payload.get("description") or "").strip()
            if not description:
                raise ValueError("a described voice needs a description")
            config["description"] = description
        if partial:  # a profile's style hint; the saved defaults carry none
            hint = str(payload.get("style") or "").strip()
            words = len(hint.split())
            if words > STYLE_WORDS:
                raise ValueError(f"a style hint holds at most {STYLE_WORDS} words; this one has {words}")
            if hint:
                config["style"] = hint
        return config

    @staticmethod
    def _inline(payload):
        """The voice fields a speak request carries itself; the field present names the source."""
        inline = {}
        if payload.get("describe") is not None:
            inline = {"source": "describe", "description": payload["describe"]}
        elif payload.get("clip") is not None:
            inline = {"source": "clone", "clip": payload["clip"]}
        elif payload.get("preset") is not None:
            inline = {"source": "predefined", "preset": payload["preset"]}
        elif payload.get("candidate") is not None or payload.get("full"):
            inline = {"source": "clone"}
        if inline.get("source") == "clone":
            if payload.get("full"):
                inline["full"] = True
            elif payload.get("candidate") is not None:
                inline["candidate"] = payload["candidate"]
        if "enhance" in payload:
            inline["enhance"] = payload["enhance"]
        if "normalise" in payload:
            inline["normalise"] = payload["normalise"]
        if "ref_enhance" in payload:
            inline["ref_enhance"] = payload["ref_enhance"]
        return inline

    def _start_worker(self):
        if not runtime.status()["usable"]:
            raise RuntimeError("the voice model is not ready")
        outputs = self.outputs()
        log = self.data / LOG
        log.parent.mkdir(parents=True, exist_ok=True)
        env = {
            **os.environ,
            "VOICE_CORE_DIR": str(CACHE / CORE["id"] / CORE["revision"]),
            "VOICE_ENHANCER_DIR": str(CACHE / ENHANCER["id"] / ENHANCER["revision"]),
            "VOICE_REFENHANCER_DIR": str(CACHE / REFENHANCER["id"] / REFENHANCER["revision"]),
            "VOICE_OUTPUT_DIR": str(outputs),
        }
        with open(log, "ab") as sink:  # the worker's stderr, appended across its restarts
            self._worker = subprocess.Popen(
                [sys.executable, "-m", "jupyterlab_dictation_extension.voice.worker"],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=sink,
                text=True,
                bufsize=1,
                env=env,
            )
        return self._worker

    def _stop_worker(self):
        if self._worker is not None:
            try:
                self._worker.stdin.close()
            except OSError:
                pass
            try:
                self._worker.wait(5)
            except subprocess.TimeoutExpired:
                self._worker.kill()
                self._worker.wait()
            self._worker = None

    def close(self):
        """Free the worker's memory after a reload, once the speeches that run or wait have their answers; a voice
        preparation stops before its next step."""
        self._preparation.clear()
        with self._lock:
            self._stop_worker()

    def _run_worker(self, request):
        """Send one request and read its answer; a worker that exited is started once more."""
        with self._lock:
            for attempt in (0, 1):
                try:
                    worker = self._worker or self._start_worker()
                    worker.stdin.write(json.dumps(request) + "\n")
                    worker.stdin.flush()
                    line = worker.stdout.readline()
                    if not line:
                        raise BrokenPipeError("the voice worker exited")
                    answer = json.loads(line)
                    if answer.get("id") != request["id"]:
                        raise ValueError("the voice worker answered another request")
                    return answer
                except (OSError, ValueError):
                    self._stop_worker()
                    if attempt:
                        raise
