"""Reference enhancement: VoiceFixer cleans a clone voice's clip once, behind its own download and licence."""

import base64
import importlib
import json
import os
import sys

import numpy as np
import pytest

from jupyterlab_dictation_extension.voice import GROUPS, runtime
from jupyterlab_dictation_extension.voice.manager import VoiceManager
from jupyterlab_dictation_extension.voice.onnx.clone import read_wav

from .test_voice_routes import wav_file
from .test_voice_runtime import _wait
from .test_voice_segments import pcm, quiet


@pytest.fixture
def data(tmp_path, monkeypatch):
    """A temporary voice data directory and model cache, with no download job."""
    monkeypatch.setenv("JUPYTERLAB_DICTATION_VOICE_DIR", str(tmp_path))
    monkeypatch.setattr(runtime, "CACHE", tmp_path / "cache")
    monkeypatch.setattr(runtime, "_jobs", {name: {"state": "idle", "done": 0, "error": None} for name in GROUPS})
    return tmp_path


@pytest.fixture
def worker(data, monkeypatch):
    """The worker module, imported over temporary model and output directories."""
    outputs = data / "outputs"
    outputs.mkdir()
    for name in ("VOICE_CORE_DIR", "VOICE_ENHANCER_DIR", "VOICE_OUTPUT_DIR"):
        monkeypatch.setenv(name, str(outputs))
    monkeypatch.setenv("VOICE_REFENHANCER_DIR", str(data / "refenhancer"))
    monkeypatch.delitem(sys.modules, "jupyterlab_dictation_extension.voice.worker", raising=False)
    return importlib.import_module("jupyterlab_dictation_extension.voice.worker")


class Player:
    def play(self, path, mode="queue"):
        pass

    def play_bytes(self, data, mode="queue"):
        pass


def files(*groups):
    """Every file of the named groups on disk in the cache."""
    for group in groups:
        model = GROUPS[group]
        folder = runtime.CACHE / model["id"] / model["revision"]
        folder.mkdir(parents=True, exist_ok=True)
        for name in model["files"]:
            (folder / name).write_text("")


def clip(data, worker=None):
    """A saved clip with candidate 1: a one-second 24 kHz tone, or an empty file when no worker writes it."""
    folder = data / "clips" / ("c" * 32)
    folder.mkdir(parents=True)
    path = folder / "candidate-1.wav"
    if worker is None:
        path.write_text("")
    else:
        path.write_bytes(worker.wav_bytes(0.3 * np.sin(2 * np.pi * 220 * np.arange(24000) / 24000), 24000))
    return folder.name


def test_a_profile_with_ref_enhance_enhances_once_and_clones_from_the_cache_acc_voice_128_refenhance(
    data, worker, monkeypatch
):
    loads, references = [], []

    class Enhancer:
        """VoiceFixer without its 415 MB of weights: one second of 44.1 kHz audio."""

        def __init__(self, model_dir):
            loads.append(str(model_dir))

        def enhance_file(self, path):
            return (0.2 * np.sin(2 * np.pi * 330 * np.arange(44100) / 44100)).astype(np.float32)

    class Engine:
        def clone(self, text, reference, enhance=True):
            audio, rate = read_wav(reference)  # the engine's own reader
            references.append((reference, rate, round(len(audio) / rate, 1)))
            return np.zeros(2400, dtype=np.float32)

    monkeypatch.setattr(worker, "Enhancer", Enhancer)
    monkeypatch.setattr(worker, "engine", lambda: Engine())
    files("core", "enhancer", "refenhancer")
    runtime.accept_licence()
    runtime.accept_licence("refenhancer")
    clip_id = clip(data, worker)
    # Speak only: the preparation a save starts is ACC-VOICE-173's test, so here it does nothing.
    manager = VoiceManager(
        data,
        runner=lambda request: {
            "id": request["id"], "ok": True, **(worker.speak(request) if request["action"] == "speak" else {})
        },
    )
    manager.save_profile(
        "setrakian", {"source": "clone", "clip": clip_id, "candidate": 1, "enhance": False, "ref_enhance": True}
    )
    source = data / "clips" / clip_id / "candidate-1.wav"
    cached = source.with_name("candidate-1.enhanced.m4a")

    manager.speak({"text": "Hello", "profile": "setrakian"}, Player())
    assert loads == [str(data / "refenhancer")]
    assert references == [(str(cached), 48000, 1.0)]

    manager.speak({"text": "Hello again", "profile": "setrakian"}, Player())
    assert len(loads) == 1  # the cached clip is reused
    assert references[1] == (str(cached), 48000, 1.0)

    manager.speak({"text": "Raw", "profile": "setrakian", "ref_enhance": False}, Player())
    assert len(loads) == 1
    assert references[2] == (str(source), 24000, 1.0)

    later = cached.stat().st_mtime + 10
    os.utime(source, (later, later))  # a changed clip is enhanced again
    manager.speak({"text": "Hello", "profile": "setrakian"}, Player())
    assert len(loads) == 2


