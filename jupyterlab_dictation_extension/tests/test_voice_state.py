"""The voice package's presets, models, licence, defaults, profiles and status; no network or model load."""

import base64
import json
import os
import threading
import time
from datetime import datetime
from pathlib import Path

import av
import onnxruntime
import pytest

from jupyterlab_dictation_extension.voice import CORE, DEFAULT_PRESET, ENHANCER, PRESETS, data_dir
from jupyterlab_dictation_extension.voice import runtime
from jupyterlab_dictation_extension.voice.manager import VoiceManager
from jupyterlab_dictation_extension.voice.media import RATE, decode
from jupyterlab_dictation_extension.voice.onnx import refenhance
from jupyterlab_dictation_extension.voice.onnx.clone import read_wav

from .test_voice_routes import wav_file
from .test_voice_segments import pcm, quiet, tone


@pytest.fixture
def data(tmp_path, monkeypatch):
    """A temporary voice data directory and model cache, selected the way the server selects them."""
    monkeypatch.setenv("JUPYTERLAB_DICTATION_VOICE_DIR", str(tmp_path))
    monkeypatch.setattr(runtime, "CACHE", tmp_path / "cache")
    return tmp_path


@pytest.fixture
def trashed(monkeypatch):
    """The paths send2trash is called with; nothing reaches the user's trash."""
    calls = []
    monkeypatch.setattr("jupyterlab_dictation_extension.voice.manager.send2trash", calls.append)
    return calls


def stored_clip(data, clip):
    """A clip folder with its full.m4a and a cached cleaned copy, as an upload and a ref_enhance speak leave it."""
    folder = data / "clips" / clip
    folder.mkdir(parents=True)
    (folder / "full.m4a").write_text("")
    (folder / "full.enhanced.m4a").write_text("")
    return folder


def clone(folder):
    return {"source": "clone", "clip": folder.name, "full": True}


def speak_wav(seconds=1.0):
    """A generated speech WAV as the worker would answer it."""
    return wav_file(pcm(tone(seconds)))


def saved_settings(data, **values):
    """The user settings directory holding a saved dictation settings file, written as JSON5 with a trailing
    comma so a reader of plain JSON fails."""
    directory = data / "user-settings"
    path = directory / "@stellarshenson" / "jupyterlab-dictation-extension" / "plugin.jupyterlab-settings"
    path.parent.mkdir(parents=True, exist_ok=True)
    body = ",\n".join(f'  "{key}": {json.dumps(value)}' for key, value in values.items())
    path.write_text("{\n" + body + ",\n}", "utf-8")
    return directory


def wav_answer(data, seconds=1.0):
    """The worker's answer to a streaming speak: the WAV bytes, base64-encoded."""
    def runner(request):
        return {"id": request["id"], "ok": True, "wav": base64.b64encode(data).decode("ascii"), "seconds": seconds}
    return runner


class StreamPlayer:
    """The audio extension's player with in-memory playback."""

    def __init__(self):
        self.played = []

    def play_bytes(self, data, mode="queue"):
        self.played.append((data, mode))


@pytest.fixture
def ready(data):
    """A cache holding every file of both model groups."""
    for model in (CORE, ENHANCER):
        folder = data / "cache" / model["id"] / model["revision"]
        folder.mkdir(parents=True)
        for name in model["files"]:
            (folder / name).write_text("")
    return data


def test_the_27_presets_and_the_published_models_acc_voice_104_presets():
    # The voices of presets.npz at the pinned revision: the six described ones first, the other 21 by name.
    assert [preset["name"] for preset in PRESETS] == [
        "anna", "alba", "bill_boerst", "caro_davy", "peter_yearsley", "stuart_bell",
        "azelma", "charles", "cosette", "daan", "eponine", "estelle", "eve", "fantine", "george", "giovanni", "jane",
        "javert", "jean", "juergen", "lola", "marius", "mary", "michael", "paul", "rafael", "vera",
    ]
    assert PRESETS[0] == {"name": "anna", "gender": "female", "description": "female"}
    assert PRESETS[1] == {"name": "alba", "gender": "female", "description": "female"}
    assert PRESETS[5] == {"name": "stuart_bell", "gender": "male", "description": "gravelly narrator"}
    assert PRESETS[6:] == [{"name": preset["name"]} for preset in PRESETS[6:]]
    assert DEFAULT_PRESET == "anna"
    assert (CORE["id"], CORE["name"]) == ("velvet-voice-small-onnx", "VelvetVoice small")
    assert (CORE["code_licence"], CORE["weights_licence"]) == ("Apache-2.0", "CC-BY-4.0")
    assert (CORE["repo"], CORE["revision"]) == (
        "stellars/velvet-voice-small-onnx", "635d4434a3602f9b65bfabc54b924c4a2a4a898d",
    )
    assert CORE["files"] == {
        "flow_lm_step.onnx": 80620931,
        "mimi_decoder.onnx": 137156326,
        "mimi_encoder.onnx": 39088730,
        "presets.npz": 102336562,
        "tokenizer.model": 59339,
        "granite_embedding.onnx": 192267737,
        "tokenizer.json": 3583228,
        "tokenizer_config.json": 20836,
        "special_tokens_map.json": 694,
        "library.npz": 56726442,
        "library.json": 3142718,
    }
    assert CORE["size"] == 615003543
    assert (ENHANCER["id"], ENHANCER["name"]) == ("lavasr-enhancer", "LavaSR enhancer")
    assert ENHANCER["files"] == {"enhancer.onnx": 56533356}
    assert ENHANCER["size"] == 56533356
    assert (ENHANCER["repo"], ENHANCER["revision"]) == (CORE["repo"], CORE["revision"])


