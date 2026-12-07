"""The pitch change of the voice runtime: a frequency ratio, the length kept (ACC-VOICE-170-PITCH)."""

import numpy as np
import pytest

from jupyterlab_dictation_extension.voice.onnx import config, speed

RATE = config.SAMPLE_RATE


def tone(seconds, hz=220.0):
    time = np.arange(int(RATE * seconds)) / RATE
    return (0.5 * np.sin(2 * np.pi * hz * time)).astype(np.float32)


def peak(audio):
    """The frequency of the strongest spectrum bin, in Hz."""
    spectrum = np.abs(np.fft.rfft(audio * np.hanning(len(audio))))
    return np.fft.rfftfreq(len(audio), 1 / RATE)[np.argmax(spectrum)]


def test_a_220_hz_tone_at_pitch_0_8_peaks_at_176_hz_and_keeps_its_length_acc_voice_170_pitch():
    audio = tone(1.0)

    shifted = speed(audio, 1.0, RATE, pitch=0.8)

    assert shifted.ndim == 1 and len(shifted) == len(audio)
    assert peak(shifted) == pytest.approx(176, abs=2)


def test_pitch_with_speed_1_5_gives_both_acc_voice_170_pitch():
    audio = tone(1.5)

    shifted = speed(audio, 1.5, RATE, pitch=0.8)

    assert len(shifted) == pytest.approx(len(audio) / 1.5, rel=0.01)
    assert peak(shifted) == pytest.approx(176, abs=2)


def test_a_pitch_that_is_not_positive_is_refused_acc_voice_170_pitch():
    with pytest.raises(ValueError):
        speed(tone(0.1), 1.0, RATE, pitch=0)
