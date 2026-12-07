"""Pitch-preserving speed change and length-preserving pitch change with pedalboard's time stretch."""
import math

import numpy as np
from pedalboard import time_stretch

from . import config


def speed(audio, factor, sample_rate=config.SAMPLE_RATE, pitch=1.0):
    """Speed up or slow down by `factor`; factor 1.5 is two thirds the length. `pitch` shifts the voice by that
    frequency ratio, the length kept; at 1.0 no pitch shift is passed."""
    if not factor > 0:
        raise ValueError("speed factor must be positive")
    if not pitch > 0:
        raise ValueError("pitch factor must be positive")
    shift = {} if pitch == 1.0 else {"pitch_shift_in_semitones": 12 * math.log2(pitch)}
    stretched = time_stretch(np.ascontiguousarray(audio, dtype=np.float32),
                             sample_rate, stretch_factor=float(factor), **shift)
    # pedalboard answers (channels, samples); the runtime's waveform is mono (samples,).
    return np.asarray(stretched, dtype=np.float32).reshape(-1)
