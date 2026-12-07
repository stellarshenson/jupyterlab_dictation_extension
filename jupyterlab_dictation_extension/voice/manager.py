"""The voice manager: status and configuration, clips, defaults, profiles and the worker process.

The manager owns the one long-lived worker of the voice runtime. A speak request resolves its
voice inline, then from the named profile, then from the default profile, then from the saved
default; an inline voice never changes any saved state. A clip folder stays while a profile or the
saved defaults name its clip; once a write drops the last reference, and at server start for uploads
never saved and unchanged for SWEEP_AGE seconds, the folder goes to the trash or is deleted, by the
server's delete_to_trash setting.
"""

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

from send2trash import send2trash

from . import CACHE, CLIPS, CORE, DEFAULT_PRESET, DEFAULTS, ENHANCER, LOG, PRESETS, PROFILES, REFENHANCER, data_dir
from . import runtime
from .media import RATE, cut, decode, segment, write

OUTPUTS = ".jupyterlab-dictation-voice/outputs"  # under the contents root, where the player reads it
KEEP = 20  # generated WAVs kept under OUTPUTS
RECEIVED = "received"  # the uploaded file as received, in its clip folder
CANDIDATES = "candidates.json"  # the candidate list of an upload, in its clip folder
SWEEP_AGE = 3600  # seconds; the start sweep keeps a younger unsaved upload, which another server's user may be editing
log = logging.getLogger(__name__)
SOURCES = ("predefined", "clone", "describe")
PRESET_NAMES = {preset["name"] for preset in PRESETS}
DEFAULT_VOICE = {
    "source": "predefined", "preset": DEFAULT_PRESET, "speed": 1.0, "enhance": True, "normalise": True,
}


