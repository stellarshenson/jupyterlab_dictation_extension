import fcntl
import functools
import hashlib
import itertools
import os
import pickle
import shutil
import sys
from contextlib import contextmanager
from pathlib import Path

import pytest

from jupyterlab_dictation_extension import transcriber
from jupyterlab_dictation_extension.models import MODELS

# As in the browser tests: the real package takes 0.8 s to import, in every worker, for formats no schema here uses
sys.path.insert(0, str(Path(__file__).parent / "ui-tests" / "stubs"))

pytest_plugins = ("pytest_jupyter.jupyter_server", )

# The number grammar is a pure library function that takes 2 ms a call; the stream tests ask it the same few hundred
# texts 400000 times
transcriber.itn_normalize_sentence_lang = functools.cache(transcriber.itn_normalize_sentence_lang)

# numpy asks the kernel for huge pages; while memory was fragmented, the wait for them made some runs minutes longer.
# The parallel workers inherit this.
os.environ["NUMPY_MADVISE_HUGEPAGE"] = "0"

SESSIONS = []  # Bark as shared_decodes loaded it in this worker


@pytest.fixture
def jp_server_config(jp_server_config):
    return {
        "ServerApp": {
            "jpserver_extensions": {"jupyterlab_dictation_extension": True},
            # Test against a server which requires authentication on all endpoints
            "allow_unauthenticated_access": False,
        }
    }


@pytest.fixture(autouse=True)
def cache(tmp_path, monkeypatch):
    """Keep every test away from the server user's model cache, which the running lab reads."""
    monkeypatch.setattr(transcriber, "CACHE", tmp_path / "cache")
    return transcriber.CACHE


@pytest.fixture(autouse=True)
def no_trash(monkeypatch):
    """Keep every test away from the user's trash: a clip folder the voice manager would trash is deleted instead.
    A test that checks the trash records the calls with its own patch, which replaces this one."""
    monkeypatch.setattr("jupyterlab_dictation_extension.voice.manager.send2trash", shutil.rmtree)


def pytest_collection_modifyitems(items):
    """The dictations that share their decodes first, which are the longest tests, then the other tests of Bark, then
    those of Nemotron, each with three tests without a real model after it.

    xdist gives a worker its next test while one still runs; a long one there waits for the running one, and at the
    end of the run other workers wait for both.
    """
    items.reverse()
    items.sort(key=lambda t: ("shared_decodes" not in t.fixturenames, "bark_cache" not in t.fixturenames))
    place = {True: (4 * n for n in itertools.count()), False: (n + n // 3 + 1 for n in itertools.count())}
    items.sort(key=lambda t: next(place["real_model" in t.fixturenames]))


@contextmanager
def locked(path):
    """Hold the file lock at path, which the parallel test workers share."""
    with open(path, "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


@pytest.fixture
def real_model(request, cache, monkeypatch):
    """Puts the real model of an entry in the test's own cache, as links to the files the pytest cache keeps, with a
    self-test pass beside them, so tests in parallel workers share the files and never the pass.

    The download happens on the first run only, in one worker; the others wait for it.
    """
    if os.environ.get("CI"):
        pytest.skip("CI downloads no model weights; the real-model tests run locally")
    kept = request.config.cache.mkdir("models")

    def put(entry, seed=None):
        own = transcriber.folder(entry)
        with locked(kept / f"{entry['id']}.lock"), monkeypatch.context() as patch:
            patch.setattr(transcriber, "CACHE", kept)
            source = transcriber.folder(entry)
            if seed and seed.exists() and not (source / "encoder.int8.onnx").exists():
                source.mkdir(parents=True, exist_ok=True)
                for name in entry["files"]:
                    shutil.copyfile(seed / name, source / name)
            transcriber.Model(entry)._download(lambda done: None)
        own.mkdir(parents=True)
        for name in entry["files"]:
            name = Path(name).name.removesuffix(".br")
            (own / name).symlink_to(source / name)
        (own / "passed").write_text(transcriber.REFERENCE)
        return cache

    return put


@pytest.fixture
def bark_cache(real_model):
    """The real Bark model, a 243 MB download on the first run."""
    return real_model(MODELS[0])


@pytest.fixture
def nemotron_cache(real_model):
    """The real Nemotron model, a 662 MB download on the first run.

    The scout's copy under tmp/ seeds the pytest cache when it is new, so the first run needs no network.
    """
    seed = Path(__file__).parent / "tmp" / "workflows" / "nemotron-scout" / "scratch" / "model"
    return real_model(next(entry for entry in MODELS if entry.get("kind") == "streaming"), seed)


@pytest.fixture
def lean_sessions(monkeypatch):
    """Sessions that take less processor time for the same results, bit by bit, for tests that measure no time.

    Their threads sleep while they wait, where the default is a loop, which takes the processors from the other
    workers. disable_quant_qdq unpacks the int8 weights of the convolutions once at the load, not in every decode.
    """
    options = transcriber.ort.SessionOptions

    def lean():
        found = options()
        found.add_session_config_entry("session.intra_op.allow_spinning", "0")
        found.add_session_config_entry("session.disable_quant_qdq", "1")
        return found

    monkeypatch.setattr(transcriber.ort, "SessionOptions", lean)


class Remembered:
    """A session that keeps its results: the text decoder gets the words so far, which are the same in most decodes of
    one dictation."""

    def __init__(self, session):
        self.session, self.get_inputs, self.kept = session, session.get_inputs, {}

    def run(self, names, inputs):
        key = tuple(value.tobytes() for value in inputs.values())
        if key not in self.kept:
            self.kept[key] = self.session.run(names, inputs)
        return self.kept[key]


@pytest.fixture
def shared_decodes(lean_sessions, tmp_path_factory, worker_id, monkeypatch):
    """Decode each audio once a test run, and load Bark once a worker: the dictations of one stream at several offsets
    give the model the same bytes many times, and the model is deterministic. The folder is new in every run."""
    base = tmp_path_factory.getbasetemp()
    folder = (base if worker_id == "master" else base.parent) / "decodes"
    folder.mkdir(exist_ok=True)
    decode, load = transcriber.Model._decode, transcriber.Model._load

    def once(self, audio):
        kept = folder / hashlib.sha256(audio.tobytes()).hexdigest()
        with locked(f"{kept}.lock"):  # a test that needs an audio another one decodes waits for it
            if not kept.exists():
                kept.write_bytes(pickle.dumps(decode(self, audio)))
        return pickle.loads(kept.read_bytes())

    def loaded(self):
        if not SESSIONS:
            preprocessor, encoder, decoder, joiner, tokens = load(self)
            SESSIONS.append((preprocessor, encoder, Remembered(decoder), joiner, tokens))
        return SESSIONS[0]

    monkeypatch.setattr(transcriber.Model, "_decode", once)
    monkeypatch.setattr(transcriber.Model, "_load", loaded)
