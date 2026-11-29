import asyncio
import io
import json
import time
import urllib.request

import brotli
import pytest

from jupyterlab_dictation_extension import transcriber
from jupyterlab_dictation_extension.models import MODELS
from jupyterlab_dictation_extension.transcriber import REFERENCE, Model, NemotronModel, folder, initialised, model_for

ROUTE = ("jupyterlab-dictation-extension", "stream")
REVISION = "4be3a531cc981843978fbb4ba20bf85de60091f3"
INIT = json.dumps({"type": "init", "model": "bark-3.0-clean", "language": "en"})
NEMOTRON = "nemotron-streaming-en-0.6b"
NEMOTRON_REVISION = "52056fdc070914a48dcd68b31b44d6a6f5b85902"
NEMOTRON_INIT = json.dumps({"type": "init", "model": NEMOTRON, "language": "en"})


def fetches(monkeypatch):
    """Collect each URL the transcriber fetches; the fetch itself still happens."""
    urls = []
    urlopen = urllib.request.urlopen

    def record(url, *args, **kwargs):
        urls.append(url)
        return urlopen(url, *args, **kwargs)

    monkeypatch.setattr(transcriber.urllib.request, "urlopen", record)
    return urls


async def frames(ws):
    """The frames of one init, up to the self-test result or a failed step."""
    received = []
    while True:
        frame = json.loads(await asyncio.wait_for(ws.read_message(), 300))
        received.append(frame)
        if frame.get("state") == "failed" or (frame.get("step"), frame.get("state")) == ("selftest", "done"):
            return received


def test_default_model_is_the_free_bark_revision_acc_model_51_pinned(monkeypatch, cache):
    entry = MODELS[0]
    assert entry["source_url"].startswith("https://huggingface.co/ConwayResearch/Underdog-Bark-3.0-Clean/")
    assert entry["licence"] == "CC BY 4.0"
    assert (entry["repo"], entry["revision"]) == ("codingSalafi/akoway-bark-3.0-clean-onnx", REVISION)
    urls = []

    def urlopen(url, timeout):
        urls.append(url)
        return io.BytesIO(brotli.compress(b"onnx") if url.endswith(".br") else b"notice")

    monkeypatch.setattr(transcriber.urllib.request, "urlopen", urlopen)
    br = len(brotli.compress(b"onnx"))
    monkeypatch.setitem(entry, "files", {name: br if name.endswith(".br") else 6 for name in entry["files"]})

    Model(entry)._download(lambda done: None)

    # Every file comes from the pinned commit, never from a branch.
    assert urls == [f"https://huggingface.co/{entry['repo']}/resolve/{REVISION}/{name}" for name in entry["files"]]
    assert (folder(entry) / "encoder.int8.onnx").read_bytes() == b"onnx"  # unpacked as it arrived


def test_the_nemotron_entry_is_the_pinned_int8_stream_acc_model_69_nemotron(monkeypatch, cache):
    entry = next(entry for entry in MODELS if entry["id"] == NEMOTRON)

    # The model, its export and the pinned revision, the four files and the licence with its notice.
    assert entry["repo"] == "csukuangfj2/sherpa-onnx-nemotron-speech-streaming-en-0.6b-560ms-int8-2026-04-25"
    assert entry["revision"] == NEMOTRON_REVISION
    assert entry["kind"] == "streaming"
    assert entry["licence"] == "NVIDIA Open Model License"
    assert entry["licence_url"] == "https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license/"
    assert entry["licence_notice"] == "Licensed by NVIDIA Corporation under the NVIDIA Open Model License"
    assert entry["files"] == {
        "encoder.int8.onnx": 652916849,
        "decoder.int8.onnx": 7257753,
        "joiner.int8.onnx": 1735862,
        "tokens.txt": 8952,
    }
    assert entry["size"] == 661919416
    urls = []

    def urlopen(url, timeout):
        urls.append(url)
        return io.BytesIO(b"onnx")

    monkeypatch.setattr(transcriber.urllib.request, "urlopen", urlopen)
    monkeypatch.setitem(entry, "files", {name: 4 for name in entry["files"]})  # the sizes above stand

    Model(entry)._download(lambda done: None)

    # Every file comes from the pinned commit, never from a branch.
    assert urls == [f"https://huggingface.co/{entry['repo']}/resolve/{NEMOTRON_REVISION}/{name}" for name in entry["files"]]


def test_a_streaming_entry_gets_the_stream_model_and_a_missing_kind_the_single_model_acc_model_69_nemotron():
    assert type(model_for(MODELS[0])) is Model  # Bark carries no kind
    assert type(model_for(MODELS[1])) is NemotronModel
    assert type(model_for({**MODELS[0], "kind": "streaming"})) is NemotronModel
    assert type(model_for({**MODELS[1], "kind": "single"})) is Model


def test_a_download_cut_short_is_fetched_again_acc_init_43_untilpass(monkeypatch, cache):
    entry = MODELS[0]
    monkeypatch.setitem(entry, "files", {"fast/LICENSE-NOTICE.txt": 6})
    target = folder(entry) / "LICENSE-NOTICE.txt"

    # The server closes after 3 of the 6 bytes; the cut file is not kept as the file.
    monkeypatch.setattr(transcriber.urllib.request, "urlopen", lambda url, timeout: io.BytesIO(b"not"))
    with pytest.raises(OSError, match="3 of 6 bytes"):
        Model(entry)._download(lambda done: None)
    assert not target.exists()

    monkeypatch.setattr(transcriber.urllib.request, "urlopen", lambda url, timeout: io.BytesIO(b"notice"))
    Model(entry)._download(lambda done: None)
    assert target.read_bytes() == b"notice"


