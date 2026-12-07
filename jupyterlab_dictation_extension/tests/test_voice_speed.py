"""The speed change's waveform shape and the seconds the worker reports for it."""

import numpy as np

from jupyterlab_dictation_extension.voice.onnx import config, speed


def test_a_speed_change_is_a_one_dimensional_waveform_with_non_zero_seconds():
    audio = np.zeros(config.SAMPLE_RATE, dtype=np.float32)
    changed = speed(audio, 1.5)
    assert changed.ndim == 1
    # The worker reports round(len(audio) / rate, 3); a 2-D (1, n) answer made it 0.0.
    assert round(len(changed) / config.SAMPLE_RATE, 3) > 0