def test_licence_acceptance_is_explicit_and_stored_acc_voice_109_licence(data):
    assert runtime.status()["licence_accepted"] is False
    with pytest.raises(runtime.LicenceNotAccepted):
        runtime.configure("core")
    with pytest.raises(runtime.LicenceNotAccepted):
        runtime.configure("core", "yes")  # only an explicit true accepts
    assert runtime.status()["licence_accepted"] is False

    runtime.accept_licence()
    state = json.loads((data / "state.json").read_text("utf-8"))
    assert state["licence_accepted"] is True
    assert datetime.fromisoformat(state["accepted_at"])
    assert runtime.status()["licence_accepted"] is True

    runtime.accept_licence()
    assert json.loads((data / "state.json").read_text("utf-8"))["accepted_at"] == state["accepted_at"]
    with pytest.raises(ValueError):
        runtime.configure("voice", True)  # an unknown model downloads nothing


def test_status_reports_each_model_group_acc_voice_115_status(data):
    assert data_dir() == data
    status = runtime.status()
    assert status["onnxruntime"] == onnxruntime.__version__
    assert (status["core"]["usable"], status["enhancer"]["usable"], status["usable"]) == (False, False, False)
    assert (status["core"]["files"], status["core"]["count"], status["core"]["bytes"]) == (0, 11, 0)
    assert status["core"]["total"] == CORE["size"]
    assert status["core"]["state"] == "absent"
    assert status["enhance"] is True

    core = data / "cache" / CORE["id"] / CORE["revision"]
    core.mkdir(parents=True)
    (core / "library.json").write_text("")
    status = runtime.status()
    assert (status["core"]["files"], status["core"]["bytes"], status["core"]["state"]) == (1, 3142718, "partial")
    assert status["usable"] is False

    for name in CORE["files"]:
        (core / name).write_text("")
    status = runtime.status()
    assert (status["core"]["usable"], status["enhancer"]["usable"], status["usable"]) == (True, False, True)
    assert status["core"]["state"] == "ready"


def test_defaults_round_trip_acc_voice_113_defaults(data):
    manager = VoiceManager(data)
    assert manager.defaults() == {
        "source": "predefined", "preset": "anna", "speed": 1.0, "pitch": 1.0, "enhance": True, "normalise": True,
    }
    saved = {
        "source": "predefined", "preset": "alba", "speed": 1.25, "pitch": 1.0, "enhance": False, "normalise": False,
    }
    assert manager.save_defaults(saved) == saved
    assert manager.defaults() == saved
    assert json.loads((data / "defaults.json").read_text("utf-8")) == saved


def test_profiles_round_trip_acc_voice_114_profiles(data):
    manager = VoiceManager(data)
    assert manager.profiles() == {}
    profile = {"source": "predefined", "preset": "stuart_bell", "speed": 0.9, "normalise": False}
    assert manager.save_profile("war", profile) == {**profile, "pitch": 1.0, "enhance": True}
    assert manager.profiles() == {"war": {**profile, "pitch": 1.0, "enhance": True}}
    manager.delete_profile("war")
    assert manager.profiles() == {}
    with pytest.raises(KeyError):
        manager.delete_profile("war")
    with pytest.raises(ValueError):
        manager.save_profile("war", {"source": "predefined", "normalise": "yes"})


