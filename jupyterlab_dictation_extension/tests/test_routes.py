import asyncio
import json
import os
import signal
import subprocess
import sys
import threading
import time
import weakref
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
import tornado.httpclient

from jupyterlab_dictation_extension import routes, transcriber
from jupyterlab_dictation_extension.models import MODELS
from jupyterlab_dictation_extension.transcriber import IDLE, REFERENCE, Model, folder

from .test_model import INIT, frames

ROUTE = ("jupyterlab-dictation-extension", "stream")
START = json.dumps({"type": "start", "model": "bark-3.0-clean", "language": "en"})
SCHEMA = Path(__file__).parents[2] / "schema" / "plugin.json"

# Stands in for parec: 1 s of loud s16le PCM, then it creates the file it is given and waits to be stopped.
SPEAKER = "import sys, time; sys.stdout.buffer.write(b'\\x00\\x40' * 16000); sys.stdout.flush(); open(sys.argv[1], 'w'); time.sleep(60)"


@pytest.fixture
def heard(monkeypatch):
    """Stub every listed model as initialised; collect (model id, language) for each load and transcription."""
    calls = []

    def load(self):
        calls.append((self.entry["id"], "load"))
        return ()

    async def transcribe(self, pcm, language):
        calls.append((self.entry["id"], language))
        return [(f"▁{len(pcm) // 2}", 0), ("▁samples", 0)]

    monkeypatch.setattr(routes, "initialised", lambda entry: True)
    monkeypatch.setattr(Model, "_load", load)
    monkeypatch.setattr(Model, "transcribe", transcribe)
    return calls


@pytest.fixture
def parecs(monkeypatch, heard, tmp_path):
    """Replace parec with SPEAKER and the model with a stub; collect each parec process."""
    monkeypatch.setattr(routes, "PAREC", [sys.executable, "-c", SPEAKER, str(tmp_path / "spoken")])
    started = []
    spawn = asyncio.create_subprocess_exec

    async def record(*args, **kwargs):
        started.append(await spawn(*args, **kwargs))
        return started[-1]

    monkeypatch.setattr(asyncio, "create_subprocess_exec", record)
    return started


async def frame(ws):
    return json.loads(await asyncio.wait_for(ws.read_message(), 10))


async def written(ws):
    """The next frame that is neither a draft nor a level: those of the speech heard so far come before it."""
    while (received := await frame(ws))["type"] in ("draft", "level"):
        pass
    return received


async def stop_after_speech(ws, tmp_path):
    """Send stop once SPEAKER has written its PCM; a stop before that ends it with nothing said."""
    for _ in range(100):
        if (tmp_path / "spoken").exists():
            break
        await asyncio.sleep(0.1)
    await ws.write_message(json.dumps({"type": "stop"}))


async def test_start_stop_sends_status_then_text_acc_model_27_transcribe_acc_init_44_loading(
    jp_ws_fetch, parecs, tmp_path
):
    ws = await jp_ws_fetch(*ROUTE)
    await ws.write_message(START)

    assert await frame(ws) == {"type": "status", "state": "loading"}
    assert await frame(ws) == {"type": "status", "state": "listening"}
    await stop_after_speech(ws, tmp_path)
    # The remaining speech, 1 s of 16 kHz PCM, comes before stopped; its text takes the draft away.
    assert await written(ws) == {"type": "text", "text": "16000 samples."}
    assert await frame(ws) == {"type": "draft", "text": ""}
    assert await frame(ws) == {"type": "status", "state": "stopped"}
    assert len(parecs) == 1 and parecs[0].returncode is not None

    await ws.write_message(START)  # loaded once: no loading again
    assert await frame(ws) == {"type": "status", "state": "listening"}
    ws.close()
    await asyncio.wait_for(parecs[1].wait(), 10)


@pytest.fixture
def clock(monkeypatch):
    """Move the model's clock: clock[0] is the seconds it runs ahead."""
    ahead = [0]
    monkeypatch.setattr(transcriber, "time", SimpleNamespace(monotonic=lambda: time.monotonic() + ahead[0]))
    return ahead


