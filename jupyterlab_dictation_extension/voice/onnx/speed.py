"""Pitch-preserving speed change with pedalboard's time stretch."""
import numpy as np
from pedalboard import time_stretch

from . import config


def speed(audio, factor, sample_rate=config.SAMPLE_RATE):
    """Speed up or slow down by `factor`; factor 1.5 is two thirds the length."""
    if not factor > 0:
        raise ValueError("speed factor must be positive")
    stretched = time_stretch(np.ascontiguousarray(audio, dtype=np.float32),
                             sample_rate, stretch_factor=float(factor))
    # pedalboard answers (channels, samples); the runtime's waveform is mono (samples,).
    return np.asarray(stretched, dtype=np.float32).reshape(-1)
