"""Decode an uploaded clip and cut reference candidates at silence.

A candidate begins and ends 80 ms inside a run of at least 150 ms of silence, so a cut
never lands inside a word, and lasts 4 to 10 s.
"""

import wave

import numpy as np

RATE = 48000
FRAME = 960  # samples in a 20 ms frame
SILENCE = 0.01  # RMS of -40 dBFS; a frame below it is silent
PAUSE = 8  # frames of silence (160 ms) that bound a cut; the criterion asks for 150 ms
SHORTEST = 200  # frames (4 s) a candidate lasts at least
LONGEST = 500  # frames (10 s) a candidate lasts at most
LIMIT = 10  # candidates per clip


def decode(fileobj):
    """Decode a file object to 48 kHz mono s16le PCM with PyAV."""
    import av

    blocks = []
    with av.open(fileobj) as container:
        if not container.streams.audio:
            raise ValueError("the uploaded file holds no audio")
        resampler = av.AudioResampler(format="s16", layout="mono", rate=RATE)
        for frame in container.decode(container.streams.audio[0]):
            for part in resampler.resample(frame):
                blocks.append(part.to_ndarray().tobytes())
        for part in resampler.resample(None):
            blocks.append(part.to_ndarray().tobytes())
    return b"".join(blocks)


def write(path, pcm):
    """Write s16le mono PCM as a 16-bit PCM WAV at 48 kHz."""
    with wave.open(str(path), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(RATE)
        out.writeframes(pcm)


def segment(pcm):
    """The numbered candidates of s16le mono PCM: the longest silent-bounded spans of 4 to 10 s."""
    audio = np.frombuffer(pcm, np.int16).astype(np.float32) / 32768.0
    count = len(audio) // FRAME
    if count < SHORTEST:
        return []
    frames = audio[: count * FRAME].reshape(count, FRAME)
    silent = np.sqrt(np.mean(frames * frames, axis=1)) < SILENCE

    cuts = []  # frame offsets, each 80 ms into a run of at least 150 ms of silence
    start = None
    for index, quiet in enumerate(silent):
        if quiet and start is None:
            start = index
        elif not quiet and start is not None:
            if index - start >= PAUSE:
                cuts.append(start + PAUSE // 2)
            start = None
    if start is not None and count - start >= PAUSE:
        cuts.append(start + PAUSE // 2)

    candidates = []
    first = 0
    while first + 1 < len(cuts) and len(candidates) < LIMIT:
        last = first + 1
        while last + 1 < len(cuts) and cuts[last + 1] - cuts[first] <= LONGEST:
            last += 1
        length = cuts[last] - cuts[first]
        span = silent[cuts[first] : cuts[last]]
        if not SHORTEST <= length <= LONGEST or span.all():
            first += 1
            continue
        candidates.append(
            {
                "index": len(candidates) + 1,
                "start": round(cuts[first] * FRAME / RATE, 3),
                "end": round(cuts[last] * FRAME / RATE, 3),
            }
        )
        first = last
    return candidates


def cut(pcm, candidate):
    """The s16le PCM of one candidate."""
    return pcm[round(candidate["start"] * RATE) * 2 : round(candidate["end"] * RATE) * 2]