async def test_a_model_unused_for_an_hour_loads_anew_acc_model_260_idle_load(
    jp_ws_fetch, parecs, heard, monkeypatch, tmp_path, clock
):
    async def transcribe(self, pcm, language):
        return await self._run(lambda: [("▁word", 0)])

    monkeypatch.setattr(Model, "transcribe", transcribe)
    ws = await jp_ws_fetch(*ROUTE)
    # The third start comes within the hour of the second dictation's decodes, not of the load.
    for clock[0], states in (
        (0, ["loading", "listening"]),
        (IDLE - 60, ["listening"]),
        (2 * IDLE - 120, ["listening"]),
        (3 * IDLE, ["loading", "listening"]),
    ):
        await ws.write_message(START)
        for state in states:
            assert await frame(ws) == {"type": "status", "state": state}
        await stop_after_speech(ws, tmp_path)
        while (await frame(ws)).get("state") != "stopped":
            pass
        (tmp_path / "spoken").unlink()

    assert heard == [("bark-3.0-clean", "load")] * 2
    ws.close()


async def test_a_running_dictation_goes_on_when_a_start_renews_the_model_acc_model_260_idle_load(
    jp_ws_fetch, parecs, monkeypatch, tmp_path, clock
):
    loads, seen = [], []
    decoding, release = threading.Event(), threading.Event()

    def decode(self):
        decoding.set()
        release.wait(10)
        seen.append(self.sessions)
        return [("▁word", 0)]

    async def transcribe(self, pcm, language):
        return await self._run(decode, self)

    monkeypatch.setattr(Model, "_load", lambda self: loads.append(1) or len(loads))
    monkeypatch.setattr(Model, "transcribe", transcribe)
    running, other = await jp_ws_fetch(*ROUTE), await jp_ws_fetch(*ROUTE)
    await running.write_message(START)
    assert await frame(running) == {"type": "status", "state": "loading"}
    assert await frame(running) == {"type": "status", "state": "listening"}
    assert await asyncio.to_thread(decoding.wait, 10)

    clock[0] = 2 * IDLE
    await other.write_message(START)  # while the running dictation decodes
    assert await frame(other) == {"type": "status", "state": "loading"}
    await asyncio.sleep(0.1)
    release.set()
    assert await frame(other) == {"type": "status", "state": "listening"}

    await stop_after_speech(running, tmp_path)
    assert await written(running) == {"type": "text", "text": "word."}
    assert await frame(running) == {"type": "draft", "text": ""}
    assert await frame(running) == {"type": "status", "state": "stopped"}
    assert seen[0] == 1 and set(seen[1:]) == {2}  # the old sessions, then the new ones, never none
    other.close()
    await asyncio.wait_for(parecs[1].wait(), 10)


async def test_a_reload_frees_the_old_model_once_its_dictation_ends_def_model_71_reload_memory(
    jp_ws_fetch, jp_serverapp, parecs, monkeypatch, tmp_path
):
    models = []
    monkeypatch.setattr(Model, "_load", lambda self: models.append(weakref.ref(self)) or ())
    ws = await jp_ws_fetch(*ROUTE)
    await ws.write_message(START)
    assert await frame(ws) == {"type": "status", "state": "loading"}
    assert await frame(ws) == {"type": "status", "state": "listening"}

    # The second load of a reload; the old routes stay in the router, as they stay in the reload tool.
    jp_serverapp.event_logger.schemas.remove(routes.EVENT)
    routes.setup_route_handlers(jp_serverapp.web_app)

    assert models[0]() is not None
    await stop_after_speech(ws, tmp_path)
    assert await written(ws) == {"type": "text", "text": "16000 samples."}
    assert await frame(ws) == {"type": "draft", "text": ""}
    assert await frame(ws) == {"type": "status", "state": "stopped"}
    ws.close()
    for _ in range(50):
        if models[0]() is None:
            break
        await asyncio.sleep(0.1)
    assert models[0]() is None