def test_inline_over_profile_over_default_acc_voice_114_profiles(data):
    manager = VoiceManager(data)
    manager.save_defaults({"source": "predefined", "preset": "alba", "speed": 1.2, "default_profile": None})
    assert manager.resolve({"text": "hello"}) == {
        "voice": {"type": "preset", "name": "alba"}, "speed": 1.2, "pitch": 1.0, "enhance": True, "normalise": True,
        "style": "neutral",
    }
    manager.save_profile(
        "war", {"source": "predefined", "preset": "stuart_bell", "speed": 0.9, "enhance": False, "normalise": False}
    )

    assert manager.resolve({"text": "hello", "profile": "war"}) == {
        "voice": {"type": "preset", "name": "stuart_bell"}, "speed": 0.9, "pitch": 1.0, "enhance": False,
        "normalise": False, "style": "neutral",
    }
    assert manager.resolve({"text": "hello", "profile": "war", "preset": "caro_davy", "speed": 1.5, "normalise": True}) == {
        "voice": {"type": "preset", "name": "caro_davy"}, "speed": 1.5, "pitch": 1.0, "enhance": False,
        "normalise": True, "style": "neutral",
    }
    assert manager.resolve({"text": "hello", "profile": "war", "enhance": True})["enhance"] is True
    # A stored null default reads the first profile once one exists (ACC-VOICE-166).
    assert manager.defaults() == {
        "source": "predefined", "preset": "alba", "speed": 1.2, "pitch": 1.0, "enhance": True, "normalise": True,
        "default_profile": "war",
    }
    assert manager.profiles()["war"] == {
        "source": "predefined", "preset": "stuart_bell", "speed": 0.9, "pitch": 1.0, "enhance": False,
        "normalise": False,
    }
    with pytest.raises(KeyError):
        manager.resolve({"text": "hello", "profile": "missing"})


def test_the_default_profile_applies_when_no_profile_is_named_acc_voice_125_default_profile(data):
    manager = VoiceManager(data)
    manager.save_defaults({"source": "predefined", "preset": "alba", "speed": 1.2})
    manager.save_profile("setrakian", {"source": "predefined", "preset": "stuart_bell", "speed": 0.9})
    manager.save_profile("dijkstra", {"source": "predefined", "preset": "caro_davy", "speed": 1.1})

    # The first saved profile starts as the default profile.
    assert manager.defaults()["default_profile"] == "setrakian"
    assert manager.resolve({"text": "hello"}) == {
        "voice": {"type": "preset", "name": "stuart_bell"}, "speed": 0.9, "pitch": 1.0, "enhance": True,
        "normalise": True, "style": "neutral",
    }
    # While profiles exist the default profile cannot be cleared (ACC-VOICE-166).
    with pytest.raises(ValueError):
        manager.save_defaults({**manager.defaults(), "default_profile": None})
    assert manager.defaults()["default_profile"] == "setrakian"

    # An explicit profile beats the default profile, and inline fields beat both.
    assert manager.resolve({"text": "hello", "profile": "dijkstra"})["voice"] == {
        "type": "preset", "name": "caro_davy",
    }
    assert manager.resolve({"text": "hello", "preset": "anna", "speed": 1.5}) == {
        "voice": {"type": "preset", "name": "anna"}, "speed": 1.5, "pitch": 1.0, "enhance": True,
        "normalise": True, "style": "neutral",
    }

    with pytest.raises(KeyError):
        manager.save_defaults({**manager.defaults(), "default_profile": "missing"})
    # A deleted default passes to the next profile; the last one deleted leaves none (ACC-VOICE-166).
    manager.delete_profile("setrakian")
    assert manager.defaults()["default_profile"] == "dijkstra"
    manager.delete_profile("dijkstra")
    assert "default_profile" not in manager.defaults()
    assert manager.resolve({"text": "hello"})["voice"] == {"type": "preset", "name": "alba"}


def test_a_profile_saved_without_pitch_reads_1_and_a_pitch_that_is_not_positive_is_refused_acc_voice_170_pitch(data):
    manager = VoiceManager(data)
    # A profile and saved defaults written before pitch existed; no file is migrated.
    stored = {"war": {"source": "predefined", "preset": "stuart_bell", "speed": 0.9, "enhance": True, "normalise": True}}
    (data / "profiles.json").write_text(json.dumps(stored), "utf-8")
    (data / "defaults.json").write_text(json.dumps({
        "source": "predefined", "preset": "alba", "speed": 1.0, "enhance": True, "normalise": True,
        "default_profile": "war",
    }), "utf-8")

    assert manager.resolve({"text": "hello"})["pitch"] == 1.0
    assert manager.listed(manager.profiles()["war"])["pitch"] == 1.0
    assert json.loads((data / "profiles.json").read_text("utf-8")) == stored

    # A new profile takes 1.0; the stored pitch beats it, the inline pitch beats both for that request only.
    assert manager.save_profile("dijkstra", {"source": "predefined", "preset": "caro_davy"})["pitch"] == 1.0
    assert manager.save_profile("war", {**stored["war"], "pitch": 0.85})["pitch"] == 0.85
    assert manager.resolve({"text": "hello", "profile": "war"})["pitch"] == 0.85
    assert manager.resolve({"text": "hello", "profile": "war", "pitch": 0.9})["pitch"] == 0.9
    assert manager.profiles()["war"]["pitch"] == 0.85
    assert manager.save_defaults({"source": "predefined", "preset": "alba", "pitch": 1.1})["pitch"] == 1.1

    for value in (0, -1, "x", None, float("nan")):
        with pytest.raises(ValueError, match="pitch must be"):
            manager.save_profile("war", {**stored["war"], "pitch": value})
        with pytest.raises(ValueError, match="pitch must be"):
            manager.resolve({"text": "hello", "profile": "war", "pitch": value})
    assert manager.profiles()["war"]["pitch"] == 0.85