def test_without_the_download_or_the_acceptance_the_speak_is_refused_acc_voice_130_refenhance_gate(data):
    calls = []

    def runner(request):
        calls.append(request)
        return {
            "id": request["id"], "ok": True,
            "wav": base64.b64encode(wav_file(pcm(quiet(0.5)))).decode("ascii"), "seconds": 0.5,
        }

    files("core")
    runtime.accept_licence()
    runtime.accept_licence("refenhancer")
    manager = VoiceManager(data, runner=runner)
    payload = {"text": "Hello", "clip": clip(data), "enhance": False, "ref_enhance": True}
    message = "VoiceFixer reference enhancer; download it and accept its licence"

    # Accepted but not downloaded.
    with pytest.raises(RuntimeError, match=message):
        manager.speak(payload, Player())

    # Downloaded but not accepted.
    files("refenhancer")
    (data / "state.json").write_text(json.dumps({"licence_accepted": True}), "utf-8")
    with pytest.raises(RuntimeError, match=message):
        manager.speak(payload, Player())
    assert calls == []

    # A voice that is not a clone ignores the flag.
    manager.speak({"text": "Hello", "preset": "anna", "enhance": False, "ref_enhance": True}, Player())
    assert calls[0]["voice"] == {"type": "preset", "name": "anna"}


def test_ref_enhance_validates_as_a_boolean_acc_voice_128_refenhance(data):
    manager = VoiceManager(data)
    assert "ref_enhance" not in manager.defaults()
    assert "ref_enhance" not in manager.save_profile("war", {"source": "predefined"})
    # The flag is clone-only: a non-clone config neither returns nor stores it.
    assert "ref_enhance" not in manager.save_profile("war", {"source": "predefined", "ref_enhance": True})
    assert "ref_enhance" not in manager.profiles()["war"]

    for bad in ("yes", 1, None):
        with pytest.raises(ValueError, match="ref_enhance must be true or false"):
            manager.save_profile("war", {"source": "predefined", "ref_enhance": bad})
        with pytest.raises(ValueError, match="ref_enhance must be true or false"):
            manager.save_defaults({"source": "predefined", "ref_enhance": bad})
        with pytest.raises(ValueError, match="ref_enhance must be true or false"):
            manager.resolve({"text": "Hello", "ref_enhance": bad})
    assert "ref_enhance" not in manager.profiles()["war"]


def test_the_refenhancer_acceptance_is_separate_acc_voice_116_configure(data, monkeypatch):
    def fetch(model, progress):
        folder = runtime.CACHE / model["id"] / model["revision"]
        folder.mkdir(parents=True, exist_ok=True)
        for name in model["files"]:
            (folder / name).write_text("")
        progress(model["size"])

    monkeypatch.setattr(runtime, "_download", fetch)

    # The VelvetVoice acceptance does not cover VoiceFixer, and only an explicit True accepts it.
    runtime.accept_licence()
    for accept in (False, "yes", 1):
        with pytest.raises(runtime.LicenceNotAccepted, match="VoiceFixer reference enhancer"):
            runtime.configure("refenhancer", accept)
    status = runtime.status()
    assert (status["licence_accepted"], status["refenhancer_licence_accepted"]) == (True, False)
    assert status["refenhancer"]["files"] == 0

    runtime.configure("refenhancer", True)
    status = _wait()
    assert (status["refenhancer"]["usable"], status["refenhancer_licence_accepted"]) == (True, True)
    assert status["refenhancer_accepted_at"]


def test_accepting_the_refenhancer_never_accepts_velvetvoice_acc_voice_116_configure(data):
    runtime.accept_licence("refenhancer")

    status = runtime.status()
    assert (status["licence_accepted"], status["refenhancer_licence_accepted"]) == (False, True)
    with pytest.raises(runtime.LicenceNotAccepted, match="VelvetVoice small"):
        runtime.configure("core")
