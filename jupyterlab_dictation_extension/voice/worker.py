"""The voice worker: JSON lines in on stdin, JSON lines out on stdout.

The manager starts it with `sys.executable -m jupyterlab_dictation_extension.voice.worker`.
Paths come from the manager's environment variables: VOICE_CORE_DIR holds the core model files,
VOICE_ENHANCER_DIR the enhancer, VOICE_REFENHANCER_DIR the VoiceFixer reference enhancer,
VOICE_OUTPUT_DIR where a retained speech WAV is written. The worker imports the vendored ONNX
runtime, with no torch and no venv. Logs go to stderr.
"""

import base64
import io
import json
import os
import sys
import traceback
import uuid
import wave
from pathlib import Path

import numpy as np

from . import media
from .onnx import Engine, speed
from .onnx.refenhance import SAMPLE_RATE as REFENHANCE_RATE
from .onnx.refenhance import Enhancer

CORE_DIR = Path(os.environ["VOICE_CORE_DIR"])
ENHANCER_DIR = Path(os.environ["VOICE_ENHANCER_DIR"])
OUTPUTS = Path(os.environ["VOICE_OUTPUT_DIR"])
REPLIES = sys.stdout
# Provisional for DEF-VOICE-50-FIRST-WORD: a playback that loses its start loses quiet noise, not the first word.
LEAD_IN_SECONDS = 0.4
LEAD_IN_DBFS = -70

_engine = None


def engine():
    """The one engine, loaded over the core files on the first request."""
    global _engine
    if _engine is None:
        _engine = Engine(CORE_DIR, enhancer_path=ENHANCER_DIR / "enhancer.onnx")
    return _engine


def wav_bytes(audio, rate):
    """The mono float32 audio as a 16-bit PCM WAV in memory."""
    pcm = (np.clip(audio, -1.0, 1.0) * 32767).astype("<i2").tobytes()
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(rate)
        out.writeframes(pcm)
    return buffer.getvalue()


def normalise(audio, rate):
    """Bring the speech level to -20 dBFS by its 90th-percentile 20 ms frame RMS, then cap the peak at 0.95."""
    audio = np.asarray(audio, dtype=np.float32)
    frame = rate // 50
    frames = audio[: len(audio) // frame * frame].reshape(-1, frame)
    level = float(np.percentile(np.sqrt(np.mean(frames.astype(np.float64) ** 2, axis=1)), 90))
    if level > 0:
        audio = (audio * (0.1 / level)).astype(np.float32)
    return np.clip(audio, -0.95, 0.95)


def enhanced(path):
    """The reference clip cleaned by VoiceFixer, cached beside it as m4a and made again only when the clip is newer."""
    source = Path(path)
    cached = source.with_name(f"{source.stem}.enhanced.m4a")
    if not cached.is_file() or cached.stat().st_mtime < source.stat().st_mtime:
        # The sessions load for this clip only and are released when the enhancement returns.
        audio = Enhancer(Path(os.environ["VOICE_REFENHANCER_DIR"])).enhance_file(source)
        part = cached.with_name(cached.name + ".part")
        media.write(part, (np.clip(audio, -1.0, 1.0) * 32767).astype("<i2").tobytes(), REFENHANCE_RATE)
        part.replace(cached)
    return str(cached)


def speak(request):
    """Generate the request's text in its voice, time-stretch, pitch-shift and normalise it, put the quiet lead-in
    before it and answer the WAV bytes, base64-encoded for a streaming request, or save the WAV for retention."""
    enhance = bool(request.get("enhance", True))
    voice = request["voice"]
    tts = engine()
    if voice["type"] == "preset":
        audio = tts.generate(request["text"], preset=voice["name"], enhance=enhance)
    elif voice["type"] == "reference":
        reference = enhanced(voice["path"]) if voice.get("ref_enhance") else voice["path"]
        audio = tts.clone(request["text"], reference, enhance=enhance)
    elif voice["type"] == "describe":
        audio = tts.describe(request["text"], voice["description"], enhance=enhance)
    else:
        raise ValueError(f"unknown voice type {voice['type']!r}")
    if not np.isfinite(audio).all():
        raise ValueError("the voice model returned non-finite audio for this reference")
    rate = 48000 if enhance else 24000
    factor = float(request.get("speed", 1.0))
    pitch = float(request.get("pitch", 1.0))
    if factor != 1.0 or pitch != 1.0:
        # pedalboard's stretch factor is the speed: 1.5 makes the audio two thirds as long; the pitch keeps the length.
        audio = speed(audio, factor, rate, pitch)
    if request.get("normalise", True):
        audio = normalise(audio, rate)
    lead = np.random.default_rng(0).standard_normal(round(LEAD_IN_SECONDS * rate)) * 10 ** (LEAD_IN_DBFS / 20)
    audio = np.concatenate([lead.astype(np.float32), audio])
    data = wav_bytes(audio, rate)
    seconds = round(len(audio) / rate, 3)
    if request.get("memory"):  # the default: the manager streams the bytes, so no file is written
        return {"wav": base64.b64encode(data).decode("ascii"), "seconds": seconds}
    OUTPUTS.mkdir(parents=True, exist_ok=True)
    path = OUTPUTS / f"voice-{uuid.uuid4().hex}.wav"
    path.write_bytes(data)
    return {"path": str(path), "seconds": seconds}


def prepare(request):
    """One step of a voice's preparation, so its next speak prepares nothing: load the models the voice uses, or
    clean its reference clip into the cache enhanced() reads."""
    voice = request["voice"]
    if request["step"] == "clean":
        enhanced(voice["path"])
    else:
        engine().load(
            clone=voice["type"] == "reference",
            enhance=bool(request.get("enhance", True)),
            description=voice.get("description"),
        )
    return {}


ACTIONS = {"speak": speak, "prepare": prepare}


def main():
    # A print on stdout would corrupt the protocol, so the replies keep the real stdout.
    sys.stdout = sys.stderr
    for line in sys.stdin:
        request = {}
        try:
            request = json.loads(line)
            action = ACTIONS.get(request.get("action"))
            if action is None:
                raise ValueError(f"unknown action {request.get('action')!r}")
            answer = {"id": request.get("id"), "ok": True, **action(request)}
        except Exception as error:
            traceback.print_exc(file=sys.stderr)
            answer = {"id": request.get("id"), "ok": False, "error": str(error)}
        print(json.dumps(answer), file=REPLIES, flush=True)


if __name__ == "__main__":
    main()
