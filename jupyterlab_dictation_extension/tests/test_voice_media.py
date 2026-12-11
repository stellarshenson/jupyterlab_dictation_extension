"""The uploaded clip: gaps found from the clip's own levels, long MP3s, and the full reference limit.

The owner's clips are evidence only; every case here builds its audio from a constant bed and
speech-like noise bursts, so no real recording is needed.
"""

import io
import wave

import numpy as np
import pytest

from jupyterlab_dictation_extension.voice import media
from jupyterlab_dictation_extension.voice.manager import VoiceManager
from jupyterlab_dictation_extension.voice.media import FRAME, RATE, decode, segment, write
from jupyterlab_dictation_extension.voice.onnx import clone, config
from jupyterlab_dictation_extension.voice.onnx.clone import conditioning
from jupyterlab_dictation_extension.voice.onnx.text import estimate_max_gen_len

BED = 10 ** (-30 / 20)  # RMS of a constant -30 dBFS bed


def speech(seconds=180.0, burst=1.8, bed=BED, level=0.2, seed=7):
    """Float mono 48 kHz speech-like noise bursts over a constant bed, and the gap between each pair."""
    rng = np.random.default_rng(seed)
    audio = (bed * rng.standard_normal(round(seconds * RATE))).astype(np.float32)
    pauses = (0.15, 0.30, 0.22, 0.25)
    gaps = []
    at, index = 1.0, 0
    while at + burst < seconds:
        start, stop = round(at * RATE), round((at + burst) * RATE)
        audio[start:stop] += level * rng.standard_normal(stop - start).astype(np.float32)
        at += burst
        pause = pauses[index % len(pauses)]
        gaps.append((at, at + pause))
        at += pause
        index += 1
    return audio, gaps


def to_pcm(audio):
    return (np.clip(audio, -1.0, 1.0) * 32767).astype("<i2").tobytes()


def levels(audio, rate=RATE):
    size = round(rate * 0.02)
    count = len(audio) // size
    blocks = np.asarray(audio[: count * size], np.float32).reshape(count, size)
    return np.sqrt(np.mean(blocks.astype(np.float64) ** 2, axis=1))


def in_gap(second, gaps, margin=0.03):
    """Whether second lies inside a known gap, at least margin from either end."""
    return any(start + margin <= second <= stop - margin for start, stop in gaps)


def encode_mp3(pcm):
    """Encode s16le mono 48 kHz PCM as MP3 with the PyAV the server decodes with."""
    import av

    out = io.BytesIO()
    with av.open(out, "w", format="mp3") as container:
        stream = container.add_stream("libmp3lame", rate=RATE)
        stream.layout = "mono"
        stream.bit_rate = 64000
        samples = np.frombuffer(pcm, np.int16)
        for at in range(0, samples.size, 1152):
            frame = av.AudioFrame.from_ndarray(samples[at : at + 1152].reshape(1, -1), format="s16", layout="mono")
            frame.sample_rate = RATE
            frame.pts = at
            for packet in stream.encode(frame):
                container.mux(packet)
        for packet in stream.encode():
            container.mux(packet)
    return out.getvalue()


def wav_bytes(pcm):
    """A WAV file's bytes around s16le mono 48 kHz PCM."""
    out = io.BytesIO()
    with wave.open(out, "wb") as file:
        file.setnchannels(1)
        file.setsampwidth(2)
        file.setframerate(RATE)
        file.writeframes(pcm)
    return out.getvalue()


@pytest.fixture(scope="module")
def long_mp3():
    """A three-minute MP3 of speech bursts over the bed, encoded in the test."""
    audio, _ = speech()
    return encode_mp3(to_pcm(audio))


@pytest.fixture
def voice_dir(tmp_path, monkeypatch):
    """A temporary voice data directory, never the live one."""
    monkeypatch.setenv("JUPYTERLAB_DICTATION_VOICE_DIR", str(tmp_path))
    return tmp_path


def test_a_loud_clip_has_its_word_gaps_found_def_voice_36_no_parts():
    # The whole clip stays above the old fixed -40 dBFS gate, so no frame could count as silent there.
    audio, gaps = speech(60.0, bed=0.02, level=0.25)
    assert levels(audio).min() > 0.01

    candidates = segment(to_pcm(audio))
    assert candidates
    for candidate in candidates:
        assert 4 <= candidate["end"] - candidate["start"] <= 10
        assert in_gap(candidate["end"], gaps)


def test_a_part_of_a_clip_with_no_parts_is_refused_with_the_real_reason_def_voice_36_no_parts(voice_dir, monkeypatch):
    monkeypatch.setattr("jupyterlab_dictation_extension.voice.runtime.CACHE", voice_dir / "cache")
    manager = VoiceManager(voice_dir)
    short = manager.save_clip(wav_bytes(to_pcm(np.zeros(3 * RATE, np.float32))), "short.wav")
    assert short["candidates"] == []

    with pytest.raises(ValueError, match="the clip has no part cut at silence; use the Full clip instead"):
        manager.save_profile("war", {"source": "clone", "clip": short["clip_id"], "candidate": 1})

    # A clip id the server never stored names that cause, not a part number.
    with pytest.raises(ValueError, match="upload the clip again"):
        manager.save_profile("war", {"source": "clone", "clip": "f" * 32, "candidate": 1})


