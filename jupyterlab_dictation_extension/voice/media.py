"""Decode an uploaded clip and cut reference candidates at gaps between words.

A gap is a frame quieter than the clip's own quiet floor plus a fraction of its floor-to-peak
range, so a loud recording or speech over music still gives gaps. A candidate begins and ends in
the middle of a run of at least 140 ms of such frames, so a cut never lands inside a word, and
lasts 4 to 10 s.
"""

import numpy as np

RATE = 48000
BITRATE = 96000  # the AAC bit rate of a clip folder's m4a files (ACC-VOICE-223-CLIP-M4A)
FRAME = 960  # samples in a 20 ms frame
FRAME_SECONDS = 0.02
FLOOR = 10  # percent of frames that stands for the clip's own quiet floor
PEAK = 90  # percent of frames that stands for its speech level
GAP = 0.15  # a frame is a gap below its floor plus this fraction of its floor-to-peak range
PAUSE = 7  # frames of gap (140 ms) that bound a cut; a 150 ms gap spans at least 7 frames
SHORTEST = 200  # frames (4 s) a candidate lasts at least
LONGEST = 500  # frames (10 s) a candidate lasts at most
LIMIT = 10  # candidates per clip


def decode(fileobj):
    """Decode a file object or path to 48 kHz mono s16le PCM with PyAV."""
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


def write(path, pcm, rate=RATE):
    """Write s16le mono PCM as mono AAC at BITRATE in an m4a, whatever the path's suffix."""
    import av

    with av.open(str(path), "w", format="mp4") as container:
        stream = container.add_stream("aac", rate=rate, layout="mono")
        stream.bit_rate = BITRATE
        frame = av.AudioFrame.from_ndarray(np.frombuffer(pcm, np.int16)[None], format="s16", layout="mono")
        frame.sample_rate = rate
        frame.pts = 0  # timed packets give the m4a an edit list, so a decode drops the encoder's priming samples
        for packet in (*stream.encode(frame), *stream.encode(None)):
            container.mux(packet)


def read(path):
    """Mono float32 samples and RATE of an audio file such as a clip folder's m4a, decoded by PyAV."""
    return np.frombuffer(decode(str(path)), np.int16).astype(np.float32) / 32768.0, RATE


def frames(audio, rate):
    """The RMS of each 20 ms frame of mono float audio."""
    size = max(1, round(rate * FRAME_SECONDS))
    count = len(audio) // size
    if not count:
        return np.zeros(0, np.float32)
    blocks = np.asarray(audio[: count * size], np.float32).reshape(count, size)
    return np.sqrt(np.mean(blocks.astype(np.float64) ** 2, axis=1))


def gaps(levels):
    """True for each frame that sits in a gap between words, relative to the clip's own levels."""
    if levels.size == 0:
        return np.zeros(0, bool)
    floor, peak = np.percentile(levels, [FLOOR, PEAK])
    if peak <= floor:
        return np.zeros(levels.size, bool)  # a constant level has no gap
    return levels < floor + GAP * (peak - floor)


def pauses(quiet):
    """The frame at the middle of every run of PAUSE quiet frames."""
    cuts = []
    start = None
    for index, silent in enumerate(quiet):
        if silent and start is None:
            start = index
        elif not silent and start is not None:
            if index - start >= PAUSE:
                cuts.append(start + PAUSE // 2)
            start = None
    if start is not None and quiet.size - start >= PAUSE:
        cuts.append(start + PAUSE // 2)
    return cuts


def segment(pcm):
    """The numbered candidates of s16le mono PCM: the longest gap-bounded spans of 4 to 10 s."""
    audio = np.frombuffer(pcm, np.int16).astype(np.float32) / 32768.0
    count = len(audio) // FRAME
    if count < SHORTEST:
        return []
    quiet = gaps(frames(audio, RATE))
    cuts = pauses(quiet)

    candidates = []
    first = 0
    while first + 1 < len(cuts) and len(candidates) < LIMIT:
        last = first + 1
        while last + 1 < len(cuts) and cuts[last + 1] - cuts[first] <= LONGEST:
            last += 1
        length = cuts[last] - cuts[first]
        span = quiet[cuts[first] : cuts[last]]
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


def trim(audio, rate, seconds):
    """The audio up to about seconds, cut in a gap between words when one ends within the span."""
    audio = np.asarray(audio, np.float32)
    size = max(1, round(rate * FRAME_SECONDS))
    count = len(audio) // size
    limit = min(count, int(seconds / FRAME_SECONDS))
    if limit >= count:
        return audio
    quiet = gaps(frames(audio, rate))
    inside = [cut for cut in pauses(quiet) if cut <= limit and not quiet[:cut].all()]
    return audio[: (inside[-1] if inside else limit) * size]


def cut(pcm, candidate):
    """The s16le PCM of one candidate."""
    return pcm[round(candidate["start"] * RATE) * 2 : round(candidate["end"] * RATE) * 2]
