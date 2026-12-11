"""VoiceFixer mode 0 speech enhancement, torch-free.

A portable reimplementation of voicefixer 0.1.3 ``restore_inmem(mode=0)`` that
needs numpy, onnxruntime and the standard library only:

    WAV -> resample to 44100 Hz -> |STFT(window 2048, hop 441, center,
    reflect, periodic Hann)| -> mel filter bank -> analysis graph -> denoised
    mel -> 10**clip(mel, max=5) -> vocoder graph -> energy unify at 1.0 ->
    center trim -> concatenate 30 s segments.

The graphs are analysis.onnx and vocoder.onnx from the same directory; the mel
filter bank is mel_fb.npy.  No torch import anywhere.

Vendored from voicefixer_onnx.py of stellars/voicefixer-onnx at revision
f4418fa90b1228e9173fd874f3b0eb386dcd3b38; the sessions use the engine's thread count.
"""
import math
import struct
from pathlib import Path

import numpy as np
import onnxruntime as ort

from ..media import read
from .sessions import THREADS

N_FFT = 2048
HOP = 441
SAMPLE_RATE = 44100
SEG_LENGTH = SAMPLE_RATE * 30

# librosa.filters.get_window('hann', 2048, fftbins=True) = periodic Hann
_WINDOW = 0.5 - 0.5 * np.cos(2.0 * np.pi * np.arange(N_FFT) / N_FFT)


def read_wav(path):
    """Mono float32 and rate from a 16-bit PCM or 32/64-bit float RIFF WAV, or from a clip folder's m4a."""
    if Path(path).suffix == ".m4a":
        return read(path)
    data = Path(path).read_bytes()
    if len(data) < 12 or data[:4] != b"RIFF" or data[8:12] != b"WAVE":
        raise ValueError(f"not a RIFF/WAVE file: {path}")
    position = 12
    fmt = None
    payload = None
    while position + 8 <= len(data):
        chunk_id = data[position:position + 4]
        size = struct.unpack_from("<I", data, position + 4)[0]
        body = data[position + 8:position + 8 + size]
        if chunk_id == b"fmt ":
            fmt = body
        elif chunk_id == b"data":
            payload = body
        position += 8 + size + (size & 1)
    if fmt is None or payload is None:
        raise ValueError(f"WAV file misses the fmt or data chunk: {path}")
    tag, channels, rate, _, _, bits = struct.unpack_from("<HHIIHH", fmt, 0)
    if tag == 0xFFFE and len(fmt) >= 26:
        tag = struct.unpack_from("<H", fmt, 24)[0]
    if channels < 1 or rate < 1:
        raise ValueError(f"invalid channel count or sample rate: {path}")
    if tag == 1 and bits == 16:
        samples = np.frombuffer(payload, "<i2").astype(np.float32) / 32768.0
    elif tag == 3 and bits == 32:
        samples = np.frombuffer(payload, "<f4").astype(np.float32)
    elif tag == 3 and bits == 64:
        samples = np.frombuffer(payload, "<f8").astype(np.float32)
    else:
        raise ValueError(f"unsupported WAV format tag {tag} with {bits} bits: {path}")
    count = len(payload) // (bits // 8 * channels)
    samples = samples[: count * channels].reshape(count, channels)
    mono = samples.mean(axis=1) if channels > 1 else samples[:, 0]
    if not np.isfinite(mono).all():
        raise ValueError(f"WAV file contains nonfinite samples: {path}")
    return np.ascontiguousarray(mono, dtype=np.float32), rate