def test_a_bare_candidate_or_full_uses_the_saved_clip_acc_voice_106_refmode(data):
    manager = VoiceManager(data)
    clip = "a" * 32
    folder = data / "clips" / clip
    folder.mkdir(parents=True)
    (folder / "candidate-2.wav").write_text("")
    (folder / "full.wav").write_text("")
    manager.save_defaults({"source": "clone", "clip": clip, "candidate": 2, "speed": 1.0})

    assert manager.resolve({"text": "hello", "candidate": 2})["voice"] == {
        "type": "reference", "path": str(folder / "candidate-2.wav"), "ref_enhance": False,
    }
    assert manager.resolve({"text": "hello", "full": True})["voice"] == {
        "type": "reference", "path": str(folder / "full.wav"), "ref_enhance": False,
    }


def test_a_profile_candidate_beats_a_saved_full_clip_acc_voice_114_profiles(data):
    manager = VoiceManager(data)
    clip = "a" * 32
    folder = data / "clips" / clip
    folder.mkdir(parents=True)
    (folder / "full.wav").write_text("")
    (folder / "candidate-2.wav").write_text("")
    manager.save_defaults({"source": "clone", "clip": clip, "full": True, "speed": 1.0})
    manager.save_profile("war", {"source": "clone", "clip": clip, "candidate": 2, "speed": 1.0})

    assert manager.resolve({"text": "hello", "profile": "war"})["voice"] == {
        "type": "reference", "path": str(folder / "candidate-2.wav"), "ref_enhance": False,
    }


def test_an_inline_new_clip_resolves_candidate_one_acc_voice_106_refmode(data):
    manager = VoiceManager(data)
    saved, inline = "a" * 32, "b" * 32
    saved_folder = data / "clips" / saved
    saved_folder.mkdir(parents=True)
    (saved_folder / "candidate-2.wav").write_text("")
    manager.save_defaults({"source": "clone", "clip": saved, "candidate": 2, "speed": 1.0})
    folder = data / "clips" / inline
    folder.mkdir(parents=True)
    (folder / "candidate-1.wav").write_text("")

    assert manager.resolve({"text": "hello", "clip": inline})["voice"] == {
        "type": "reference", "path": str(folder / "candidate-1.wav"), "ref_enhance": False,
    }


def test_a_speak_streams_the_wav_and_writes_no_file_acc_voice_233_outputs_nokeep(ready):
    data = speak_wav()
    requests = []
    player = StreamPlayer()

    def runner(request):
        requests.append(request)
        return {"id": request["id"], "ok": True, "wav": base64.b64encode(data).decode("ascii"), "seconds": 1.0}

    manager = VoiceManager(ready, runner=runner)
    answer = manager.speak({"text": "Hello", "preset": "alba"}, player)

    assert requests[0]["memory"] is True
    assert player.played == [(data, "queue")]
    assert (answer["seconds"], answer["style"]) == (1.0, "neutral")
    assert answer["path"].startswith("<stream wav 48000 Hz 1 ch 16 bit ")
    assert list(ready.rglob("*.wav")) == []


def test_the_fallback_deletes_its_temporary_wav_as_soon_as_playback_starts_acc_voice_233_outputs_nokeep(ready):
    data = speak_wav()

    class Player:
        """The player without in-memory playback; it reports the fallback as playing at once."""
        def __init__(self):
            self.played = []
            self.existed = False

        def play(self, path, mode="queue"):
            self.existed = os.path.isfile(path)
            self.played.append(path)

        def status(self):
            entry = {"id": 1, "path": self.played[0], "position_s": 0.0}
            return {"paused": False, "stopped": False, "playing": [entry], "queue": []}

    player = Player()
    manager = VoiceManager(ready, runner=wav_answer(data))
    answer = manager.speak({"text": "Hello"}, player)

    assert player.existed is True  # the file was there when the player took it
    assert player.played == [answer["path"]]
    assert answer["path"].startswith(str(manager.outputs() / "ephemeral-voice-"))
    for _ in range(100):
        if not Path(answer["path"]).exists():
            break
        time.sleep(0.02)
    assert not Path(answer["path"]).exists()
    assert list(manager.outputs().glob("*.wav")) == []


