"""The worker's normalisation: the speech level at -20 dBFS and the peak cap."""

import importlib
import sys

import numpy as np
import pytest

from jupyterlab_dictation_extension.voice.onnx import config


def test_a_quiet_sine_and_a_loud_burst_land_at_the_level_and_the_cap(tmp_path, monkeypatch):
    for name in ("VOICE_CORE_DIR", "VOICE_ENHANCER_DIR", "VOICE_OUTPUT_DIR"):
        monkeypatch.setenv(name, str(tmp_path))
    monkeypatch.delitem(sys.modules, "jupyterlab_dictation_extension.voice.worker", raising=False)
    worker = importlib.import_module("jupyterlab_dictation_extension.voice.worker")

    rate = config.SAMPLE_RATE
    time = np.arange(rate) / rate
    audio = (0.01 * np.sin(2 * np.pi * 220 * time)).astype(np.float32)
    audio[rate // 2 : rate // 2 + rate // 100] = 0.8  # a 10 ms burst inside one 20 ms frame
    out = worker.normalise(audio, rate)

    assert out.ndim == 1 and out.dtype == np.float32
    frame = rate // 50
    levels = np.sqrt(np.mean(out[: len(out) // frame * frame].reshape(-1, frame) ** 2, axis=1))
    assert np.percentile(levels, 90) == pytest.approx(0.1, abs=1e-3)
    assert np.max(np.abs(out)) == pytest.approx(0.95)
