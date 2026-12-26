"""The voice runtime: licence refusal, per-group status, downloads and the enhancer flag."""

import base64
import subprocess
import sys
import threading
import time
import urllib.request

import pytest

from jupyterlab_dictation_extension.voice import CORE, ENHANCER, GROUPS, REFENHANCER
from jupyterlab_dictation_extension.voice import runtime
from jupyterlab_dictation_extension.voice.manager import VoiceManager

from .test_voice_routes import wav_file
from .test_voice_segments import pcm, quiet


@pytest.fixture
def data(tmp_path, monkeypatch):
    """A temporary voice data directory and model cache, selected the way the server selects them, and no job."""
    monkeypatch.setenv("JUPYTERLAB_DICTATION_VOICE_DIR", str(tmp_path))
    monkeypatch.setattr(runtime, "CACHE", tmp_path / "cache")
    monkeypatch.setattr(runtime, "_jobs", {name: {"state": "idle", "done": 0, "error": None} for name in GROUPS})
    return tmp_path


class _Response:
    """A urlopen response over fixed bytes."""

    def __init__(self, payload):
        self.payload = payload
        self.position = 0

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def read(self, count):
        chunk = self.payload[self.position:self.position + count]
        self.position += len(chunk)
        return chunk


def _wait(timeout=5.0):
    """The status once no group downloads, polled the way the settings card polls it."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        status = runtime.status()
        if all(status[name]["state"] != "running" for name in runtime.GROUPS):
            return status
        time.sleep(0.005)
    raise AssertionError("the voice download did not finish")


def test_configure_refuses_without_acceptance_and_downloads_nothing(data, monkeypatch):
    calls = []
    monkeypatch.setattr(urllib.request, "urlopen", lambda *args, **kwargs: calls.append(args))
    with pytest.raises(runtime.LicenceNotAccepted):
        runtime.configure("core")
    assert calls == []
    assert runtime.status()["core"]["state"] == "absent"


def test_an_unknown_model_records_no_licence_acceptance(data):
    with pytest.raises(ValueError, match="unknown voice model 'nope'"):
        runtime.configure("nope", True)
    assert not (data / "state.json").exists()
    assert runtime.status()["licence_accepted"] is False


def test_status_reports_each_group_apart(data):
    status = runtime.status()
    assert set(status["core"]) == {"files", "count", "bytes", "total", "state", "usable", "done", "error"}
    assert status["core"]["count"] == len(CORE["files"])
    assert status["refenhancer"]["count"] == len(REFENHANCER["files"])
    assert status["usable"] is False

    folder = data / "cache" / ENHANCER["id"] / ENHANCER["revision"]
    folder.mkdir(parents=True)
    (folder / "enhancer.onnx").write_text("")
    status = runtime.status()
    assert (status["enhancer"]["usable"], status["core"]["usable"], status["usable"]) == (True, False, False)
    assert status["refenhancer"]["usable"] is False


def test_a_download_skips_files_already_on_disk(data, monkeypatch):
    model = {
        "id": "test-model",
        "revision": "r1",
        "repo": "stellars/test",
        "files": {"first.bin": 5, "second.bin": 7},
        "size": 12,
    }
    monkeypatch.setattr(runtime, "GROUPS", {"core": model, "enhancer": model})
    folder = data / "cache" / "test-model" / "r1"
    folder.mkdir(parents=True)
    (folder / "first.bin").write_bytes(b"12345")
    urls = []

    def fake_urlopen(url, timeout=60):
        urls.append(url)
        return _Response(b"abcdefg")

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    runtime.accept_licence()
    runtime.configure("core", True)
    status = _wait()

    assert status["core"]["usable"] is True
    assert (folder / "first.bin").read_bytes() == b"12345"
    assert (folder / "second.bin").read_bytes() == b"abcdefg"
    assert not (folder / "second.bin.part").exists()
    assert urls == ["https://huggingface.co/stellars/test/resolve/r1/second.bin"]


def _held(monkeypatch, failing=()):
    """Stand in for the download: each group reports half its bytes and waits for its release event;
    a failing group then raises, any other writes its files."""
    release = {name: threading.Event() for name in GROUPS}

    def fetch(model, progress):
        name = next(key for key, entry in GROUPS.items() if entry is model)
        progress(model["size"] // 2)
        release[name].wait(5)
        if name in failing:
            raise OSError(f"{name}: connection reset")
        folder = runtime.CACHE / model["id"] / model["revision"]
        folder.mkdir(parents=True, exist_ok=True)
        for file in model["files"]:
            (folder / file).write_text("")

    monkeypatch.setattr(runtime, "_download", fetch)
    return release


def test_two_groups_download_at_once_and_a_running_group_is_refused_acc_voice_147_parallel_download(
    data, monkeypatch
):
    release = _held(monkeypatch)
    runtime.accept_licence()
    try:
        runtime.configure("core")
        status = runtime.configure("enhancer")
        assert (status["core"]["state"], status["enhancer"]["state"]) == ("running", "running")
        with pytest.raises(runtime.AlreadyRunning, match="VelvetVoice"):
            runtime.configure("core")
    finally:
        for event in release.values():
            event.set()
    status = _wait()
    assert (status["core"]["usable"], status["enhancer"]["usable"]) == (True, True)


def test_status_reports_done_and_total_per_group_while_two_run_acc_voice_148_row_progress(data, monkeypatch):
    release = _held(monkeypatch)
    runtime.accept_licence()
    try:
        runtime.configure("core")
        runtime.configure("enhancer")
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            status = runtime.status()
            if all(status[name]["done"] == GROUPS[name]["size"] // 2 for name in ("core", "enhancer")):
                break
            time.sleep(0.005)
        for name in ("core", "enhancer"):
            assert (status[name]["state"], status[name]["done"], status[name]["total"]) == (
                "running",
                GROUPS[name]["size"] // 2,
                GROUPS[name]["size"],
            ), name
    finally:
        for event in release.values():
            event.set()
    _wait()


def test_one_group_failing_leaves_the_other_download_running_acc_voice_149_fail_alone(data, monkeypatch):
    release = _held(monkeypatch, failing=("enhancer",))
    runtime.accept_licence()
    try:
        runtime.configure("core")
        runtime.configure("enhancer")
        release["enhancer"].set()
        deadline = time.monotonic() + 5
        while runtime.status()["enhancer"]["state"] == "running" and time.monotonic() < deadline:
            time.sleep(0.005)
        status = runtime.status()
        assert (status["enhancer"]["state"], status["enhancer"]["error"]) == ("failed", "enhancer: connection reset")
        assert (status["core"]["state"], status["core"]["error"]) == ("running", None)
    finally:
        for event in release.values():
            event.set()
    status = _wait()
    assert (status["core"]["state"], status["core"]["usable"]) == ("ready", True)
    assert (status["enhancer"]["state"], status["enhancer"]["usable"]) == ("failed", False)


def test_a_status_read_as_the_download_ends_is_never_incomplete_def_voice_66_status_race(data, monkeypatch):
    """The download ends right after the first of the status's two reads, whichever that is: the files or the job."""
    _held(monkeypatch)["core"].set()
    ended = []

    def end():
        if not ended:
            ended.append(True)
            runtime._install("core")

    class Files(dict):
        def __iter__(self):
            yield from super().__iter__()
            end()

    class Lock:
        def __enter__(self):
            pass

        def __exit__(self, *exc):
            end()

    monkeypatch.setitem(CORE, "files", Files(CORE["files"]))
    monkeypatch.setattr(runtime, "_lock", Lock())
    runtime._jobs["core"]["state"] = "running"

    during = runtime._group_status("core", CORE)
    assert (during["state"], during["files"], during["usable"]) == ("running", during["count"], True)
    after = runtime._group_status("core", CORE)
    assert (after["state"], after["usable"]) == ("ready", True)