def release_ends(player, quiet=5):
    """Wait until the player's status has not been read for quiet ticks, so the release thread has ended."""
    calls, still = 0, 0
    for _ in range(200):
        time.sleep(0.01)
        if player.calls != calls:
            calls, still = player.calls, 0
        elif calls:
            still += 1
            if still == quiet:
                return calls
    raise AssertionError("the release thread did not end")


def test_the_fallback_keeps_its_wav_when_the_wait_expires_with_it_still_queued_acc_voice_233_outputs_nokeep(
    ready, monkeypatch
):
    monkeypatch.setattr("jupyterlab_dictation_extension.voice.manager.RELEASE_POLL", 0.01)
    monkeypatch.setattr("jupyterlab_dictation_extension.voice.manager.RELEASE_WAIT", 0.05)

    class Player:
        """The player never starts the fallback: every poll still queues it."""

        def __init__(self):
            self.played, self.calls = [], 0

        def play(self, path, mode="queue"):
            self.played.append(path)

        def status(self):
            self.calls += 1
            return {"paused": False, "stopped": False, "playing": [],
                    "queue": [{"id": 1, "path": self.played[0]}]}

    player = Player()
    manager = VoiceManager(ready, runner=wav_answer(speak_wav()))
    answer = manager.speak({"text": "Hello"}, player)

    assert release_ends(player) > 0
    assert Path(answer["path"]).is_file()  # the start sweep removes it, never the release thread


def test_the_fallback_keeps_its_wav_when_a_status_read_raises_acc_voice_233_outputs_nokeep(ready, monkeypatch):
    monkeypatch.setattr("jupyterlab_dictation_extension.voice.manager.RELEASE_POLL", 0.01)
    monkeypatch.setattr("jupyterlab_dictation_extension.voice.manager.RELEASE_WAIT", 0.05)

    class Player:
        """The player is gone: every status read raises."""

        def __init__(self):
            self.played, self.calls = [], 0

        def play(self, path, mode="queue"):
            self.played.append(path)

        def status(self):
            self.calls += 1
            raise RuntimeError("the player is gone")

    player = Player()
    manager = VoiceManager(ready, runner=wav_answer(speak_wav()))
    answer = manager.speak({"text": "Hello"}, player)

    assert release_ends(player) == 1  # the thread ended on the first failed read, not at the wait
    assert Path(answer["path"]).is_file()


def test_the_fallback_stays_one_poll_after_the_player_starts_it_acc_voice_233_outputs_nokeep(ready, monkeypatch):
    monkeypatch.setattr("jupyterlab_dictation_extension.voice.manager.RELEASE_POLL", 0.1)
    monkeypatch.setattr("jupyterlab_dictation_extension.voice.manager.RELEASE_WAIT", 1.0)

    class Player:
        """The player starts the WAV on the second poll and opens the file half a poll later."""

        def __init__(self):
            self.played, self.calls, self.opened = [], 0, None

        def play(self, path, mode="queue"):
            self.played.append(path)

        def status(self):
            self.calls += 1
            if self.calls == 1:
                return {"paused": False, "stopped": False, "playing": [],
                        "queue": [{"id": 1, "path": self.played[0]}]}
            if self.calls == 2:
                threading.Thread(target=self.open, daemon=True).start()
            return {"paused": False, "stopped": False, "playing": [{"id": 1, "path": self.played[0]}],
                    "queue": []}

        def open(self):
            time.sleep(0.05)  # half a poll: the player needs the file after its queue dropped
            self.opened = os.path.isfile(self.played[0])

    player = Player()
    manager = VoiceManager(ready, runner=wav_answer(speak_wav()))
    answer = manager.speak({"text": "Hello"}, player)

    for _ in range(100):
        if not Path(answer["path"]).exists():
            break
        time.sleep(0.02)
    assert player.opened is True  # the file was still there when the player opened it
    assert not Path(answer["path"]).exists()


