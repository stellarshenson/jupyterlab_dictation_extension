"""The decoder state rebuild and the worker's refusal of non-finite audio (DEF-VOICE-24)."""

import importlib
import sys

import numpy as np
import pytest

from jupyterlab_dictation_extension.voice.onnx import config
from jupyterlab_dictation_extension.voice.onnx.engine import Engine

CAPACITY = 2048
BLOCK_SAMPLES = config.DECODER_FRAMES * config.SAMPLES_PER_LATENT_24K


class _Input:
    """One decoder graph input: its name, ort type and shape."""

    def __init__(self, name, type_, shape):
        self.name = name
        self.type = type_
        self.shape = shape


class _NaNAtCapacityDecoder:
    """A decoder that answers NaN for a block that would write past its cache capacity.

    This is DEF-VOICE-24 without the 137 MB model: the real graph drops writes past
    2048 positions, the transformer's 50-position context runs off the cache end and
    softmax over an all-masked row turns the decoder audio non-finite.
    """

    def __init__(self, capacity=CAPACITY):
        self.capacity = capacity
        self.offsets = []
        self.inputs = [
            _Input("latent", "tensor(float)", [1, config.DECODER_FRAMES, 32]),
            _Input("state_00_model__cache", "tensor(float)", [2, 1, capacity, 1, 8]),
            _Input("state_01_model__offset", "tensor(int64)", [1]),
        ]
        self.outputs = ["audio"] + ["next" + value.name[5:] for value in self.inputs[1:]]

    def get_inputs(self):
        return self.inputs

    def run(self, _, feed):
        offset = int(np.asarray(feed["state_01_model__offset"]).ravel()[0])
        self.offsets.append(offset)
        if offset + config.DECODER_FRAMES * config.RATIO > self.capacity:
            audio = np.full((1, 1, BLOCK_SAMPLES), np.nan, dtype=np.float32)
        else:
            audio = np.zeros((1, 1, BLOCK_SAMPLES), dtype=np.float32)
        return [audio, feed["state_00_model__cache"], feed["state_01_model__offset"]]


def _engine(decoder):
    """An Engine with only the decoder wired, as the clone's decode step sees it."""
    engine = object.__new__(Engine)
    engine.decoder = decoder
    engine._decoder_inputs = [value.name for value in decoder.get_inputs()]
    engine._decoder_outputs = decoder.outputs
    return engine


def test_a_block_past_the_cache_is_nan_without_a_rebuild_def_voice_24():
    decoder = _NaNAtCapacityDecoder()
    feed = {
        "latent": np.zeros((1, config.DECODER_FRAMES, 32), dtype=np.float32),
        "state_00_model__cache": np.zeros((2, 1, CAPACITY, 1, 8), dtype=np.float32),
        "state_01_model__offset": np.array([CAPACITY], dtype=np.int64),
    }
    audio = decoder.run(None, feed)[0]
    assert not np.isfinite(audio).all()


def test_a_full_decoder_cache_is_rebuilt_before_the_next_block_def_voice_24():
    decoder = _NaNAtCapacityDecoder()
    engine = _engine(decoder)
    frames = 160
    encoded = np.zeros((frames, 32), dtype=np.float32)
    audio = engine._decode(encoded)
    assert audio.shape == (frames * config.SAMPLES_PER_LATENT_24K,)
    assert np.isfinite(audio).all()
    assert max(decoder.offsets) + config.DECODER_FRAMES * config.RATIO <= CAPACITY


def test_a_nan_decoder_raises_instead_of_returning_audio_def_voice_24():
    class _AlwaysNaNDecoder(_NaNAtCapacityDecoder):
        def run(self, _, feed):
            audio = np.full((1, 1, BLOCK_SAMPLES), np.nan, dtype=np.float32)
            return [audio, feed["state_00_model__cache"], feed["state_01_model__offset"]]

    engine = _engine(_AlwaysNaNDecoder())
    with pytest.raises(ValueError, match="non-finite audio for this reference"):
        engine._decode(np.zeros((16, 32), dtype=np.float32))


def test_speak_refuses_nonfinite_audio_without_writing_a_wav(tmp_path, monkeypatch):
    for name in ("VOICE_CORE_DIR", "VOICE_ENHANCER_DIR", "VOICE_OUTPUT_DIR"):
        monkeypatch.setenv(name, str(tmp_path))
    monkeypatch.delitem(sys.modules, "jupyterlab_dictation_extension.voice.worker", raising=False)
    worker = importlib.import_module("jupyterlab_dictation_extension.voice.worker")

    class _NanEngine:
        def clone(self, text, reference, enhance=True):
            return np.full(64, np.nan, dtype=np.float32)

    monkeypatch.setattr(worker, "engine", lambda: _NanEngine())
    request = {"text": "Hello.", "voice": {"type": "reference", "path": "reference.wav"}}
    with pytest.raises(ValueError, match="non-finite audio for this reference"):
        worker.speak(request)
    assert list(tmp_path.glob("*.wav")) == []


def test_load_opens_each_session_a_voice_uses_once_acc_voice_173_save_prepare(tmp_path, monkeypatch):
    opened, matched = [], []
    monkeypatch.setattr(
        "jupyterlab_dictation_extension.voice.onnx.engine.open_session", lambda path: opened.append(path.name) or path
    )
    engine = object.__new__(Engine)
    engine.dir, engine.enhancer_path = tmp_path, tmp_path / "enhancer.onnx"
    engine._encoder = engine._enhancer = None
    engine.match = matched.append

    engine.load()
    assert (opened, matched) == ([], [])

    engine.load(clone=True, enhance=True, description="an old sailor")
    engine.load(clone=True, enhance=True)
    # The clip encoder and the enhancer open once; the described voice's library loads through match.
    assert opened == ["mimi_encoder.onnx", "enhancer.onnx"]
    assert matched == ["an old sailor"]