async def test_draft_reaches_the_socket_between_text_frames_acc_text_70_draft(jp_ws_fetch, parecs, monkeypatch):
    async def listen(stream, model, text, draft, language, punctuation):
        draft("hello wor")
        text("Hello,")
        draft("world")
        draft("")

    monkeypatch.setattr(routes, "listen", listen)
    ws = await jp_ws_fetch(*ROUTE)
    await ws.write_message(START)

    assert await frame(ws) == {"type": "status", "state": "loading"}
    assert await frame(ws) == {"type": "status", "state": "listening"}
    assert await frame(ws) == {"type": "draft", "text": "hello wor"}
    assert await frame(ws) == {"type": "text", "text": "Hello,"}
    assert await frame(ws) == {"type": "draft", "text": "world"}
    assert await frame(ws) == {"type": "draft", "text": ""}
    await ws.write_message(json.dumps({"type": "stop"}))
    assert await frame(ws) == {"type": "status", "state": "stopped"}
    ws.close()


def tone(pitch, seconds):
    """PCM of a sine of one pitch in Hz at RMS 0.1, -20 dBFS."""
    at = np.arange(int(seconds * 16000)) / 16000
    return (0.1 * 2**0.5 * 32768 * np.sin(2 * np.pi * pitch * at)).astype(np.int16).tobytes()


async def levels(ws, count):
    """The bands of the next level frames, each with the time it came; drafts and text may come between them."""
    found = []
    while len(found) < count:
        if (received := await frame(ws))["type"] == "level":
            found.append((received["bands"], time.monotonic()))
    return found


async def test_level_frames_hold_the_pitches_of_the_sound_acc_cue_256_wave_live(
    jp_ws_fetch, parecs, monkeypatch, tmp_path
):
    # 0.5 s each of silence, a low tone, a high tone and silence
    (tmp_path / "pcm").write_bytes(bytes(16000) + tone(200, 0.5) + tone(3000, 0.5) + bytes(16000))
    monkeypatch.setattr(routes, "PAREC", ["sh", "-c", 'cat "$0"; exec sleep 60', str(tmp_path / "pcm")])
    ws = await jp_ws_fetch(*ROUTE)
    await ws.write_message(START)

    lists = [half for bands, _ in await levels(ws, 20) for half in bands]  # one per 50 ms

    assert {len(half) for half in lists} == {25}
    assert all(0 <= value <= 1 and value == round(value, 2) for half in lists for value in half)
    assert lists[:10] == lists[30:] == [[0] * 25] * 10
    # 200 Hz is in band 3 and 3000 Hz in band 20 of 25; the window of a tone's first list holds the sound before it too
    assert all(half[3] == 1 and not any(half[8:]) for half in lists[11:20]), lists[11:20]
    assert all(half[20] == 1 and not any(half[:17]) for half in lists[21:30]), lists[21:30]
    ws.close()
    await asyncio.wait_for(parecs[0].wait(), 10)


async def test_level_frames_keep_pace_beside_a_slow_decode_acc_cue_257_wave_cpu(jp_ws_fetch, parecs, monkeypatch):
    # One loud 100 ms chunk every 100 ms, as parec gives them, and a model that takes 1 s for each decode
    speaker = "import sys, time\nwhile True: sys.stdout.buffer.write(b'\\x00\\x40' * 1600); sys.stdout.flush(); time.sleep(0.1)"
    monkeypatch.setattr(routes, "PAREC", [sys.executable, "-c", speaker])
    decodes = []

    async def transcribe(self, pcm, language):
        decodes.append(len(pcm))
        await asyncio.to_thread(time.sleep, 1)
        return []

    monkeypatch.setattr(Model, "transcribe", transcribe)
    ws = await jp_ws_fetch(*ROUTE)
    await ws.write_message(START)

    times = [at for _, at in await levels(ws, 25)]

    assert len(decodes) >= 2
    assert max(np.diff(times)) <= 0.2, np.diff(times).round(3)
    await ws.write_message(json.dumps({"type": "stop"}))
    assert await written(ws) == {"type": "status", "state": "stopped"}
    assert not [task for task in asyncio.all_tasks() if task.get_coro().__name__ == "_dictate"]
    ws.close()


def test_the_bands_of_a_chunk_cost_under_1_ms_acc_cue_257_wave_cpu():
    pcm = tone(200, 0.2)[: routes.BEFORE + routes.CHUNK]

    start = time.process_time()
    for _ in range(1000):
        routes.bands(pcm)

    assert time.process_time() - start < 1


