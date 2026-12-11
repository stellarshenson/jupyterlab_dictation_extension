"""The worker's speed and pitch step between synthesis and normalisation (ACC-VOICE-170-PITCH) and the quiet lead-in
before the voice (ACC-VOICE-224-LEAD-IN)."""

import importlib
import math
import sys
import wave

import numpy as np
import pedalboard
import pytest

RATE = 24000  # the worker's rate with the enhancer off
AUDIO = (0.3 * np.sin(2 * np.pi * 220 * np.arange(RATE) / RATE)).astype(np.float32)
LEAD = round(0.4 * RATE)  # the samples of the lead-in before the voice (ACC-VOICE-224-LEAD-IN)
STRETCH = "jupyterlab_dictation_extension.voice.onnx.speed"


class Model:
    """The engine's three voices, each answering AUDIO."""

    def generate(self, text, preset, enhance):
        return AUDIO.copy()

    def clone(self, text, reference, enhance):
        return AUDIO.copy()

    def describe(self, text, description, enhance):
        return AUDIO.copy()


@pytest.fixture
def worker(tmp_path, monkeypatch):
    for name in ("VOICE_CORE_DIR", "VOICE_ENHANCER_DIR", "VOICE_OUTPUT_DIR"):
        monkeypatch.setenv(name, str(tmp_path))
    monkeypatch.delitem(sys.modules, "jupyterlab_dictation_extension.voice.worker", raising=False)
    module = importlib.import_module("jupyterlab_dictation_extension.voice.worker")
    monkeypatch.setattr(module, "engine", Model)
    return module


@pytest.fixture
def stretches(monkeypatch):
    """The arguments of every time_stretch call; each call still runs pedalboard's."""
    calls = []
    module = importlib.import_module(STRETCH)

    def record(audio, rate, **options):
        calls.append({"rate": rate, **options})
        return pedalboard.time_stretch(audio, rate, **options)

    monkeypatch.setattr(module, "time_stretch", record)
    return calls


def request(**fields):
    return {"text": "Hello", "voice": {"type": "preset", "name": "anna"}, "enhance": False, "normalise": False,
            **fields}


def written(answer):
    with wave.open(answer["path"]) as audio:
        return np.frombuffer(audio.readframes(audio.getnframes()), dtype="<i2")


def pcm(audio):
    return (np.clip(audio, -1.0, 1.0) * 32767).astype("<i2")


def test_at_pitch_1_and_speed_1_no_processing_runs_and_the_audio_is_the_model_output_acc_voice_170_pitch(
    worker, stretches
):
    answer = worker.speak(request(speed=1.0, pitch=1.0))

    assert stretches == []
    assert np.array_equal(written(answer)[LEAD:], pcm(AUDIO))


def test_at_pitch_1_and_speed_1_5_the_audio_is_the_speed_only_result_acc_voice_170_pitch(worker, stretches):
    answer = worker.speak(request(speed=1.5, pitch=1.0))

    # One call, as before pitch existed: the stretch factor alone, no pitch shift.
    assert stretches == [{"rate": RATE, "stretch_factor": 1.5}]
    speed_only = pedalboard.time_stretch(AUDIO, RATE, stretch_factor=1.5).reshape(-1)
    assert np.array_equal(written(answer)[LEAD:], pcm(speed_only))


@pytest.mark.parametrize("voice", [
    {"type": "preset", "name": "anna"},
    {"type": "reference", "path": "clip.wav"},
    {"type": "describe", "description": "an old man"},
])
def test_another_pitch_shifts_each_voice_by_its_ratio_together_with_the_speed_acc_voice_170_pitch(
    worker, stretches, voice
):
    answer = worker.speak(request(voice=voice, speed=1.5, pitch=0.8))

    assert stretches == [
        {"rate": RATE, "stretch_factor": 1.5, "pitch_shift_in_semitones": pytest.approx(12 * math.log2(0.8))}
    ]
    assert answer["seconds"] == pytest.approx(0.4 + 1 / 1.5, abs=0.01)


def test_a_speak_starts_with_0_4_s_of_quiet_noise_before_the_unchanged_voice_acc_voice_224_lead_in(worker):
    answer = worker.speak(request())

    audio = written(answer)
    lead = audio[:LEAD] / 32767
    assert np.count_nonzero(lead) > LEAD // 2  # noise, not silence
    assert 20 * np.log10(np.sqrt(np.mean(lead**2))) < -60
    assert np.array_equal(audio[LEAD:], pcm(AUDIO))
    assert answer["seconds"] == pytest.approx(1.4)