class VoiceManager:
    """The voice API's state: the files in the cache, the clips, the saved config and one worker process."""

    def __init__(self, root_dir, runner=None, delete_to_trash=True):
        self.root_dir = Path(root_dir)
        self.data = data_dir()
        self.clips_dir = self.data / CLIPS
        self.delete_to_trash = delete_to_trash
        self.runner = runner or self._run_worker
        self._worker = None
        self._lock = threading.Lock()  # one worker request at a time

    def status(self):
        return runtime.status()

    def configure(self, model, accept_licence=False):
        return runtime.configure(model, accept_licence)

    def reset(self, model):
        """Delete one group's files and keep its licence acceptance; refused while a speech holds the worker."""
        if not self._lock.acquire(blocking=False):
            raise runtime.AlreadyRunning("a speech runs; reset the voice model after it ends")
        try:
            runtime.reset(model)
        finally:
            self._lock.release()

    def defaults(self):
        """The saved default voice, flags and default profile name; until a client saves one, anna at 1.0 with the
        enhancer and normalisation on."""
        path = self.data / DEFAULTS
        return json.loads(path.read_text("utf-8")) if path.is_file() else dict(DEFAULT_VOICE)

    def save_defaults(self, payload):
        """Save the default voice; the payload may name a saved profile as the default, or null for none."""
        config = self._config(payload)
        before = self._referenced()
        previous = self.defaults().get("default_profile")
        if "default_profile" in payload:
            name = payload["default_profile"]
            if name is not None and name not in self.profiles():
                raise KeyError(f"unknown voice profile {name!r}")
            config["default_profile"] = name
        elif previous is not None:
            config["default_profile"] = previous  # a save of the voice fields alone keeps the default profile
        self._write(self.data / DEFAULTS, config)
        self._remove_clips(before - self._referenced())
        return config

    def profiles(self):
        path = self.data / PROFILES
        return json.loads(path.read_text("utf-8")) if path.is_file() else {}

    def save_profile(self, name, payload):
        if not isinstance(name, str) or not name.strip():
            raise ValueError("a profile needs a name")
        config = self._config(payload)
        before = self._referenced()
        profiles = self.profiles()
        first = not profiles
        profiles[name] = config
        self._write(self.data / PROFILES, profiles)
        if first:
            saved = self.defaults()
            if "default_profile" not in saved:
                saved["default_profile"] = name  # the first saved profile starts as the default
                self._write(self.data / DEFAULTS, saved)
        self._remove_clips(before - self._referenced())
        return config

    def delete_profile(self, name):
        before = self._referenced()
        profiles = self.profiles()
        if name not in profiles:
            raise KeyError(f"unknown voice profile {name!r}")
        del profiles[name]
        self._write(self.data / PROFILES, profiles)
        saved = self.defaults()
        if saved.pop("default_profile", None) == name:
            self._write(self.data / DEFAULTS, saved)  # a deleted profile cannot stay the default
        self._remove_clips(before - self._referenced())

    def sweep(self):
        """At server start: remove the clip folders no profile and no saved default names, the uploads never saved,
        once the newest file of the folder is SWEEP_AGE seconds old."""
        try:
            referenced = self._referenced()
        except ValueError:
            log.warning("voice clips not swept: the profiles or defaults file is not valid JSON")
            return  # an unreadable file may name any clip, so none is removed
        cutoff = time.time() - SWEEP_AGE
        old = {folder.name for folder in self.clips_dir.glob("*") if folder.is_dir()
               and max(path.stat().st_mtime for path in (folder, *folder.iterdir())) < cutoff}
        self._remove_clips(old - referenced)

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
        """Decode an uploaded clip and keep the bytes as received beside its decoded copy and its silence-bounded
        candidates. The received file is named received, with the extension of the client's file name only when
        that extension is 1 to 5 ASCII letters or digits."""
        pcm = decode(io.BytesIO(body))
        clip_id = uuid.uuid4().hex
        folder = self.clips_dir / clip_id
        folder.mkdir(parents=True)
        suffix = Path(name or "").suffix
        if not re.fullmatch(r"\.[A-Za-z0-9]{1,5}", suffix):
            suffix = ""  # the client's name gives at most a plain extension, never a path
        (folder / (RECEIVED + suffix)).write_bytes(body)
        write(folder / "full.wav", pcm)
        candidates = segment(pcm)
        for candidate in candidates:
            write(folder / f"candidate-{candidate['index']}.wav", cut(pcm, candidate))
        (folder / CANDIDATES).write_text(json.dumps(candidates), "utf-8")
        return {"clip_id": clip_id, "duration": round(len(pcm) / 2 / RATE, 3), "candidates": candidates}

    def clip(self, clip_id):
        """A stored clip's duration and candidates, as its upload answered them. A folder uploaded before the
        candidates were kept lists its candidate files, without times."""
        folder = self.clips_dir / clip_id
        if not folder.is_dir():
            raise KeyError(f"unknown voice clip {clip_id!r}")
        with wave.open(str(folder / "full.wav")) as audio:
            duration = round(audio.getnframes() / audio.getframerate(), 3)
        if (folder / CANDIDATES).is_file():
            candidates = json.loads((folder / CANDIDATES).read_text("utf-8"))
        else:
            found = (re.fullmatch(r"candidate-(\d+)\.wav", path.name) for path in folder.iterdir())
            candidates = [{"index": index} for index in sorted(int(match[1]) for match in found if match)]
        return {"clip_id": clip_id, "duration": duration, "candidates": candidates}

    def resolve(self, payload):
        """The worker voice, speed and flags: inline, then the named profile, the default profile and the saved default."""
        saved = self.defaults()
        name = payload.get("profile") or saved.get("default_profile")
        profile = {}
        if name:
            profiles = self.profiles()
            if name not in profiles:
                raise KeyError(f"unknown voice profile {name!r}")
            profile = profiles[name]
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
        if "speed" in payload:
            merged["speed"] = payload["speed"]
        config = self._config(merged)
        if config["source"] == "predefined":
            voice = {"type": "preset", "name": config["preset"]}
        elif config["source"] == "clone":
            folder = self.clips_dir / config["clip"]
            path = folder / ("full.wav" if config.get("full") else f"candidate-{config['candidate']}.wav")
            voice = {"type": "reference", "path": str(path), "ref_enhance": config["ref_enhance"]}
        else:
            voice = {"type": "describe", "description": config["description"]}
        return {"voice": voice, "speed": config["speed"], "enhance": config["enhance"], "normalise": config["normalise"]}

    def speak(self, payload, player):
        """Generate the text in the resolved voice and hand the WAV to the audio extension's player."""
        text = payload.get("text")
        if not isinstance(text, str) or not text.strip():
            raise ValueError("the text to speak is empty")
        state = runtime.status()
        if not state["usable"]:
            raise RuntimeError("the voice model is not ready; configure it first")
        request = {"id": uuid.uuid4().hex, "action": "speak", "text": text, **self.resolve(payload)}
        if request["enhance"] and not state["enhancer"]["usable"]:
            raise RuntimeError("the voice enhancer is not ready; configure it first")
        if request["voice"].get("ref_enhance") and not (
            state["refenhancer"]["usable"] and state["refenhancer_licence_accepted"]
        ):
            raise RuntimeError(
                f"reference enhancement needs the {REFENHANCER['name']}; download it and accept its licence, "
                "or turn reference enhancement off"
            )
        answer = self.runner(request)
        if not answer.get("ok"):
            raise RuntimeError(answer.get("error") or "the voice worker failed")
        path = answer["path"]
        player.play(path, mode="now")
        self._keep()
        return {"path": path, "seconds": answer.get("seconds")}

    def outputs(self):
        """The contents-root directory whose WAVs the audio extension plays."""
        return self.root_dir / OUTPUTS

    def _keep(self):
        """Drop all but the last generated WAVs."""
        files = sorted(self.outputs().glob("*.wav"), key=lambda path: path.stat().st_mtime, reverse=True)
        for path in files[KEEP:]:
            path.unlink()

    @staticmethod
    def _write(path, value):
        path.parent.mkdir(parents=True, exist_ok=True)
        part = path.with_name(path.name + ".part")
        part.write_text(json.dumps(value, indent=2), "utf-8")
        part.replace(path)

    @staticmethod
    def _speed(value):
        try:
            speed = float(value)
        except (TypeError, ValueError):
            raise ValueError("speed must be a number")
        if not math.isfinite(speed) or speed <= 0:
            raise ValueError("speed must be a positive number")
        return speed

    def _config(self, payload):
        """A stored voice config: the source, that source's fields, a positive speed and the enhancer and
        normalisation flags."""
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
            source = "describe" if payload.get("description") else "clone" if payload.get("clip") else "predefined"
        if source not in SOURCES:
            raise ValueError(f"unknown voice source {source!r}")
        config = {
            "source": source,
            "speed": self._speed(payload.get("speed", 1.0)),
            "enhance": enhance,
            "normalise": normalise,
        }
        if source == "predefined":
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
            else:
                try:
                    candidate = int(payload.get("candidate", 1))
                except (TypeError, ValueError):
                    raise ValueError("a candidate number must be an integer")
                if candidate < 1:
                    raise ValueError("a candidate number starts at 1")
                config["candidate"] = candidate
            wav = "full.wav" if config.get("full") else f"candidate-{config['candidate']}.wav"
            if not (self.clips_dir / clip / wav).is_file():
                raise ValueError(f"the clip file {wav} is missing; upload the clip again or use the Full clip (--full)")
        else:
            description = str(payload.get("description") or "").strip()
            if not description:
                raise ValueError("a described voice needs a description")
            config["description"] = description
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
        outputs.mkdir(parents=True, exist_ok=True)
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