def test_a_generated_wav_stays_under_the_contents_root_only_with_retention_acc_voice_228_outputs_root(ready):
    data = speak_wav()

    def runner(request):
        if request.get("memory"):
            return {"id": request["id"], "ok": True, "wav": base64.b64encode(data).decode("ascii"), "seconds": 1.0}
        path = ready / ".jupyterlab-dictation-voice" / "outputs" / f"voice-{request['id']}.wav"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return {"id": request["id"], "ok": True, "path": str(path), "seconds": 1.0}

    class Player:
        def __init__(self):
            self.played = []

        def play(self, path, mode="queue"):
            self.played.append((path, mode))

        def play_bytes(self, wav, mode="queue"):
            self.played.append((wav, mode))

    # Retention off, the default: the speech is streamed and no file is written under the root.
    manager = VoiceManager(ready, runner=runner)
    manager.speak({"text": "Hello"}, Player())
    assert list(ready.rglob("*.wav")) == []

    # Retention on: the WAV is written under the contents root and stays.
    manager = VoiceManager(ready, runner=runner, settings_dir=saved_settings(ready, retainWavs=True))
    answer = manager.speak({"text": "Hello"}, Player())
    kept = Path(answer["path"])
    assert kept.is_file() and kept.parent == manager.outputs()
    assert list(ready.rglob("*.wav")) == [kept]


def test_the_settings_schema_carries_the_retention_switch_off_by_default_acc_voice_229_retain_switch():
    schema = json.loads((Path(__file__).parents[2] / "schema" / "plugin.json").read_text("utf-8"))

    assert schema["properties"]["retainWavs"]["type"] == "boolean"
    assert schema["properties"]["retainWavs"]["default"] is False


def test_the_settings_schema_caps_the_keep_time_at_72_hours_acc_voice_230_retain_hours():
    schema = json.loads((Path(__file__).parents[2] / "schema" / "plugin.json").read_text("utf-8"))
    hours = schema["properties"]["retainHours"]

    assert (hours["type"], hours["default"], hours["minimum"], hours["maximum"]) == ("integer", 72, 1, 72)


def test_the_sweep_prunes_retained_wavs_past_the_keep_time_acc_voice_231_retain_prune(ready):
    manager = VoiceManager(ready, settings_dir=saved_settings(ready, retainWavs=True, retainHours=2))
    outputs = manager.outputs()
    outputs.mkdir(parents=True)
    old, fresh = outputs / "voice-old.wav", outputs / "voice-fresh.wav"
    old.write_text("")
    fresh.write_text("")
    then = time.time() - 3 * 3600
    os.utime(old, (then, then))

    manager.sweep()

    assert fresh.is_file() and not old.exists()


def test_the_prune_keeps_a_retained_wav_the_player_holds_acc_voice_231_retain_prune(ready):
    def runner(request):
        path = outputs / f"voice-{request['id']}.wav"
        path.write_bytes(speak_wav())
        return {"id": request["id"], "ok": True, "path": str(path), "seconds": 1.0}

    manager = VoiceManager(ready, runner=runner, settings_dir=saved_settings(ready, retainWavs=True, retainHours=1))
    outputs = manager.outputs()
    outputs.mkdir(parents=True)
    held, queued, old = (outputs / name for name in ("voice-held.wav", "voice-held-queued.wav", "voice-old.wav"))
    then = time.time() - 2 * 3600
    for path in (held, queued, old):
        path.write_text("")
        os.utime(path, (then, then))

    class Player:
        """The player answers its play() with the state it reports, as the audio extension's player does."""

        def play(self, path, mode="queue"):
            return {"paused": False, "stopped": False,
                    "playing": [{"id": 1, "path": str(held)}], "queue": [{"id": 2, "path": str(queued)}]}

    answer = manager.speak({"text": "Hello"}, Player())

    assert held.is_file() and queued.is_file()  # expired, but the player holds them
    assert not old.exists()  # expired and unheld
    assert Path(answer["path"]).is_file()  # just written, so under the keep time


def test_the_readme_states_the_wav_policy_acc_voice_232_readme_wavs():
    readme = (Path(__file__).parents[2] / "README.md").read_text("utf-8")

    assert "streamed to the audio extension's player from memory" in readme
    assert "not kept by default" in readme
    assert "deletes it once the player has started it" in readme
    assert "`retainWavs`" in readme and "72 hours by default and at most 72" in readme


def test_speak_sends_the_resolved_voice_and_plays_the_wav_acc_voice_111_playback(ready):
    requests = []
    played = []
    data = speak_wav()

    def runner(request):
        requests.append(request)
        return {"id": request["id"], "ok": True, "wav": base64.b64encode(data).decode("ascii"), "seconds": 1.5}

    class Player:
        def play_bytes(self, wav, mode="queue"):
            played.append((wav, mode))

    manager = VoiceManager(ready, runner=runner)
    answer = manager.speak({"text": "Hello", "preset": "alba", "speed": 1.5}, Player())

    assert (answer["seconds"], answer["style"]) == (1.5, "neutral")
    assert answer["path"].startswith("<stream wav 48000 Hz 1 ch 16 bit ")
    assert (requests[0]["action"], requests[0]["text"]) == ("speak", "Hello")
    assert requests[0]["voice"] == {"type": "preset", "name": "alba"}
    assert (requests[0]["speed"], requests[0]["enhance"]) == (1.5, True)
    assert "style" not in requests[0]
    assert played == [(data, "queue")]