async def test_a_failed_reader_of_parec_ends_the_dictation_with_its_error(jp_ws_fetch, parecs, monkeypatch):
    def fail(pcm):
        raise ValueError("no bands")

    monkeypatch.setattr(routes, "bands", fail)
    ws = await jp_ws_fetch(*ROUTE)
    await ws.write_message(START)

    assert await frame(ws) == {"type": "status", "state": "loading"}
    assert await frame(ws) == {"type": "status", "state": "listening"}
    assert await written(ws) == {"type": "error", "message": "no bands"}
    assert await frame(ws) == {"type": "status", "state": "stopped"}
    assert parecs[0].returncode is not None
    ws.close()


async def test_socket_close_ends_parec_acc_model_27_transcribe(jp_ws_fetch, parecs):
    ws = await jp_ws_fetch(*ROUTE)
    await ws.write_message(START)
    assert await frame(ws) == {"type": "status", "state": "loading"}
    assert await frame(ws) == {"type": "status", "state": "listening"}

    ws.close()

    assert await asyncio.wait_for(parecs[0].wait(), 10) is not None


def test_parec_ends_with_the_server_acc_model_27_transcribe():
    # A stand-in server spawns the parec command, sleep in place of parec, then dies.
    command = routes.PAREC[: routes.PAREC.index("parec")] + ["sleep", "60"]
    spawn = "import subprocess, sys; p = subprocess.Popen(sys.argv[1:], stdout=subprocess.PIPE); print(p.pid, flush=True); p.wait()"
    server = subprocess.Popen([sys.executable, "-c", spawn, *command], stdout=subprocess.PIPE)
    child = int(server.stdout.readline())

    def stat():  # [pid, (comm), state, ...]; a reaped child counts as a zombie
        try:
            return Path(f"/proc/{child}/stat").read_text().split()
        except OSError:
            return [str(child), "(gone)", "Z"]

    def poll(done):
        for _ in range(50):
            if done():
                return True
            time.sleep(0.1)
        return False

    assert poll(lambda: stat()[1] == "(sleep)")  # setpriv has set the death signal and run sleep
    server.kill()
    server.wait()
    ended = poll(lambda: stat()[2] == "Z")
    if not ended:
        os.kill(child, signal.SIGKILL)  # leave no sleep behind
    assert ended


async def test_parec_failure_sends_error_acc_model_27_transcribe(jp_ws_fetch, parecs, monkeypatch):
    monkeypatch.setattr(routes, "PAREC", [sys.executable, "-c", "import sys; sys.exit('Connection refused')"])
    ws = await jp_ws_fetch(*ROUTE)
    await ws.write_message(START)

    assert await frame(ws) == {"type": "status", "state": "loading"}
    assert await frame(ws) == {"type": "status", "state": "listening"}
    assert await frame(ws) == {"type": "error", "message": "Connection refused"}
    assert await frame(ws) == {"type": "status", "state": "stopped"}
    ws.close()


async def test_start_uses_the_chosen_model_and_language_acc_model_52_choice_acc_model_49_language(
    jp_ws_fetch, parecs, heard, monkeypatch, tmp_path
):
    other = {**MODELS[0], "id": "other-model", "name": "Other model"}
    monkeypatch.setattr(routes, "MODELS", [*MODELS, other])
    ws = await jp_ws_fetch(*ROUTE)
    await ws.write_message(json.dumps({"type": "start", "model": "other-model", "language": "en"}))

    assert await frame(ws) == {"type": "status", "state": "loading"}
    assert await frame(ws) == {"type": "status", "state": "listening"}
    await stop_after_speech(ws, tmp_path)
    assert await written(ws) == {"type": "text", "text": "16000 samples."}
    assert await written(ws) == {"type": "status", "state": "stopped"}
    # The named model loaded, and the language reached each transcription of the running audio.
    assert heard[0] == ("other-model", "load") and set(heard[1:]) == {("other-model", "en")}
    ws.close()