def test_the_enhancer_flag_is_saved_in_defaults_and_profiles(data):
    manager = VoiceManager(data)
    assert manager.defaults()["enhance"] is True
    assert runtime.status()["enhance"] is True

    manager.save_defaults({"source": "predefined", "preset": "alba", "speed": 1.0, "enhance": False})
    assert manager.defaults()["enhance"] is False
    assert runtime.status()["enhance"] is False

    manager.save_profile("quiet", {"source": "predefined", "preset": "anna", "speed": 1.0, "enhance": False})
    assert manager.profiles()["quiet"]["enhance"] is False
    with pytest.raises(ValueError):
        manager.save_defaults({"source": "predefined", "preset": "anna", "enhance": "no"})


def test_the_normalise_flag_is_reported_from_the_saved_defaults_acc_voice_127_profile_audio(data):
    manager = VoiceManager(data)
    assert runtime.status()["normalise"] is True

    manager.save_defaults({"source": "predefined", "preset": "alba", "normalise": False})
    assert runtime.status()["normalise"] is False
    assert runtime.status()["enhance"] is True


def test_speak_with_the_enhancer_off_needs_only_the_core_files(data):
    core = data / "cache" / CORE["id"] / CORE["revision"]
    core.mkdir(parents=True)
    for name in CORE["files"]:
        (core / name).write_text("")

    def runner(request):
        return {
            "id": request["id"], "ok": True,
            "wav": base64.b64encode(wav_file(pcm(quiet(0.5)))).decode("ascii"), "seconds": 0.5,
        }

    class Player:
        def play_bytes(self, data, mode="queue"):
            pass

    manager = VoiceManager(data, runner=runner)
    assert manager.speak({"text": "Hello", "enhance": False}, Player())["seconds"] == 0.5
    with pytest.raises(RuntimeError, match="enhancer"):
        manager.speak({"text": "Hello"}, Player())


def test_importing_the_runtime_loads_no_torch():
    code = (
        "import sys\n"
        "import jupyterlab_dictation_extension.voice.runtime\n"
        "assert 'torch' not in sys.modules, [name for name in sys.modules if name.startswith('torch')]\n"
    )
    result = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True)
    assert result.returncode == 0, result.stderr