def test_a_speak_names_the_style_that_applies_and_never_sends_it_to_the_worker_acc_voice_196_style_speak(ready):
    requests = []
    data = speak_wav()

    def runner(request):
        requests.append(request)
        return {"id": request["id"], "ok": True, "wav": base64.b64encode(data).decode("ascii"), "seconds": 1.5}

    class Player:
        def play_bytes(self, wav, mode="queue"):
            pass

    manager = VoiceManager(ready, runner=runner)
    manager.save_profile("narrator", {"source": "predefined", "preset": "anna", "style": "warm and slow"})
    manager.save_profile("plain", {"source": "predefined", "preset": "alba"})

    assert manager.speak({"text": "Hello", "profile": "narrator"}, Player())["style"] == "warm and slow"
    assert manager.speak({"text": "Hello", "profile": "narrator", "style": "  urgent  "}, Player())["style"] == "urgent"
    assert manager.speak({"text": "Hello", "profile": "plain"}, Player())["style"] == "neutral"
    assert manager.speak({"text": "Hello", "profile": "plain", "style": "   "}, Player())["style"] == "neutral"
    # The engine speaks the text as sent; no speak or prepare request carries the style.
    assert all("style" not in request for request in requests)


def test_an_upload_keeps_the_received_bytes_beside_its_decoded_copy_acc_voice_135_seed_keep(data):
    manager = VoiceManager(data, delete_to_trash=False)
    body = wav_file(pcm(quiet(0.5), tone(5.0), quiet(0.5)))
    folder = data / "clips" / manager.save_clip(body, "seed.WAV")["clip_id"]

    assert (folder / "received.WAV").read_bytes() == body
    assert {path.name for path in folder.iterdir()} == {"received.WAV", "full.m4a", "candidate-1.m4a", "candidates.json"}

    # The client's name gives only a plain short extension, never a path or another file name.
    for name, kept in [(None, "received"), ("../../etc/passwd", "received"), ("a/b.mp3", "received.mp3"),
                       ("seed.mp3;x", "received"), ("seed.verylong", "received"), ("seed.wav/..", "received")]:
        folder = data / "clips" / manager.save_clip(body, name)["clip_id"]
        assert (folder / kept).read_bytes() == body, name

    # The folder survives profile saves while a profile names it.
    folder = stored_clip(data, "a" * 32)
    manager.save_profile("war", clone(folder))
    manager.save_profile("war", {**clone(folder), "speed": 1.2})
    manager.save_profile("peace", {"source": "predefined", "preset": "alba"})
    assert (folder / "full.enhanced.m4a").is_file()


def test_an_upload_keeps_its_decoded_copy_and_candidates_as_m4a_and_a_wav_folder_still_speaks_acc_voice_223_clip_m4a(data):
    manager = VoiceManager(data, delete_to_trash=False)
    body = wav_file(pcm(quiet(0.5), tone(5.0), quiet(0.5)))
    answer = manager.save_clip(body, "seed.wav")
    folder = data / "clips" / answer["clip_id"]

    # The decoded copy and the candidate are mono AAC in m4a at 96 kbit/s, less over silence; no WAV is written.
    assert (folder / "received.wav").read_bytes() == body
    assert {path.name for path in folder.iterdir()} == {"received.wav", "full.m4a", "candidate-1.m4a", "candidates.json"}
    for name in ("full.m4a", "candidate-1.m4a"):
        with av.open(str(folder / name)) as container:
            stream = container.streams.audio[0]
            assert (stream.codec_context.name, stream.codec_context.channels) == ("aac", 1)
            assert 75_000 < stream.bit_rate <= 100_000
    # The m4a decodes to the decoded upload's duration within 50 ms, and the stored clip answers that duration.
    assert len(decode(str(folder / "full.m4a"))) / 2 / RATE == pytest.approx(answer["duration"], abs=0.05)
    assert manager.clip(answer["clip_id"])["duration"] == pytest.approx(answer["duration"], abs=0.05)

    # A clip voice speaks from the m4a, and the cleaning reads it too.
    voice = manager.resolve({"text": "hello", "clip": answer["clip_id"], "full": True})["voice"]
    assert voice["path"] == str(folder / "full.m4a")
    audio, rate = read_wav(voice["path"])
    assert len(audio) / rate == pytest.approx(answer["duration"], abs=0.05)
    part = manager.resolve({"text": "hello", "clip": answer["clip_id"], "candidate": 1})["voice"]["path"]
    assert part == str(folder / "candidate-1.m4a")
    audio, rate = refenhance.read_wav(part)
    candidate = answer["candidates"][0]
    assert len(audio) / rate == pytest.approx(candidate["end"] - candidate["start"], abs=0.05)

    # A folder saved before with full.wav still speaks from its WAV.
    old = data / "clips" / ("a" * 32)
    old.mkdir()
    (old / "full.wav").write_bytes(body)
    voice = manager.resolve({"text": "hello", "clip": old.name, "full": True})["voice"]
    assert voice["path"] == str(old / "full.wav")
    assert len(read_wav(voice["path"])[0]) == 6 * RATE
    assert manager.clip(old.name)["duration"] == 6.0