async def test_start_refuses_an_unlisted_model_or_language_acc_model_52_choice_acc_model_49_language(
    jp_ws_fetch, parecs, heard
):
    ws = await jp_ws_fetch(*ROUTE)
    for start, error in [
        ({"type": "start", "model": "../../etc", "language": "en"}, "Unknown speech model '../../etc'"),
        (
            {"type": "start", "model": "bark-3.0-clean"},
            "Unsupported language None; Underdog Bark 3.0 Clean (ONNX) takes en",
        ),
        (
            {"type": "start", "model": "bark-3.0-clean", "language": "de"},
            "Unsupported language 'de'; Underdog Bark 3.0 Clean (ONNX) takes en",
        ),
        ({"type": "init", "model": "../../etc"}, "Unknown speech model '../../etc'"),
    ]:
        await ws.write_message(json.dumps(start))
        assert await frame(ws) == {"type": "error", "message": error}
        if start["type"] == "start":
            assert await frame(ws) == {"type": "status", "state": "stopped"}

    assert parecs == [] and heard == []
    ws.close()


@pytest.fixture
def standins(monkeypatch):
    """The server's model list as four stand-ins: one language, several with a hint needed, several with
    detection, and one with detection."""
    monkeypatch.setattr(routes, "MODELS", [
        {**MODELS[0], "id": "one", "name": "One", "languages": ["en"]},
        {**MODELS[0], "id": "hint", "name": "Hint", "languages": ["en", "pl"]},
        {**MODELS[0], "id": "detect", "name": "Detect", "languages": ["de", "pl"], "detects": True},
        {**MODELS[0], "id": "single", "name": "Single", "languages": ["en"], "detects": True},
    ])


async def languages(jp_fetch):
    """The languages the model list reports per model id."""
    response = await jp_fetch("jupyterlab-dictation-extension", "models")
    return {entry["id"]: entry["languages"] for entry in json.loads(response.body)}


async def refused_start(ws, model, language, takes):
    """A start of model with language is refused, and the error names the languages the model takes."""
    await ws.write_message(json.dumps({"type": "start", "model": model, "language": language}))
    error = f"Unsupported language {language!r}; {model.capitalize()} takes {takes}"
    assert await frame(ws) == {"type": "error", "message": error}
    assert await frame(ws) == {"type": "status", "state": "stopped"}


async def test_start_takes_only_the_languages_of_its_model_acc_model_89_langfit(
    jp_ws_fetch, jp_fetch, parecs, heard, standins, tmp_path
):
    assert await languages(jp_fetch) == {
        "one": ["en"],
        "hint": ["en", "pl"],
        "detect": ["auto", "de", "pl"],
        "single": ["en"],
    }
    ws = await jp_ws_fetch(*ROUTE)
    await refused_start(ws, "one", "pl", "en")
    await refused_start(ws, "hint", "de", "en, pl")
    await refused_start(ws, "detect", "en", "auto, de, pl")
    assert parecs == [] and heard == []

    await ws.write_message(json.dumps({"type": "start", "model": "hint", "language": "pl"}))
    await stop_after_speech(ws, tmp_path)
    while await frame(ws) != {"type": "status", "state": "stopped"}:
        pass
    assert heard[0] == ("hint", "load") and set(heard[1:]) == {("hint", "pl")}
    ws.close()


async def test_auto_only_for_a_model_that_detects_one_of_several_languages_acc_model_90_autolang(
    jp_ws_fetch, jp_fetch, parecs, heard, standins, tmp_path
):
    assert [model for model, offered in (await languages(jp_fetch)).items() if "auto" in offered] == ["detect"]
    assert [routes.choices(entry) for entry in MODELS] == [["en"], ["en"]]  # no shipped model offers it
    ws = await jp_ws_fetch(*ROUTE)
    await refused_start(ws, "one", "auto", "en")
    await refused_start(ws, "hint", "auto", "en, pl")
    await refused_start(ws, "single", "auto", "en")
    assert parecs == [] and heard == []

    await ws.write_message(json.dumps({"type": "start", "model": "detect", "language": "auto"}))
    await stop_after_speech(ws, tmp_path)
    while await frame(ws) != {"type": "status", "state": "stopped"}:
        pass
    # No language reached any transcription, so the model detects it.
    assert heard[0] == ("detect", "load") and set(heard[1:]) == {("detect", None)}
    ws.close()


