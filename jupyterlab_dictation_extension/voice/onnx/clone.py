"""Reference audio to the flow speaker conditioning, torch-free.

The 24 kHz waveform is cut to the flow's reference limit in a gap between words, end-gapped on a
pause exactly like pocket_tts, encoded with mimi_encoder.onnx, projected with the bundle's speaker
matrix and prefixed with the bundle's beginning-of-voice embedding. The flow graph turns that
conditioning into a KV state in one call.
"""
import math
import struct
from pathlib import Path

import numpy as np

from ..media import read, trim
from . import config
from .text import estimate_max_gen_len

END_PAUSE = 0.08  # seconds of silence conditioning appends after the reference's last word
# The flow's KV capacity is shared by the reference conditioning (one BOS frame plus the clip's
# latents at 12.5 a second), a text chunk's tokens and that chunk's generation limit, plus one
# step; a full 50-token chunk leaves 227 frames. One more frame stays free for the encoder's
# rounding of the trailing pause, so a reference lasts at most 17.92 s.
MAX_REFERENCE_SECONDS = (
    config.FLOW_CAPACITY - config.MAX_TOKENS_PER_CHUNK
    - estimate_max_gen_len(config.MAX_TOKENS_PER_CHUNK) - 3
) / config.FRAME_RATE - END_PAUSE


def read_wav(path):
    """Mono float32 and rate from a RIFF PCM or IEEE-float WAV, or from a clip folder's m4a."""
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
    width = bits // 8
    if width not in (1, 2, 3, 4, 8):
        raise ValueError(f"unsupported sample width {bits} bits: {path}")
    count = len(payload) // (width * channels)
    if tag == 1 and bits == 8:
        samples = (np.frombuffer(payload, np.uint8).astype(np.float32) - 128.0) / 128.0
    elif tag == 1 and bits == 16:
        samples = np.frombuffer(payload, "<i2").astype(np.float32) / 32768.0
    elif tag == 1 and bits == 24:
        raw = np.frombuffer(payload, np.uint8).reshape(-1, 3).astype(np.int32)
        values = raw[:, 0] | (raw[:, 1] << 8) | (raw[:, 2] << 16)
        values = (values ^ 0x800000) - 0x800000
        samples = values.astype(np.float32) / 8388608.0
    elif tag == 1 and bits == 32:
        samples = np.frombuffer(payload, "<i4").astype(np.float32) / 2147483648.0
    elif tag == 3 and bits == 32:
        samples = np.frombuffer(payload, "<f4").astype(np.float32)
    elif tag == 3 and bits == 64:
        samples = np.frombuffer(payload, "<f8").astype(np.float32)
    else:
        raise ValueError(f"unsupported WAV format tag {tag} with {bits} bits: {path}")
    samples = samples[: count * channels].reshape(count, channels)
    mono = samples.mean(axis=1) if channels > 1 else samples[:, 0]
    if not np.isfinite(mono).all():
        raise ValueError(f"reference contains nonfinite samples: {path}")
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


def resample(audio, rate, target=config.MIMI_SAMPLE_RATE):
    """Rational polyphase resampling with scipy resample_poly's filter."""
    if rate == target:
        return audio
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


def end_on_pause(audio, sample_rate=config.MIMI_SAMPLE_RATE,
                 pause_sec=END_PAUSE, fade_sec=0.02, floor_db=35.0):
    """Cut trailing silence, fade the last 20 ms and append 80 ms of silence."""
    frame = max(1, int(0.02 * sample_rate))
    count = audio.size // frame
    if count == 0:
        return audio
    frames = audio[: count * frame].reshape(count, frame)
    rms = np.sqrt((frames.astype(np.float32) ** 2).mean(axis=1))
    db = 20.0 * np.log10(rms + 1e-12)
    loud = np.nonzero(db > db.max() - floor_db)[0]
    end = (int(loud[-1]) + 1) * frame
    trimmed = audio[:end].copy()
    fade = min(int(fade_sec * sample_rate), end)
    trimmed[end - fade:] *= np.linspace(1.0, 0.0, fade, dtype=np.float32)
    return np.concatenate([trimmed, np.zeros(int(pause_sec * sample_rate), dtype=np.float32)])


def conditioning(encoder_session, reference, speaker, bos_before_voice, max_seconds=None):
    """Speaker conditioning [1, frames, 512] with the beginning-of-voice prefix; max_seconds cuts the
    reference in a gap between words."""
    audio, rate = read_wav(reference)
    if max_seconds is not None:
        audio = trim(audio, rate, max_seconds)
    audio = end_on_pause(resample(audio, rate))
    waveform_input = encoder_session.get_inputs()[0].name
    latents = encoder_session.run(None, {waveform_input: audio[None].copy()})[0][0]
    projected = (latents.astype(np.float32) @ speaker.T).astype(np.float32)
    return np.concatenate([bos_before_voice, projected[None]], axis=1).astype(np.float32)