def test_a_deleted_or_re_pointed_profile_trashes_its_clip_acc_voice_136_clip_cleanup(data, trashed):
    manager = VoiceManager(data, delete_to_trash=True)
    old, new = stored_clip(data, "a" * 32), stored_clip(data, "b" * 32)
    manager.save_profile("war", clone(old))
    assert trashed == []

    manager.save_profile("war", clone(new))
    assert trashed == [str(old)]
    manager.delete_profile("war")
    assert trashed == [str(old), str(new)]


def test_with_delete_to_trash_off_the_clip_is_deleted_after_the_write_acc_voice_136_clip_cleanup(
    data, trashed, monkeypatch
):
    manager = VoiceManager(data, delete_to_trash=False)
    old, new = stored_clip(data, "a" * 32), stored_clip(data, "b" * 32)
    manager.save_profile("war", clone(old))
    manager.save_profile("war", clone(new))
    assert not old.exists() and new.is_dir()

    def refuse(path, value):
        raise OSError("the disk is full")

    with monkeypatch.context() as patch, pytest.raises(OSError):
        patch.setattr(VoiceManager, "_write", staticmethod(refuse))
        manager.delete_profile("war")
    assert new.is_dir()  # the write failed, so the profile and its clip stay

    manager.delete_profile("war")
    assert not new.exists() and trashed == []


def test_a_clip_two_profiles_share_stays_until_both_drop_it_acc_voice_136_clip_cleanup(data):
    manager = VoiceManager(data, delete_to_trash=False)
    shared = stored_clip(data, "a" * 32)
    manager.save_profile("one", clone(shared))
    manager.save_profile("two", clone(shared))

    manager.delete_profile("one")
    assert shared.is_dir()
    manager.save_profile("two", {"source": "predefined", "preset": "alba"})
    assert not shared.exists()


def test_the_saved_defaults_count_as_a_reference_acc_voice_136_clip_cleanup(data):
    manager = VoiceManager(data, delete_to_trash=False)
    clip = stored_clip(data, "a" * 32)
    manager.save_defaults(clone(clip))
    manager.save_profile("war", clone(clip))

    manager.delete_profile("war")
    assert clip.is_dir()
    manager.save_defaults({"source": "predefined", "preset": "alba"})
    assert not clip.exists()


def aged(folder, seconds=2 * 3600):
    """Set the modification time of the folder and of every file in it the given seconds back."""
    then = datetime.now().timestamp() - seconds
    for path in (folder, *folder.iterdir()):
        os.utime(path, (then, then))
    return folder


def test_the_start_sweep_removes_an_old_unsaved_upload_and_keeps_referenced_clips_acc_voice_136_clip_cleanup(
    data, trashed
):
    manager = VoiceManager(data, delete_to_trash=False)
    saved, default, unsaved = (stored_clip(data, clip * 32) for clip in "abc")
    fresh = stored_clip(data, "e" * 32)
    manager.save_profile("war", clone(saved))
    manager.save_defaults(clone(default))
    for folder in (saved, default, unsaved):
        aged(folder)

    VoiceManager(data, delete_to_trash=False).sweep()
    assert saved.is_dir() and default.is_dir() and not unsaved.exists()
    assert fresh.is_dir()  # an upload younger than one hour may still be in another server's editor

    # The newest file decides: one file written 59 minutes ago keeps an otherwise old upload.
    aged(fresh)
    os.utime(fresh / "full.m4a", (datetime.now().timestamp() - 59 * 60,) * 2)
    VoiceManager(data, delete_to_trash=True).sweep()
    assert trashed == [] and fresh.is_dir()

    aged(fresh, 3601)
    VoiceManager(data, delete_to_trash=True).sweep()
    assert trashed == [str(fresh)]

    # A profiles file that does not parse may name any clip, so the sweep removes none.
    unsaved = aged(stored_clip(data, "d" * 32))
    (data / "profiles.json").write_text("{")
    VoiceManager(data, delete_to_trash=False).sweep()
    assert saved.is_dir() and unsaved.is_dir()
