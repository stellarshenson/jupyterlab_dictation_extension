"""The gap segmentation that turns an uploaded clip into 4-10 s reference candidates."""

import wave

import numpy as np

from jupyterlab_dictation_extension.voice.media import FRAME, RATE, cut, segment, write

AMPLITUDE = 0.3
QUIET = 0.001  # RMS of digital silence; the synthetic clips below hold no other quiet level


def tone(seconds):
    """A 440 Hz tone as s16le samples, loud enough to count as voiced."""
    samples = np.arange(round(seconds * RATE))
    return (AMPLITUDE * 32767 * np.sin(2 * np.pi * 440 * samples / RATE)).astype(np.int16)


def quiet(seconds):
    return np.zeros(round(seconds * RATE), np.int16)


def pcm(*parts):
    return np.concatenate(list(parts)).tobytes()


def silent_at(audio, start, end):
    """Assert the three frames on each side of both candidate boundaries are silent."""
    samples = np.frombuffer(audio, np.int16).astype(np.float32) / 32768
    for edge in (round(start * RATE), round(end * RATE)):
        block = samples[edge - 3 * FRAME : edge + 3 * FRAME]
        assert np.sqrt(np.mean(block * block)) < QUIET


def test_a_silence_bounded_span_becomes_one_candidate_acc_voice_105_clone():
    audio = pcm(quiet(0.5), tone(5.0), quiet(0.5))
    candidates = segment(audio)
    assert len(candidates) == 1
    candidate = candidates[0]
    assert candidate["index"] == 1
    assert 4 <= candidate["end"] - candidate["start"] <= 10
    silent_at(audio, candidate["start"], candidate["end"])
    assert cut(audio, candidate)


def test_a_voiced_run_over_ten_seconds_is_never_split_acc_voice_105_clone():
    audio = pcm(quiet(0.5), tone(12.0), quiet(0.5))
    assert segment(audio) == []


def test_every_candidate_starts_and_ends_in_silence_acc_voice_105_clone():
    audio = pcm(quiet(0.4), tone(3.0), quiet(0.3), tone(4.0), quiet(0.4), tone(2.5), quiet(0.5))
    candidates = segment(audio)
    assert candidates
    for candidate in candidates:
        assert 4 <= candidate["end"] - candidate["start"] <= 10
        silent_at(audio, candidate["start"], candidate["end"])


def test_at_most_ten_candidates_numbered_from_one_acc_voice_105_clone():
    audio = pcm(*(tone(5.0) if index % 2 == 0 else quiet(1.0) for index in range(40)))
    candidates = segment(audio)
    assert [candidate["index"] for candidate in candidates] == list(range(1, 11))
    assert all(4 <= candidate["end"] - candidate["start"] <= 10 for candidate in candidates)


def test_a_clip_shorter_than_four_seconds_has_no_candidates_acc_voice_105_clone():
    assert segment(pcm(quiet(0.5), tone(2.0), quiet(0.5))) == []


def test_the_clip_is_a_16_bit_mono_48k_wav_and_a_cut_keeps_the_candidate_acc_voice_105_clone(tmp_path):
    audio = pcm(quiet(0.5), tone(5.0), quiet(0.5))
    path = tmp_path / "clip.wav"
    write(path, audio)
    with wave.open(str(path)) as saved:
        assert (saved.getnchannels(), saved.getsampwidth(), saved.getframerate()) == (1, 2, RATE)
        assert saved.readframes(saved.getnframes()) == audio
    candidate = segment(audio)[0]
    piece = cut(audio, candidate)
    assert piece == audio[round(candidate["start"] * RATE) * 2 : round(candidate["end"] * RATE) * 2]
    assert len(piece) == round((candidate["end"] - candidate["start"]) * RATE) * 2
