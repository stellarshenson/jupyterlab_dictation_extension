import os
import shutil
from pathlib import Path

import pytest

from jupyterlab_dictation_extension import transcriber
from jupyterlab_dictation_extension.models import MODELS

pytest_plugins = ("pytest_jupyter.jupyter_server", )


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


@pytest.fixture
def bark_cache(request, monkeypatch):
    """Keep the real models in the pytest cache, so the 243 MB download happens on the first run only."""
    if os.environ.get("CI"):
        pytest.skip("CI downloads no model weights; the real-model tests run locally")
    cache = request.config.cache.mkdir("models")
    monkeypatch.setattr(transcriber, "CACHE", cache)
    return cache


@pytest.fixture
def nemotron_cache(request, monkeypatch):
    """Keep the real Nemotron model in the pytest cache, so its 662 MB download happens on the first run only.

    The scout's copy under tmp/ seeds the cache when the cache is new, so the first run needs no network.
    """
    if os.environ.get("CI"):
        pytest.skip("CI downloads no model weights; the real-model tests run locally")
    cache = request.config.cache.mkdir("models")
    monkeypatch.setattr(transcriber, "CACHE", cache)
    entry = next(entry for entry in MODELS if entry.get("kind") == "streaming")
    target = transcriber.folder(entry)
    seed = Path(__file__).parent / "tmp" / "workflows" / "nemotron-scout" / "scratch" / "model"
    if not (target / "encoder.int8.onnx").exists() and (seed / "encoder.int8.onnx").exists():
        target.mkdir(parents=True, exist_ok=True)
        for name in entry["files"]:
            shutil.copyfile(seed / name, target / name)
    return cache