def test_a_three_minute_mp3_yields_parts_cut_in_gaps_acc_voice_177_long_clips(long_mp3):
    audio, gaps = speech()
    pcm = decode(io.BytesIO(long_mp3))
    assert len(pcm) / 2 / RATE == pytest.approx(180.0, abs=0.1)

    candidates = segment(pcm)
    assert 1 <= len(candidates) <= 10
    for candidate in candidates:
        assert 4 <= candidate["end"] - candidate["start"] <= 10
        assert in_gap(candidate["end"], gaps)

    # The parts are low-energy dips relative to this clip's own speech level.
    own = levels(np.frombuffer(pcm, np.int16).astype(np.float32) / 32768.0)
    for candidate in candidates:
        at = round(candidate["end"] * RATE / FRAME)
        assert own[at] < 0.5 * np.percentile(own, 90)


def test_save_clip_keeps_and_answers_a_three_minute_mp3s_parts_acc_voice_177_long_clips(voice_dir, long_mp3):
    manager = VoiceManager(voice_dir)
    answer = manager.save_clip(long_mp3, "long.mp3")

    assert answer["duration"] == pytest.approx(180.0, abs=0.1)
    assert answer["candidates"]
    folder = voice_dir / "clips" / answer["clip_id"]
    assert (folder / "received.mp3").read_bytes() == long_mp3
    assert (folder / "full.m4a").is_file()
    assert manager.clip(answer["clip_id"])["candidates"] == answer["candidates"]


def test_the_full_reference_is_trimmed_to_the_flow_capacity_in_a_gap_def_voice_38_full_capacity(tmp_path):
    audio, gaps = speech(60.0)
    trimmed = media.trim(audio, RATE, clone.MAX_REFERENCE_SECONDS)
    end = len(trimmed) / RATE
    assert clone.MAX_REFERENCE_SECONDS - 2.1 <= end <= clone.MAX_REFERENCE_SECONDS + FRAME / RATE
    assert in_gap(end, gaps)

    # A constant level has no gap, so the limit alone bounds it.
    assert len(media.trim(np.full(60 * RATE, 10 ** (-6 / 20), np.float32), RATE, clone.MAX_REFERENCE_SECONDS)) == (
        int(clone.MAX_REFERENCE_SECONDS / 0.02) * FRAME
    )

    class Encoder:
        """The clip encoder, answering one latent per 1920 samples of the audio it receives."""

        def __init__(self):
            self.audio = None
            self.frames = 0

        def get_inputs(self):
            return [type("Input", (), {"name": "waveform"})()]

        def run(self, _, feed):
            self.audio = feed["waveform"][0]
            self.frames = self.audio.size // config.SAMPLES_PER_LATENT_24K
            return [np.zeros((1, self.frames, config.FLOW_LDIM), np.float32)]

    path = tmp_path / "full.m4a"
    write(path, to_pcm(audio))
    encoder = Encoder()
    speaker = np.zeros((config.FLOW_DIM, config.FLOW_LDIM), np.float32)
    bos = np.zeros((1, 1, config.FLOW_DIM), np.float32)
    state = conditioning(encoder, path, speaker, bos, clone.MAX_REFERENCE_SECONDS)

    # The engine's own capacity check passes with a full text chunk beside this reference.
    budget = config.FLOW_CAPACITY - config.MAX_TOKENS_PER_CHUNK - estimate_max_gen_len(config.MAX_TOKENS_PER_CHUNK) - 1
    assert state.shape == (1, 1 + encoder.frames, config.FLOW_DIM)
    assert state.shape[1] <= budget
    # Most of the allowed span is kept and the audio ends in the appended pause, not inside a word.
    assert encoder.frames >= round(15 * config.FRAME_RATE)
    assert not encoder.audio[-int(0.08 * config.MIMI_SAMPLE_RATE):].any()


def noise(seconds, lead=0.0, gap=None, seed=11):
    """Float mono at 0.2 RMS after a quiet lead, in 1.8 s bursts separated by gap seconds."""
    rng = np.random.default_rng(seed)
    audio = np.zeros(round(seconds * RATE), np.float32)
    step = round((1.8 + gap) * RATE) if gap else round(1.8 * RATE)
    at = round(lead * RATE)
    while at < audio.size:
        stop = min(at + round(1.8 * RATE), audio.size)
        audio[at:stop] = 0.2 * rng.standard_normal(stop - at)
        at += step
    return audio


def test_a_full_reference_with_a_quiet_lead_and_no_later_gap_keeps_the_flow_capacity_def_voice_38_full_capacity():
    # The only run of 140 ms of gap sits inside the lead, so no gap cut is usable.
    capacity = int(clone.MAX_REFERENCE_SECONDS / 0.02) * FRAME
    assert len(media.trim(noise(60.0, lead=1.0, gap=0.08), RATE, clone.MAX_REFERENCE_SECONDS)) == capacity
    assert len(media.trim(noise(57.0, lead=5.0), RATE, clone.MAX_REFERENCE_SECONDS)) == capacity
    assert len(media.trim(noise(60.0, lead=1.0), RATE, clone.MAX_REFERENCE_SECONDS)) == capacity


def test_a_full_reference_with_a_later_gap_still_trims_inside_it_def_voice_38_full_capacity():
    audio = noise(60.0)
    audio[12 * RATE : 12 * RATE + round(0.2 * RATE)] = 0
    end = len(media.trim(audio, RATE, clone.MAX_REFERENCE_SECONDS)) / RATE
    assert in_gap(end, [(12.0, 12.2)])
