"""LavaSR v2 bandwidth extension to 48 kHz, without torch.

enhancer.onnx maps mono 24 kHz audio to the 48 kHz resampled signal, the
magnitude and the phase of the 48 kHz spectrogram. This module rebuilds the
complex spectrum, runs the ISTFT and blends the original low band up to the
12 kHz cutoff. It imports numpy only; the caller passes the finished
onnxruntime session.
"""
import numpy as np

SAMPLE_RATE = 48000
INPUT_SAMPLE_RATE = 24000
N_FFT = 2048
HOP_LENGTH = 512
PAD = (N_FFT - HOP_LENGTH) // 2
CUTOFF_HZ = 12000
TRANSITION_BINS = 1024

# The graph's ISTFT window is torch.hann_window(2048) with periodic=True.
_WINDOW = (0.5 - 0.5 * np.cos(2.0 * np.pi * np.arange(N_FFT) / N_FFT)).astype(np.float32)
_WINDOW_SQUARE = _WINDOW * _WINDOW


def _istft(magnitude, phase):
    """ISTFT with the head's periodic Hann window and 'same' padding."""
    spectrum = magnitude * (np.cos(phase) + 1j * np.sin(phase))
    frames = np.fft.irfft(spectrum, n=N_FFT, axis=0).astype(np.float32)
    frames *= _WINDOW[:, None]
    count = frames.shape[1]
    total = (count - 1) * HOP_LENGTH + N_FFT
    audio = np.zeros(total, dtype=np.float32)
    envelope = np.zeros(total, dtype=np.float32)
    for index in range(count):
        start = index * HOP_LENGTH
        audio[start:start + N_FFT] += frames[:, index]
        envelope[start:start + N_FFT] += _WINDOW_SQUARE
    return audio[PAD:-PAD] / envelope[PAD:-PAD]


def _merge(original, extended, length):
    """Keep the original band below 12 kHz, take the extension above it."""
    original = np.fft.rfft(original[:length])
    extended = np.fft.rfft(extended[:length])
    bins = original.size
    center = int(CUTOFF_HZ / INPUT_SAMPLE_RATE * bins)
    start = max(0, center - TRANSITION_BINS // 2)
    end = min(bins, center + TRANSITION_BINS // 2)
    ramp = ((np.linspace(-1.0, 1.0, TRANSITION_BINS) + 1.0) / 2.0)[: end - start]
    mask = np.ones(bins, dtype=np.float32)
    mask[:start] = 0.0
    mask[start:end] = 3.0 * ramp * ramp - 2.0 * ramp ** 3
    return np.fft.irfft(original + (extended - original) * mask, n=length)


def enhance(audio24, session):
    """Enhance a mono float32 waveform from 24 kHz to 48 kHz.

    audio24: 1-D float32 array at 24000 Hz, at least 385 samples.
    session: an onnxruntime session for enhancer.onnx.
    """
    audio24 = np.ascontiguousarray(audio24, dtype=np.float32)
    if audio24.ndim != 1 or audio24.size < 385:
        raise ValueError("Expected mono audio of at least 385 samples.")
    audio48, magnitude, phase = session.run(
        ["audio48", "magnitude", "phase"],
        {"audio24": audio24[np.newaxis, :]},
    )
    extended = _istft(magnitude[0], phase[0])
    length = min(audio48.shape[1], extended.size)
    return _merge(audio48[0], extended, length).astype(np.float32)