def _polyphase(filt, audio, up, down, out_len, chunk=65536):
    length = filt.size
    taps = int(math.ceil(length / up)) + 1
    result = np.empty(out_len, dtype=np.float32)
    audio64 = audio.astype(np.float64)
    filt64 = filt.astype(np.float64)
    for start in range(0, out_len, chunk):
        stop = min(out_len, start + chunk)
        index = np.arange(start, stop, dtype=np.int64)
        base = index * down
        first = -((-(base - length + 1)) // up)
        taps_index = first[:, None] + np.arange(taps, dtype=np.int64)[None, :]
        tap = base[:, None] - taps_index * up
        valid = (taps_index >= 0) & (taps_index < audio.size) & (tap >= 0) & (tap < length)
        source = np.clip(taps_index, 0, audio.size - 1)
        coefficient = np.clip(tap, 0, length - 1)
        result[start:stop] = np.where(valid, filt64[coefficient] * audio64[source], 0.0).sum(axis=1)
    return result


def resample(audio, rate, target=SAMPLE_RATE):
    """Rational polyphase resampling with scipy resample_poly's filter."""
    if rate == target:
        return np.asarray(audio, dtype=np.float32)
    factor = math.gcd(rate, target)
    up, down = target // factor, rate // factor
    half = 10 * max(up, down)
    offsets = np.arange(2 * half + 1) - half
    window = np.kaiser(2 * half + 1, 5.0)
    filt = np.sinc(offsets / max(up, down)) / max(up, down) * window
    filt /= filt.sum()
    filt = (filt * up).astype(np.float32)
    pre_pad = down - half % down
    remove = (half + pre_pad) // down
    filt = np.concatenate([np.zeros(pre_pad, dtype=np.float32), filt])
    total = audio.size * up
    n_out = total // down + (1 if total % down else 0)
    return _polyphase(filt, audio, up, down, n_out + remove)[remove:remove + n_out]


def stft_magnitude(wav):
    """(samples,) -> (frames, 1025) magnitude, float64."""
    x = np.asarray(wav, dtype=np.float64)
    xp = np.pad(x, (N_FFT // 2, N_FFT // 2), mode="reflect")
    n_frames = (len(xp) - N_FFT) // HOP + 1
    idx = np.arange(N_FFT)[None, :] + HOP * np.arange(n_frames)[:, None]
    frames = xp[idx] * _WINDOW
    spec = np.fft.rfft(frames, n=N_FFT, axis=-1)
    power = spec.real ** 2 + spec.imag ** 2
    return np.sqrt(np.maximum(power, 1e-8))


def segments(wav):
    """VoiceFixer restore_inmem segmentation: 30 s chunks, short last chunk."""
    n = len(wav)
    out = []
    break_point = SEG_LENGTH
    while break_point < n + SEG_LENGTH:
        out.append(wav[break_point - SEG_LENGTH:break_point])
        break_point += SEG_LENGTH
    return out


def trim_center(est, ref_len):
    """VoiceFixer _trim_center for a 1-D estimate."""
    diff = abs(len(est) - ref_len)
    if len(est) == ref_len:
        return est
    if len(est) > ref_len:
        return est[int(diff // 2):-int(diff // 2)][: min(len(est), ref_len)]
    return est[:ref_len]


class Enhancer:
    """Both ONNX graphs plus the mel filter bank, loaded once."""

    def __init__(self, model_dir, intra_op_threads=THREADS):
        model_dir = Path(model_dir)
        options = ort.SessionOptions()
        options.intra_op_num_threads = intra_op_threads
        options.inter_op_num_threads = 1
        providers = ["CPUExecutionProvider"]
        self.analysis = ort.InferenceSession(
            str(model_dir / "analysis.onnx"), options, providers=providers)
        self.vocoder = ort.InferenceSession(
            str(model_dir / "vocoder.onnx"), options, providers=providers)
        self.mel_fb = np.load(model_dir / "mel_fb.npy")

    def enhance(self, wav, rate):
        """Mono float32 in at any rate -> enhanced float32 at 44100 Hz."""
        wav = resample(np.asarray(wav, dtype=np.float32), rate)
        outs = []
        for seg in segments(wav):
            sp = stft_magnitude(seg).astype(np.float32)[None, None]
            mel = self.analysis.run(["mel"], {"sp": sp})[0]
            denoised = (10.0 ** np.clip(mel.astype(np.float64), -np.inf, 5.0)).astype(np.float32)
            m = denoised[:, 0]  # (1, frames, 128)
            if m.shape[1] % 2 == 1:
                # The vocoder graph pads a constant 4 frames; one zero frame
                # normalises to -4, which reproduces the torch T%2+4 pad.
                m = np.concatenate([m, np.zeros((1, 1, 128), dtype=np.float32)], axis=1)
            wav_seg = self.vocoder.run(["wav"], {"mel": m[:, None]})[0].reshape(-1)
            peak = float(np.abs(wav_seg).max())
            if peak > 1.0:
                wav_seg = wav_seg / peak
            outs.append(trim_center(wav_seg, len(seg)))
        out = np.concatenate(outs) if len(outs) > 1 else outs[0]
        return np.ascontiguousarray(out, dtype=np.float32)

    def enhance_file(self, path):
        """Read a WAV, resample it and return the enhanced 44100 Hz float32 audio."""
        audio, rate = read_wav(path)
        return self.enhance(audio, rate)
