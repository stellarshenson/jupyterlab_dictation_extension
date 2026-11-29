import asyncio
import json
import sys

from jupyterlab_dictation_extension import routes
from jupyterlab_dictation_extension.models import MODELS
from jupyterlab_dictation_extension.transcriber import REFERENCE, Model, folder, words

from .test_model import INIT, NEMOTRON, NEMOTRON_INIT, ROUTE, frames

START = json.dumps({"type": "start", "model": "bark-3.0-clean", "language": "en"})


async def reported(jp_fetch, model):
    """The initialisation the model list reports for `model`."""
    response = await jp_fetch("jupyterlab-dictation-extension", "models")
    return {entry["id"]: entry["initialised"] for entry in json.loads(response.body)}[model]


async def initialised(jp_fetch):
    """The initialisation the model list reports for the default model."""
    return await reported(jp_fetch, "bark-3.0-clean")


async def frame(ws):
    return json.loads(await asyncio.wait_for(ws.read_message(), 10))


async def test_selftest_transcribes_the_shipped_sample_acc_init_42_selftest(jp_ws_fetch, jp_fetch, bark_cache):
    (folder(MODELS[0]) / "passed").unlink(missing_ok=True)  # an earlier run recorded a pass
    assert await initialised(jp_fetch) is False
    ws = await jp_ws_fetch(*ROUTE)

    await ws.write_message(INIT)
    received = await frames(ws)

    result = received[-1]
    assert (result["step"], result["state"]) == ("selftest", "done")
    assert words(result["text"]) == words(REFERENCE)
    assert await initialised(jp_fetch) is True
    ws.close()


async def test_nemotron_selftest_transcribes_the_shipped_sample_acc_model_69_nemotron(
    jp_ws_fetch, jp_fetch, nemotron_cache
):
    entry = next(entry for entry in MODELS if entry["id"] == NEMOTRON)
    (folder(entry) / "passed").unlink(missing_ok=True)  # an earlier run recorded a pass
    assert await reported(jp_fetch, NEMOTRON) is False
    ws = await jp_ws_fetch(*ROUTE)

    await ws.write_message(NEMOTRON_INIT)
    received = await frames(ws)

    result = received[-1]
    assert (result["step"], result["state"]) == ("selftest", "done")
    assert words(result["text"]) == words(REFERENCE)
    assert await reported(jp_fetch, NEMOTRON) is True
    ws.close()


async def test_failed_selftest_gives_the_reason_and_records_no_pass_acc_init_42_selftest(
    jp_ws_fetch, jp_fetch, monkeypatch
):
    monkeypatch.setattr(Model, "_download", lambda self, progress: None)
    monkeypatch.setattr(Model, "_load", lambda self: ())
    monkeypatch.setattr(Model, "_decode", lambda self, audio: [])  # a model that hears nothing
    ws = await jp_ws_fetch(*ROUTE)

    await ws.write_message(INIT)
    received = await frames(ws)

    assert received[-1] == {
        "type": "step",
        "step": "selftest",
        "state": "failed",
        "reason": f'the model heard "", not "{REFERENCE}"',
    }
    assert await initialised(jp_fetch) is False
    ws.close()


async def test_start_waits_for_a_pass_kept_on_disk_acc_init_43_untilpass_acc_init_44_loading(
    jp_ws_fetch, jp_fetch, monkeypatch
):
    monkeypatch.setattr(Model, "_load", lambda self: ())
    # parec stands in as a silent source that waits to be stopped
    silence = "import sys, time; sys.stdout.buffer.write(bytes(3200)); sys.stdout.flush(); time.sleep(60)"
    monkeypatch.setattr(routes, "PAREC", [sys.executable, "-c", silence])
    ws = await jp_ws_fetch(*ROUTE)

    # No pass recorded: the start is refused with a code the browser acts on.
    assert await initialised(jp_fetch) is False
    await ws.write_message(START)
    assert await frame(ws) == {
        "type": "error",
        "code": "uninitialised",
        "message": "Underdog Bark 3.0 Clean (ONNX) has not passed initialisation",
    }
    assert await frame(ws) == {"type": "status", "state": "stopped"}

    # A pass an earlier server recorded on disk: the start loads the model, then listens.
    folder(MODELS[0]).mkdir(parents=True)
    (folder(MODELS[0]) / "passed").write_text(REFERENCE)
    assert await initialised(jp_fetch) is True
    await ws.write_message(START)
    assert await frame(ws) == {"type": "status", "state": "loading"}
    assert await frame(ws) == {"type": "status", "state": "listening"}
    await ws.write_message(json.dumps({"type": "stop"}))
    # The level of the silent chunk comes first when the server read it before the stop.
    while (received := await frame(ws))["type"] == "level":
        pass
    assert received == {"type": "status", "state": "stopped"}
    ws.close()