async def test_first_init_downloads_the_model_once_acc_init_14_firstuse_acc_init_21_download(
    jp_ws_fetch, monkeypatch, cache
):
    # Two small files of the pinned revision stand in for the 243 MB set; the model is a stub.
    files = {"fast/LICENSE-NOTICE.txt": 897, "fast/tokens.txt.br": 35787}
    monkeypatch.setitem(MODELS[0], "files", files)
    monkeypatch.setitem(MODELS[0], "size", sum(files.values()))
    monkeypatch.setattr(Model, "_load", lambda self: ())
    monkeypatch.setattr(Model, "_decode", lambda self, audio: [("▁" + word, 0) for word in REFERENCE.split()])
    urls = fetches(monkeypatch)
    ws = await jp_ws_fetch(*ROUTE)

    # The server is up and the socket open, and nothing has downloaded yet.
    assert urls == [] and not cache.exists()
    await ws.write_message(INIT)
    received = await frames(ws)

    assert len(urls) == 2
    assert received[0] == {"type": "step", "step": "download", "state": "running"}
    progress = [frame for frame in received if frame["type"] == "progress"]
    assert progress[-1] == {"type": "progress", "done": 36684, "total": 36684}
    assert [frame["done"] for frame in progress] == sorted(frame["done"] for frame in progress)
    assert [(frame["step"], frame["state"]) for frame in received if frame["type"] == "step"] == [
        ("download", "running"),
        ("download", "done"),
        ("load", "running"),
        ("load", "done"),
        ("selftest", "running"),
        ("selftest", "done"),
    ]
    assert (folder(MODELS[0]) / "tokens.txt").read_text().startswith("<unk> 0\n")  # unpacked
    assert (folder(MODELS[0]) / "LICENSE-NOTICE.txt").stat().st_size == 897

    # A second init downloads nothing again.
    await ws.write_message(INIT)
    received = await frames(ws)
    assert len(urls) == 2
    assert {"type": "progress", "done": 36684, "total": 36684} in received
    ws.close()


async def until(ws, done):
    """The frames up to and including the first one done(frame) holds for."""
    received = []
    while not received or not done(received[-1]):
        received.append(json.loads(await ws.read_message()))
    return received


def slow(monkeypatch):
    """A download stub: the notice arrives whole; the encoder keeps arriving, 1000 bytes a read, for 20 s.

    Returns the list that gets one entry per read of the encoder.
    """
    files = {"fast/LICENSE-NOTICE.txt": 6, "fast/encoder.int8.onnx": 1 << 30}
    monkeypatch.setitem(MODELS[0], "files", files)
    monkeypatch.setitem(MODELS[0], "size", sum(files.values()))
    reads = []

    class Slow(io.RawIOBase):
        def read(self, size):
            reads.append(size)
            time.sleep(0.005)
            return b"x" * 1000 if len(reads) < 4000 else b""

    def urlopen(url, timeout):
        return io.BytesIO(b"notice") if url.endswith(".txt") else Slow()

    monkeypatch.setattr(transcriber.urllib.request, "urlopen", urlopen)
    return reads


async def test_cancel_stops_the_download_and_deletes_its_files_acc_init_59_cancel(jp_ws_fetch, monkeypatch, cache):
    reads = slow(monkeypatch)
    target = folder(MODELS[0])
    ws = await jp_ws_fetch(*ROUTE)
    await ws.write_message(INIT)
    await asyncio.wait_for(until(ws, lambda frame: frame.get("done", 0) > 6), 10)
    assert (target / "LICENSE-NOTICE.txt").exists() and (target / "encoder.int8.onnx.part").exists()

    await ws.write_message(json.dumps({"type": "cancel"}))
    received = await asyncio.wait_for(until(ws, lambda frame: frame.get("state") == "failed"), 10)

    assert received[-1] == {"type": "step", "step": "download", "state": "failed", "reason": "cancelled"}
    stopped = len(reads)
    await asyncio.sleep(0.2)
    assert len(reads) == stopped  # no read after the cancel
    assert not target.exists()  # the finished file and the part file with it
    assert not initialised(MODELS[0])
    ws.close()


async def test_a_closed_socket_cancels_its_running_init_acc_init_59_cancel(jp_ws_fetch, monkeypatch, cache):
    reads = slow(monkeypatch)
    target = folder(MODELS[0])
    ws = await jp_ws_fetch(*ROUTE)
    await ws.write_message(INIT)
    await asyncio.wait_for(until(ws, lambda frame: frame.get("done", 0) > 6), 10)

    ws.close()  # a page reload or a dropped connection: no cancel message arrives

    async def deleted():
        while target.exists():
            await asyncio.sleep(0.01)

    await asyncio.wait_for(deleted(), 10)  # the finished file and the part file with it
    stopped = len(reads)
    await asyncio.sleep(0.2)
    assert len(reads) == stopped  # no read after the close
    # The closed socket's init has released the model, so the next init starts at once.
    ws = await jp_ws_fetch(*ROUTE)
    await ws.write_message(INIT)
    first = json.loads(await asyncio.wait_for(ws.read_message(), 10))
    assert first == {"type": "step", "step": "download", "state": "running"}
    await ws.write_message(json.dumps({"type": "cancel"}))
    await asyncio.wait_for(until(ws, lambda frame: frame.get("state") == "failed"), 10)
    ws.close()