async def test_an_init_needs_no_language_acc_status_71_download(jp_ws_fetch, monkeypatch):
    async def initialise(self, send, cancel):
        send({"type": "step", "step": "download", "state": "running", "model": self.entry["id"]})

    monkeypatch.setattr(Model, "initialise", initialise)
    ws = await jp_ws_fetch(*ROUTE)
    await ws.write_message(INIT)

    assert await frame(ws) == {"type": "step", "step": "download", "state": "running", "model": "bark-3.0-clean"}
    ws.close()


async def test_stream_requires_authentication(jp_ws_fetch, jp_fetch):
    with pytest.raises(tornado.httpclient.HTTPClientError) as refused:
        await jp_ws_fetch(*ROUTE, headers={"Authorization": ""})

    assert refused.value.code == 403
    assert getattr(routes.StreamHandler.get, "__allow_unauthenticated", True) is False
    with pytest.raises(tornado.httpclient.HTTPClientError) as refused:
        await jp_fetch("jupyterlab-dictation-extension", "models", headers={"Authorization": ""})
    assert refused.value.code == 403


@pytest.fixture
def other(monkeypatch):
    """A second entry in the server's model list, which holds one model today."""
    entry = {**MODELS[0], "id": "other-model", "name": "Other model"}
    monkeypatch.setattr(routes, "MODELS", [*MODELS, entry])
    return entry


def files(entry):
    """Where the model's unpacked files are in the cache."""
    return [folder(entry) / Path(name).name.removesuffix(".br") for name in entry["files"]]


def put_on_disk(entry):
    """Every file of the model and a self-test pass, in the test's own cache."""
    folder(entry).mkdir(parents=True)
    for file in files(entry):
        file.write_bytes(b"onnx")
    (folder(entry) / "passed").write_text(REFERENCE)


async def listed(jp_fetch):
    """What the model list reports per model id: (initialised, downloaded)."""
    response = await jp_fetch("jupyterlab-dictation-extension", "models")
    return {entry["id"]: (entry["initialised"], entry["downloaded"]) for entry in json.loads(response.body)}


async def test_models_report_whether_each_model_is_on_disk_acc_status_71_download(jp_fetch, other):
    assert await listed(jp_fetch) == {
        "bark-3.0-clean": (False, False),
        "nemotron-streaming-en-0.6b": (False, False),
        "other-model": (False, False),
    }

    put_on_disk(other)
    assert await listed(jp_fetch) == {
        "bark-3.0-clean": (False, False),
        "nemotron-streaming-en-0.6b": (False, False),
        "other-model": (True, True),
    }

    # Without its self-test pass the files are still on disk; with one file missing they are not.
    (folder(other) / "passed").unlink()
    assert (await listed(jp_fetch))["other-model"] == (False, True)
    files(other)[-1].unlink()
    assert (await listed(jp_fetch))["other-model"] == (False, False)


async def test_reset_deletes_the_files_and_the_pass_of_that_model_only_acc_status_72_reset(jp_fetch, other, cache):
    put_on_disk(MODELS[0])
    put_on_disk(other)
    (folder(other) / "encoder.int8.onnx.part").write_bytes(b"on")  # a file a download left part-way

    response = await jp_fetch("jupyterlab-dictation-extension", "models", "other-model", method="DELETE")

    assert response.code == 204
    assert not folder(other).exists()
    assert all(file.read_bytes() == b"onnx" for file in files(MODELS[0]))
    assert (folder(MODELS[0]) / "passed").read_text() == REFERENCE
    assert await listed(jp_fetch) == {
        "bark-3.0-clean": (True, True),
        "nemotron-streaming-en-0.6b": (False, False),
        "other-model": (False, False),
    }

    # A model already reset is reset again without an error.
    response = await jp_fetch("jupyterlab-dictation-extension", "models", "other-model", method="DELETE")
    assert response.code == 204
    assert await listed(jp_fetch) == {
        "bark-3.0-clean": (True, True),
        "nemotron-streaming-en-0.6b": (False, False),
        "other-model": (False, False),
    }


