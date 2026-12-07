"""The noise stream of torch's CPU normal_ at the same seed, in numpy.

torch's CPU generator is an MT19937 engine seeded with init_genrand. For a
contiguous float tensor it draws one uniform per element with a 24-bit mantissa
and then applies the eight-pair Box-Muller of its AVX2 kernel: in each block of
16 uniforms, values j and j+8 are radius*cos(theta) and radius*sin(theta) with
radius = sqrt(-2*log(1-u[j])) and theta = 2*pi*u[j+8]. numpy's MT19937 with the
same initial state produces the identical word stream, and the transform below
matches torch's output within one ulp.
"""
import math

import numpy as np

from . import config

_N = 624


def _init_genrand(seed):
    state = [0] * _N
    state[0] = seed & 0xFFFFFFFF
    for index in range(1, _N):
        previous = state[index - 1]
        state[index] = (1812433253 * (previous ^ (previous >> 30)) + index) & 0xFFFFFFFF
    return np.array(state, dtype=np.uint32)


class TorchNormal:
    """Float32 normal draws in the shape [1, 32] the flow step consumes."""

    def __init__(self, seed, std=math.sqrt(config.TEMP)):
        self._rng = np.random.MT19937()
        self._rng.state = {
            "bit_generator": "MT19937",
            "state": {"key": _init_genrand(int(seed)), "pos": _N},
        }
        self._std = np.float32(std)

    def draw(self):
        raw = self._rng.random_raw(32).astype(np.uint32)
        uniforms = (raw & np.uint32(0xFFFFFF)).astype(np.float32) * np.float32(2.0 ** -24)
        out = np.empty((1, 32), dtype=np.float32)
        for start in (0, 16):
            block = uniforms[start:start + 16]
            radius = np.sqrt(np.float32(-2.0) * np.log(np.float32(1.0) - block[:8])).astype(np.float32)
            theta = (np.float32(2.0 * math.pi) * block[8:]).astype(np.float32)
            out[0, start:start + 8] = (radius * np.cos(theta)).astype(np.float32) * self._std
            out[0, start + 8:start + 16] = (radius * np.sin(theta)).astype(np.float32) * self._std
        return out