async def test_reset_takes_a_model_id_of_the_list_never_a_path_acc_status_72_reset(
    jp_fetch, http_server_client, jp_auth_header, jp_base_url, cache
):
    put_on_disk(MODELS[0])
    victim = cache / "victim" / "file"
    victim.parent.mkdir()
    victim.write_bytes(b"kept")
    base = jp_base_url + "jupyterlab-dictation-extension/models/"
    # %2F reaches the handler as a slash in the id; the last id names the model's own folder as a path.
    for sent, model in [
        ("unlisted", "unlisted"),
        ("..%2Fvictim", "../victim"),
        (f"bark-3.0-clean%2F{MODELS[0]['revision']}", f"bark-3.0-clean/{MODELS[0]['revision']}"),
    ]:
        with pytest.raises(tornado.httpclient.HTTPClientError) as refused:
            await http_server_client.fetch(base + sent, method="DELETE", headers=jp_auth_header)
        assert refused.value.code == 404
        assert json.loads(refused.value.response.body)["message"] == f"Unknown speech model {model!r}"

    assert victim.read_bytes() == b"kept"
    assert await listed(jp_fetch) == {"bark-3.0-clean": (True, True), "nemotron-streaming-en-0.6b": (False, False)}


async def test_reset_unloads_the_model_so_the_next_init_loads_it_again_acc_status_72_reset(
    jp_ws_fetch, jp_fetch, monkeypatch
):
    loads = []
    monkeypatch.setattr(Model, "_download", lambda self, progress: folder(self.entry).mkdir(parents=True, exist_ok=True))
    monkeypatch.setattr(Model, "_load", lambda self: loads.append(self.entry["id"]) or ())
    monkeypatch.setattr(Model, "_decode", lambda self, audio: [("▁" + word, 0) for word in REFERENCE.split()])
    ws = await jp_ws_fetch(*ROUTE)

    for _ in range(2):  # the second init finds the model loaded
        await ws.write_message(INIT)
        assert (await frames(ws))[-1]["state"] == "done"
    assert loads == ["bark-3.0-clean"]

    await jp_fetch("jupyterlab-dictation-extension", "models", "bark-3.0-clean", method="DELETE")
    assert (await listed(jp_fetch))["bark-3.0-clean"][0] is False  # the self-test pass went with the files
    await ws.write_message(INIT)
    assert (await frames(ws))[-1]["state"] == "done"
    assert loads == ["bark-3.0-clean", "bark-3.0-clean"]
    ws.close()


async def test_reset_requires_authentication_acc_status_72_reset(jp_fetch):
    put_on_disk(MODELS[0])

    with pytest.raises(tornado.httpclient.HTTPClientError) as refused:
        await jp_fetch(
            "jupyterlab-dictation-extension", "models", "bark-3.0-clean", method="DELETE", headers={"Authorization": ""}
        )

    assert refused.value.code == 403
    assert all(file.exists() for file in files(MODELS[0]))


def test_punctuation_setting_is_on_by_default():
    punctuation = json.loads(SCHEMA.read_text())["properties"]["punctuation"]

    assert punctuation["type"] == "boolean"
    assert punctuation["default"] is True


async def test_punctuation_off_drops_the_inferred_marks(jp_ws_fetch, parecs, monkeypatch, tmp_path):
    async def transcribe(self, pcm, language):
        # Hello and world, the model's own '?' after hello, and the word "comma" - a spoken mark.
        return [("▁hello", 0), ("?", 0), ("▁world", 0), ("▁comma", 0)]

    monkeypatch.setattr(Model, "transcribe", transcribe)
    ws = await jp_ws_fetch(*ROUTE)
    await ws.write_message(
        json.dumps({"type": "start", "model": "bark-3.0-clean", "language": "en", "punctuation": False})
    )

    assert await frame(ws) == {"type": "status", "state": "loading"}
    assert await frame(ws) == {"type": "status", "state": "listening"}
    await stop_after_speech(ws, tmp_path)
    # The model's '?' goes; the spoken comma stays. The text comes as soon as the spoken mark is heard,
    # so more level and draft frames follow it before the stop.
    assert await written(ws) == {"type": "text", "text": "hello world,"}
    while (received := await frame(ws))["type"] != "status":
        pass
    assert received == {"type": "status", "state": "stopped"}
    ws.close()
