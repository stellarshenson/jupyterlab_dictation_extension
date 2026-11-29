"""Speech to text on the CPU: an ONNX speech model on onnxruntime fed with 16 kHz s16le mono PCM."""

import asyncio
import os
import re
import shutil
import urllib.request
import wave
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import brotli
import numpy as np
import onnxruntime as ort

from .spoken_punctuation import OPENING, PUNCTUATION, PREFIXES

# jupyterlab_audio_extension makes its microphone source the default PulseAudio source. A
# 100 ms latency stops parec holding 2 s of audio, the record default, which a stop would lose.
# setpriv --pdeathsig ends parec when the server process ends without closing the socket
# (SIGTERM, SIGKILL, a crash); orphaned, parec spins on its broken pipe.
PAREC = [
    "setpriv",
    "--pdeathsig",
    "TERM",
    "parec",
    "--format=s16le",
    "--rate=16000",
    "--channels=1",
    "--device=@DEFAULT_SOURCE@",
    "--latency-msec=100",
]

CHUNK = 3200  # 100 ms of 16 kHz s16le mono
GATE = 0.01  # RMS level (-40 dBFS) from which a chunk counts as speech
STEP = 2  # chunks (200 ms) of new audio between two decodes of the running audio
# Chunks of speech (1.2 s) after a word's start from which the decode of the running audio no longer changes the
# word, the marks before it or its capital; a pause does not count, since only the words after it decide them
SETTLE = 12
LATEST = 22  # chunks (2.2 s) after a word's start by which it is final anyway
# Chunks (1.8 s) with no new token after which the streaming model's trailing word counts as whole, so a held
# word that begins no spoken phrase is final: the model emits a token about 1 s after its start, so LATEST's
# 2.2 s would put the word past 3 s from the token's start. What waits even then, until a later token decides
# it or the stream ends: a word that begins a spoken phrase, also directly after an opening mark; the marks
# after the last final word, which go out with the next word (a spoken dash counts as a word); and a token
# that alone is a filler, which may begin a word.
# shortcut: a continuation token more than 18 chunks (1.8 s) after its predecessor starts a new word, unless
# the word so far still waits; upgrade if measured dictation shows such a gap inside a word.
HOLD = 18
# Chunks (0.6 s) after a word's start from which the draft shows it; before, the audio ends inside the word and the
# model hears a part of it ("apost") or another word
HEARD = 6
QUIET = 25  # chunks (2.5 s) a pause keeps; longer than LATEST, so every word before a pause is final in it
# Chunks (0.2 s) of audio the model hears before the first word of a dictation: with 0.8 s and more of quiet audio
# before the speech Bark writes the first words in lower case. Bark puts a word's start about 0.4 s before its sound
LEAD = 2
CONTEXT = 96000  # samples (6 s) of final speech the model hears before the speech not yet final
# Samples (12 s) one decode hears at most: CONTEXT, SETTLE, QUIET and LATEST add to 11.9 s, so the cut that keeps a
# decode short never moves its start while a word after a pause waits for its mark; only noise without words is cut
LONGEST = 192000
# onnxruntime's default, a thread per core, used 21-81 CPU s per 6 s clip here for no lower latency
THREADS = 4
SYMBOLS = 10  # tokens the decoder may emit on one encoder frame before it must move on
FRAME = 1280  # samples per encoder frame (80 ms)
PAD = 4000  # samples (250 ms) of silence put on each side of the audio the encoder hears
MARKS = ".,?!:;()[]\""  # the punctuation marks, each a token of its own or the mark of a spoken word
DASHES = ("–",)  # the mark that keeps one space on each side
ENDS = ".?!"  # the marks that end a sentence
NEAR = 4 * FRAME  # samples by which a word may move between two decodes

# The server user's cache: each model's unpacked files and its self-test pass, per revision
CACHE = Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache") / "jupyterlab_dictation_extension"
# The self-test clip and its transcript; tests/data/README.md holds its attribution
SAMPLE = Path(__file__).parent / "tests" / "data" / "librispeech-1272-128104-0000.wav"
REFERENCE = "Mister Quilter is the apostle of the middle classes and we are glad to welcome his gospel"
FILLERS = re.compile(r"\s*(?:um|uh|em|er|erm|hmm)", re.IGNORECASE)

# Nemotron's front end: NeMo's log-mel, 16 kHz, 25 ms frame, 10 ms hop, 512-point FFT, 128 Slaney bands.
# The model takes the log-mel features, not the audio, so the extension computes them on the way in.
MEL_HOP = 160  # samples between two mel frames (10 ms)
MEL_WIN = 400  # samples in one mel frame (25 ms)
MEL_FFT = 512
MEL_BANDS = 128
PREEMPHASIS = 0.97
LOG_FLOOR = 2.0**-24
# Seconds of zeros fed at the end of a stream, so the model closes the last word it heard
NEMOTRON_TAIL = 2.0


def mel_to_hz(mels):
    """The Slaney mel scale, as librosa's hz_to_mel/mel_to_hz pair maps it."""
    mels = np.asarray(mels, dtype=np.float64)
    step = 200.0 / 3.0
    below = mels * step
    above = 1000.0 * np.exp(np.log(6.4) / 27.0 * (mels - 1000.0 / step))
    return np.where(mels >= 1000.0 / step, above, below)


def hz_to_mel(hz):
    hz = np.asarray(hz, dtype=np.float64)
    step = 200.0 / 3.0
    return np.where(hz >= 1000.0, 1000.0 / step + np.log(np.maximum(hz, 1000.0) / 1000.0) / (np.log(6.4) / 27.0), hz / step)


def mel_matrix():
    """The 128x257 Slaney mel filters: librosa.filters.mel(sr=16000, n_fft=512, n_mels=128, fmin=0, fmax=8000)."""
    edges = mel_to_hz(np.linspace(float(hz_to_mel(0.0)), float(hz_to_mel(8000.0)), MEL_BANDS + 2))
    freqs = np.linspace(0.0, 8000.0, 1 + MEL_FFT // 2)
    widths = np.diff(edges)
    ramps = edges[:, None] - freqs[None, :]
    weights = np.maximum(0.0, np.minimum(-ramps[:-2] / widths[:-1, None], ramps[2:] / widths[1:, None]))
    weights *= (2.0 / (edges[2 : MEL_BANDS + 2] - edges[:MEL_BANDS]))[:, None]
    return weights.astype(np.float32)


MEL_WINDOW = np.zeros(MEL_FFT, np.float32)
MEL_WINDOW[(MEL_FFT - MEL_WIN) // 2 : (MEL_FFT - MEL_WIN) // 2 + MEL_WIN] = np.hanning(MEL_WIN).astype(np.float32)
MEL = mel_matrix()


# PUNCTUATION is the vendored spoken punctuation table of spoken_punctuation.py, longest phrase first;
# PREFIXES holds the words that begin a multi-word phrase, each waiting for the word after it.


def spoken(text):
    """The word a piece says, lower case; None for a mark or a piece that is not one word."""
    word = text.strip()
    return word.lower() if re.fullmatch(r"[A-Za-z']+", word) else None


def word_piece(text):
    """Whether a piece is a word: it holds more than the marks and the spaces around them."""
    return bool(text.strip(MARKS).strip())


def pieces(tokens):
    """The words and marks of decoded tokens, each [text, sample it starts at]; a word's text starts with a space.

    Filler words go, each with a comma directly after it. A whole-word, case-insensitive spoken mark
    (PUNCTUATION) becomes the mark it names: an opening mark joins the word after it, a closing mark the
    word before it, a dash keeps one space on each side and a newline ends the line, so the word after
    it starts at column 0. A mark the model wrote next to the same mark of a spoken word collapses
    with it.
    """
    found = []
    for token, at in tokens:
        text = token.replace("▁", " ")
        if found and not text.startswith(" ") and text.strip(MARKS) and found[-1][0].strip(MARKS):
            found[-1][0] += text  # the rest of a word
        else:
            found.append([text, at])
    speech = [
        piece
        for i, piece in enumerate(found)
        if not FILLERS.fullmatch(piece[0]) and not (piece[0] == "," and i and FILLERS.fullmatch(found[i - 1][0]))
    ]
    # Each piece with the phrase it is, longest phrase first; None for a word or a mark the model wrote
    marked = []
    i = 0
    while i < len(speech):
        word = spoken(speech[i][0])
        phrase = next(
            (
                phrase
                for phrase in PUNCTUATION
                if phrase[0] == word
                and i + len(phrase) <= len(speech)
                and all(spoken(speech[i + n][0]) == part for n, part in enumerate(phrase))
            ),
            None,
        )
        if phrase is None:
            marked.append([speech[i][0], speech[i][1], None])
            i += 1
        else:
            marked.append([PUNCTUATION[phrase], speech[i][1], phrase])
            i += len(phrase)
    # The same mark from the model next to a spoken word's mark collapses with it; the spoken one stays
    collapsed = []
    for piece in marked:
        if collapsed and collapsed[-1][0] == piece[0] and (collapsed[-1][2] is None) != (piece[2] is None):
            if piece[2] is not None:
                collapsed[-1] = piece
            continue
        collapsed.append(piece)
    # The marks join the words: an opening mark the word after it, a newline the word before it
    result = []
    n = 0
    while n < len(collapsed):
        text, at, phrase = collapsed[n]
        following = collapsed[n + 1] if n + 1 < len(collapsed) else None
        if phrase is None:
            result.append([text, at])
        elif phrase[0] in OPENING:
            lead = "" if not result or result[-1][0].endswith("\n") else " "
            if following is not None and following[2] is None and following[0].strip(MARKS):
                result.append([f"{lead}{text}{following[0].lstrip(' ')}", at])
                n += 2
                continue
            # No word yet to open: the mark waits for it, with the space it gives the word
            result.append([" " + text, at])
        elif text == "\n":
            result.append([text, at])
            if following is not None:
                following[0] = following[0].lstrip(" ")
        elif text in DASHES:
            result.append([f" {text}", at])
        else:
            result.append([text, at])
        n += 1
    return result


def words(text):
    """The words of text in lower case without punctuation; Mr. counts as Mister."""
    return ["mister" if word == "mr" else word for word in re.findall(r"[a-z']+", text.lower())]


def folder(entry):
    """Where a model of the list (models.py) keeps its files and its self-test pass."""
    return CACHE / entry["id"] / entry["revision"]


def initialised(entry):
    """Whether the model has passed its self-test at its revision, in this or an earlier server."""
    return (folder(entry) / "passed").exists()


def downloaded(entry):
    """Whether every file of the model is on disk at its revision."""
    return all((folder(entry) / Path(name).name.removesuffix(".br")).exists() for name in entry["files"])


def reset(entry):
    """Delete the model's files at its revision, partial ones too, and its self-test pass."""
    shutil.rmtree(folder(entry), ignore_errors=True)


class Model:
    """One model of the list, shared by every socket; it loads on the first start or init."""

    streaming = False  # decodes the running audio whole again; NemotronModel streams

    def __init__(self, entry):
        self.entry = entry
        self.sessions = None  # the onnxruntime sessions and the tokens, once loaded
        self._lock = asyncio.Lock()
        # One worker: downloads, loads and transcriptions run one at a time, in the order they came.
        self._worker = ThreadPoolExecutor(1)

    async def _run(self, function, *args):
        return await asyncio.get_running_loop().run_in_executor(self._worker, function, *args)

    async def load(self):
        """Load the model once; it is on disk, since it has passed initialisation."""
        async with self._lock:
            if self.sessions is None:
                self.sessions = await self._run(self._load)

    async def initialise(self, send, cancelled):
        """Download, load and self-test the model; record a pass on disk.

        send(frame) gets {"type": "step", "step": ..., "state": "running" | "done" | "failed"}
        for each step and {"type": "progress", "done": ..., "total": ...} as the bytes arrive.
        Setting the threading.Event cancelled stops the download before its next read; the
        download step fails with reason "cancelled" and every file of the revision is deleted.
        """
        loop = asyncio.get_running_loop()
        total = self.entry["size"]

        def progress(done):
            if cancelled.is_set():
                raise InterruptedError("cancelled")
            loop.call_soon_threadsafe(send, {"type": "progress", "done": done, "total": total})

        def report(state, **extra):
            send({"type": "step", "step": step, "state": state, **extra})

        async with self._lock:
            try:
                step = "download"
                report("running")
                await self._run(self._download, progress)
                report("done")
                step = "load"
                report("running")
                if self.sessions is None:
                    self.sessions = await self._run(self._load)
                report("done")
                step = "selftest"
                report("running")
                with wave.open(str(SAMPLE)) as clip:
                    tokens = await self.transcribe(clip.readframes(clip.getnframes()), "en")
                text = "".join(piece for piece, _ in pieces(tokens)).strip()
                if words(text) != words(REFERENCE):
                    raise ValueError(f'the model heard "{text}", not "{REFERENCE}"')
                (folder(self.entry) / "passed").write_text(text)
                report("done", text=text)
            except Exception as error:
                if cancelled.is_set():  # the downloaded and partial files go, so the next init starts afresh
                    reset(self.entry)
                report("failed", reason=str(error))

    def _download(self, progress):
        """Fetch each file at the pinned revision, unpacking a .br file as it arrives.

        A file already on disk is not fetched again; one fetched part-way is fetched anew.
        """
        done = 0
        for name, size in self.entry["files"].items():
            target = folder(self.entry) / Path(name).name.removesuffix(".br")
            if target.exists():
                done += size
                progress(done)
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            part = target.with_name(target.name + ".part")
            unpack = brotli.Decompressor().process if name.endswith(".br") else bytes
            url = f"https://huggingface.co/{self.entry['repo']}/resolve/{self.entry['revision']}/{name}"
            start = done
            # A stalled connection fails the step after 60 s instead of holding the init forever.
            with urllib.request.urlopen(url, timeout=60) as response, open(part, "wb") as out:
                while chunk := response.read(1 << 20):
                    out.write(unpack(chunk))
                    done += len(chunk)
                    progress(done)
            # http.client returns b"" instead of raising IncompleteRead when the server closes before Content-Length.
            if done - start != size:
                raise OSError(f"{name}: {done - start} of {size} bytes arrived")
            part.rename(target)

    def _load(self):
        path = folder(self.entry)
        options = ort.SessionOptions()
        options.intra_op_num_threads = THREADS
        sessions = [
            ort.InferenceSession(str(path / name), options, providers=["CPUExecutionProvider"])
            for name in ("preprocessor.onnx", "encoder.int8.onnx", "decoder.onnx", "joiner.onnx")
        ]
        # Each line is a token and its id; the blank is the last.
        tokens = [line.rsplit(" ", 1)[0] for line in (path / "tokens.txt").read_text("utf-8").splitlines()]
        return (*sessions, tokens)

    async def transcribe(self, pcm, language):
        """Decode s16le PCM whole; return its tokens, each with the sample it starts at.

        Every listed model transcribes English only, so language "en" selects nothing in them.
        """
        audio = np.frombuffer(pcm, np.int16).astype(np.float32) / 32768
        return await self._run(self._decode, audio)

    def _decode(self, audio):
        """Greedy TDT decoding, after Akoway tools/bark-onnx/compare_onnx.py (MIT)."""
        preprocessor, encoder, decoder, joiner, tokens = self.sessions
        blank = len(tokens) - 1
        # Bark hears nothing in some audio cut in running speech; 250 ms of silence each side cures it
        padded = np.pad(audio, PAD)
        lengths = np.array([padded.size], np.int64)
        features, frames = preprocessor.run(None, {"waveforms": padded[None, :], "lengths": lengths})
        encoded, length = encoder.run(None, {"features": features, "feature_lengths": frames})

        def predict(token, h, c):
            return decoder.run(None, {"targets": np.array([[token]], np.int64), "states_h": h, "states_c": c})

        layers, _, width = decoder.get_inputs()[1].shape
        zero = np.zeros((layers, 1, width), np.float32)

        def write(t):
            """The token the model writes on frame t and the frames it says to skip then."""
            inputs = {"encoder_outputs": encoded[:, :, t : t + 1], "decoder_outputs": output}
            logits = joiner.run(None, inputs)[0].reshape(-1)
            # The logits hold the tokens, blank last, then the frames to skip.
            return int(np.argmax(logits[: blank + 1])), int(np.argmax(logits[blank + 1 :]))

        output, h, c = predict(blank, zero, zero)
        found, t, emitted = [], 0, 0
        while t < length[0]:
            token, skip = write(t)
            if token != blank:
                if not tokens[token].startswith("<"):
                    found.append((tokens[token], t * FRAME - PAD))
                output, h, c = predict(token, h, c)
                emitted += 1
            if skip == 0 and (token == blank or emitted >= SYMBOLS):
                skip = 1
            if token == blank:
                # A skip over a blank ends at a frame on which the model ends a sentence: in a pause with noise Bark
                # writes the full stop on one or two frames before the next word, which a skip of 4 frames passed
                ahead = range(1, min(skip, length[0] - t))
                skip = next((n for n in ahead if tokens[write(t + n)[0]] in ENDS), skip)
            if skip > 0:
                emitted = 0
            t += skip
        return found


class MelStream:
    """NeMo's log-mel front end fed as the audio arrives: frame t reads samples t*160-200 .. t*160+200.

    A frame is determined once 200 samples after its centre arrived; `finished` pads the end with
    zeros for the last frames. The samples before the next frame's left edge go after every feed,
    so the buffer stays under one frame's window instead of growing with the dictation.
    """

    def __init__(self):
        self.signal = np.zeros(0, np.float32)  # pre-emphasised samples, from sample self.base on
        self.base = 0  # the sample index of signal[0]
        self.previous = np.float32(0.0)  # the sample before signal[0], for the pre-emphasis
        self.produced = 0  # the frames produced so far

    def feed(self, samples, finished=False):
        """Append samples; return the mel frames they determine, with the end padding when finished."""
        if len(samples):
            samples = samples.astype(np.float32, copy=False)
            pre = np.empty_like(samples)
            pre[0] = samples[0] - PREEMPHASIS * self.previous
            pre[1:] = samples[1:] - PREEMPHASIS * samples[:-1]
            self.previous = samples[-1]
            self.signal = np.concatenate((self.signal, pre))
        total = self.base + len(self.signal)
        last = 1 + total // MEL_HOP if finished else (0 if total < MEL_WIN // 2 else 1 + (total - MEL_WIN // 2) // MEL_HOP)
        frames = np.array([self.frame(t) for t in range(self.produced, last)], np.float32)
        self.produced = last
        # The next frame reads from sample produced*160-200 on, and keeps the pre-emphasis in previous.
        drop = min(len(self.signal), max(0, self.produced * MEL_HOP - MEL_WIN // 2 - self.base))
        self.signal = self.signal[drop:]
        self.base += drop
        return frames if len(frames) else np.zeros((0, MEL_BANDS), np.float32)

    def frame(self, t):
        start = t * MEL_HOP - MEL_WIN // 2 - self.base
        window = np.zeros(MEL_FFT, np.float32)
        lo, hi = max(0, start), min(len(self.signal), start + MEL_WIN)
        if hi > lo:
            offset = (MEL_FFT - MEL_WIN) // 2
            window[lo - start + offset : hi - start + offset] = self.signal[lo:hi]
        power = np.abs(np.fft.rfft(window * MEL_WINDOW)) ** 2
        return np.log(MEL @ power + LOG_FLOOR).astype(np.float32)


class NemotronStream:
    """One cache-aware Nemotron stream: its encoder caches and decoder state carry every pause.

    The state is never reset: a pause is fed as any other audio, and the model writes no stop for
    it. feed() returns the (text, sample) tokens the audio determined and keeps no tokens; finish()
    feeds the zeros that close the last word and returns their tokens.
    """

    def __init__(self, sessions):
        self.encoder, self.decoder, self.joiner, self.vocabulary = sessions
        meta = self.encoder.get_modelmeta().custom_metadata_map
        self.window = int(meta["window_size"])  # mel frames per encoder call
        self.shift = int(meta["chunk_shift"])  # mel frames the next call advances
        self.blank = int(meta["vocab_size"])
        layers = int(meta["cache_last_channel_dim1"])
        keep = int(meta["cache_last_channel_dim2"])
        width = int(meta["cache_last_channel_dim3"])
        conv = int(meta["cache_last_time_dim3"])
        hidden = int(meta["pred_hidden"])
        self.caches = [
            np.zeros((1, layers, keep, width), np.float32),
            np.zeros((1, layers, width, conv), np.float32),
            np.zeros((1,), np.int64),
        ]
        self.states = [np.zeros((2, 1, hidden), np.float32), np.zeros((2, 1, hidden), np.float32)]
        self.output = None  # the decoder output; None until the blank runs once
        self.mel = MelStream()
        self.frames = np.zeros((0, MEL_BANDS), np.float32)  # mel frames not yet in a full window
        self.frame = 0  # the global encoder frame of the next decode
        self.tokens = []  # (text, sample) emitted and not yet returned

    def feed(self, pcm):
        """Feed s16le PCM; return the tokens it made determined."""
        return self._feed(pcm, False)

    def finish(self):
        """Feed the end-of-stream zeros; return their tokens."""
        return self._feed(np.zeros(int(NEMOTRON_TAIL * 16000), np.int16).tobytes(), True)

    def _feed(self, pcm, finished):
        samples = np.frombuffer(pcm, np.int16).astype(np.float32) / 32768
        self.frames = np.concatenate((self.frames, self.mel.feed(samples, finished)))
        next = 0
        while next + self.window <= len(self.frames):
            block = np.ascontiguousarray(self.frames[next : next + self.window])
            out = self.encoder.run(None, {
                "audio_signal": np.ascontiguousarray(block.T[None, :, :]),
                "length": np.array([self.window], np.int64),
                "cache_last_channel": self.caches[0],
                "cache_last_time": self.caches[1],
                "cache_last_channel_len": self.caches[2],
            })
            self.caches = [out[2], out[3], out[4]]
            self._decode(out[0])
            next += self.shift
        # Only the frames the next window needs stay
        self.frames = self.frames[next:]
        found, self.tokens = self.tokens, []
        return found

    def _decode(self, encoded):
        """Greedy RNNT over one encoder output (1, 1024, 7): at most SYMBOLS tokens a frame, blank 1024."""
        frames = encoded.shape[2]
        if self.output is None:
            out = self.decoder.run(None, {
                "targets": np.array([[self.blank]], np.int32),
                "target_length": np.array([1], np.int32),
                "states.1": self.states[0],
                "onnx::Slice_3": self.states[1],
            })
            self.output, self.states = out[0], [out[2], out[3]]
        for t in range(frames):
            column = np.ascontiguousarray(encoded[:, :, t : t + 1])
            for _ in range(SYMBOLS):
                logits = self.joiner.run(None, {"encoder_outputs": column, "decoder_outputs": self.output})[0].reshape(-1)
                token = int(np.argmax(logits))
                if token == self.blank:
                    break
                text = self.vocabulary[token]
                if not text.startswith("<"):  # <unk> and the other special tokens are no words
                    self.tokens.append((text, (self.frame + t) * FRAME))
                out = self.decoder.run(None, {
                    "targets": np.array([[token]], np.int32),
                    "target_length": np.array([1], np.int32),
                    "states.1": self.states[0],
                    "onnx::Slice_3": self.states[1],
                })
                self.output, self.states = out[0], [out[2], out[3]]
        self.frame += frames


class NemotronModel(Model):
    """The cache-aware streaming model: one stream state per dictation, on the CPU, without PyTorch."""

    streaming = True

    def _load(self):
        path = folder(self.entry)
        options = ort.SessionOptions()
        options.intra_op_num_threads = THREADS
        options.log_severity_level = 3
        sessions = [
            ort.InferenceSession(str(path / name), options, providers=["CPUExecutionProvider"])
            for name in ("encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx")
        ]
        tokens = [line.rsplit(" ", 1)[0] for line in (path / "tokens.txt").read_text("utf-8").splitlines()]
        return (*sessions, tokens)

    def start(self):
        """A new stream: its caches and decoder state are the whole state of one dictation."""
        return NemotronStream(self.sessions)

    async def transcribe(self, pcm, language):
        """Decode s16le PCM as one stream plus its tail; the self-test's path, not the dictation's."""
        return await self._run(self._transcribe, pcm)

    def _transcribe(self, pcm):
        state = self.start()
        found = []
        for at in range(0, len(pcm), CHUNK):
            found += state.feed(pcm[at : at + CHUNK])
        found += state.finish()
        return found


def model_for(entry):
    """The model that runs a list entry: a cache-aware stream entry streams, every other decodes whole."""
    return NemotronModel(entry) if entry.get("kind", "single") == "streaming" else Model(entry)


async def listen_stream(stream, model, send, draft, level):
    """Dictate with a cache-aware streaming model: one stream state carries the whole dictation.

    Every chunk is fed, silence too: a breath inside a sentence continues the same stream, and the
    model writes no stop for it. A greedy RNNT never revises a token it emitted, but a later token
    changes what the tokens before it say: it goes on with the trailing word, completes a spoken
    phrase, is the word an opening mark waits for, or is the model's own mark next to a spoken one.
    So after each feed the pieces are sent as final text up to a word no later token can change,
    as in listen(): the trailing word waits for a piece after it, with the word before it when
    that begins a spoken phrase, and the marks after the last final word wait for the next word
    and go out with it. The tokens of the unsent pieces stay, and those of a trailing
    filler, which is no piece and may begin a word. The unsent pieces are shown as the draft
    after every feed; a held new line shows as no draft. After HOLD chunks with no new token the
    trailing word counts as whole and goes final unless it begins a spoken phrase, so such a
    word before a pause is not held past 3 s (a spoken dash counts as a word); a mark at the end
    waits for the next word however long the pause. The end of the stream feeds NEMOTRON_TAIL
    seconds of zeros and sends the rest. One empty draft goes first, so a draft a dictation
    before left is removed.
    """
    state = model.start()
    tokens = []  # the tokens not sent yet: those of the unsent pieces and of a trailing filler
    held = []  # the pieces not sent yet, shown as the draft: those after the last final word
    quiet = 0  # chunks fed since the last token; from HOLD chunks on the trailing word counts as whole
    draft("")
    rest = b""

    def begins(piece):
        """Whether a piece is a word that begins a spoken phrase; pieces() joins an opening mark to its word."""
        return spoken(piece[0].strip(MARKS + " ")) in PREFIXES

    async def decode(chunk=None):
        nonlocal tokens, held, quiet
        if chunk is None:
            found = await model._run(state.finish)
        else:
            found = await model._run(state.feed, chunk)
        quiet = 0 if chunk is None or found else quiet + 1
        tokens += found
        found = pieces(tokens)
        # Final is what no later token can change, since text is only appended, and it ends at a word, as in
        # listen(): the marks after that word wait for the next word and go out in its frame. So until the
        # stream ends, every frame ends at a word, to which the client joins the next frame, and no frame is
        # an opening mark alone; a mark the model wrote stays among the tokens until the word after it is
        # final, so the same mark spoken next to it collapses with it. A later token can go on with the
        # trailing word, also with one that names a mark, or complete the spoken phrase the word before it
        # begins: the trailing word waits, and with it that word. HOLD chunks with no token make the
        # trailing word whole: it is then final unless it begins a spoken phrase (a spoken dash is a word,
        # as in word_piece()).
        final = len(found)
        if chunk is not None:
            if found and word_piece(found[-1][0]) and (quiet < HOLD or begins(found[-1])):
                final -= 2 if found[1:] and begins(found[-2]) else 1
            while final and not word_piece(found[final - 1][0]):
                final -= 1
        ready, held = found[:final], found[final:]
        text = "".join(piece for piece, _ in ready).strip(" ")
        if text:
            send(text)
        # The unsent pieces' tokens stay, and a trailing filler's, also when no piece is held: a later feed
        # completes, extends or follows them. The leading space is normalised: pieces() gives the first word
        # after a newline or an opening mark a context-dependent space.
        tokens = next(
            tokens[k:]
            for k in range(len(tokens) + 1)
            if [p[0].lstrip(" ") for p in pieces(tokens[k:])] == [p[0].lstrip(" ") for p in held]
        )
        draft("".join(piece for piece, _ in held).strip())  # a held new line alone is no draft to show

    while data := await stream.read(1 << 16):
        rest += data
        while len(rest) >= CHUNK:
            chunk, rest = rest[:CHUNK], rest[CHUNK:]
            samples = np.frombuffer(chunk, np.int16).astype(np.float32) / 32768
            level(float(np.sqrt(np.mean(samples**2))))
            await decode(chunk)
    await decode()


async def listen(stream, model, send, draft, language, level=lambda rms: None):
    """Read PCM from stream until it ends; send(text) the final text and draft(text) the words heard after it.

    level(rms) gets the RMS level of each chunk as it is read.

    Every STEP chunks the model decodes the running audio whole: the speech not written yet after CONTEXT samples of
    the speech written before it, so the speech on both sides of every word decides its marks and capitals. A word
    is final, with the marks before it, once SETTLE chunks of speech or LATEST chunks of audio have followed its
    start; the marks after the last final word wait for the next, and a word that begins a two-word spoken mark
    waits for the word after it. Final text is never taken back; what is left is final when the stream ends.
    After each decode the draft holds the words not final yet whose start HEARD chunks
    of audio have followed, in place of the draft before it; it is empty when there is none. A word the draft shows
    that no chunk over the gate follows makes its first chunk speech, so the pause that is cut to QUIET chunks begins
    after it and the word is final before the cut reaches it. Until a word is final, each decode leaves LEAD chunks
    of audio before the first word it hears or before the first chunk over the gate, the earlier of the two: after a
    longer quiet lead the model writes the first words of a dictation in lower case.
    """
    if model.streaming:
        return await listen_stream(stream, model, send, draft, level)
    audio = bytearray()  # the running audio
    loud = []  # whether each of its chunks is speech
    last = None  # the last final word, [text, sample in audio]
    held = None  # a final word held back: the word after it may make it the first of a spoken mark
    new = 0  # chunks since the last decode
    rest = b""

    async def decode(final):
        nonlocal last, new, held
        new = 0
        if not any(loud):  # audio without speech, as before the first word: Bark hears "Okay" or "Yeah" in it
            return
        # The model hears CONTEXT samples before the last final word, LONGEST at most
        cut = max(last[1] - CONTEXT if last else 0, len(audio) // 2 - LONGEST) // (CHUNK // 2)
        if cut > 0:
            del audio[: cut * CHUNK], loud[:cut]
            if last:
                last[1] -= cut * (CHUNK // 2)
        found = pieces(await model.transcribe(bytes(audio), language))
        if last:  # go on after the last final word: the word nearest to where it was, the same word first
            near = [i for i, (text, at) in enumerate(found) if word_piece(text) and abs(at - last[1]) <= NEAR]
            if near:
                start = min(near, key=lambda i: (found[i][0].lower() != last[0].lower(), abs(found[i][1] - last[1])))
                found = found[start + 1 :]
            else:  # the decode lost that word: what comes after where it was
                found = [piece for piece in found if piece[1] > last[1]]
        elif found:  # no word is final yet: the quiet audio before the first word heard goes, but for LEAD chunks
            lead = max(0, min(found[0][1] // (CHUNK // 2), loud.index(True)) - LEAD)
            del audio[: lead * CHUNK], loud[:lead]
            for piece in found:
                piece[1] -= lead * (CHUNK // 2)
        if held is not None:  # the word comes back in the phrase, or the decode lost it and it goes as itself
            if any(abs(at - held[1]) <= NEAR for _, at in found):
                held = None
            else:
                send(held[0].strip(" "))
                last = held
                held = None
                found = [piece for piece in found if piece[1] > last[1]]
        settled = shown = len(found) if final else 0  # the pieces that are final, and those the draft ends with
        if not final:  # both end at a word: the marks after it wait for the next word
            for i, (text, at) in enumerate(found):
                first = max(0, at) // (CHUNK // 2)  # the chunk the word starts in
                if word_piece(text) and len(loud) - first >= HEARD:
                    shown = i + 1
                    if not any(loud[first:]):  # a word under the gate after the last speech: the pause begins after it
                        loud[first] = True
                    if sum(loud[first:]) >= SETTLE or len(loud) - first >= LATEST:
                        settled = i + 1
            # A word at the end of the final text may begin a spoken mark; it waits for the word after it
            latest = max((i for i, (text, _) in enumerate(found) if word_piece(text)), default=-1)
            if settled and settled == latest + 1 and spoken(found[settled - 1][0]) in PREFIXES:
                settled -= 1
                held = found[settled]
        if settled:
            send("".join(text for text, _ in found[:settled]).strip(" "))
            last = found[settled - 1]
        draft("".join(text for text, _ in found[settled:shown]).strip(" "))

    while data := await stream.read(1 << 16):  # what has arrived; it waits only while nothing has
        rest += data
        while len(rest) >= CHUNK:
            chunk, rest = rest[:CHUNK], rest[CHUNK:]
            samples = np.frombuffer(chunk, np.int16).astype(np.float32) / 32768
            rms = np.sqrt(np.mean(samples**2))
            level(float(rms))
            speech = bool(rms >= GATE)
            if not speech and len(loud) >= QUIET and not any(loud[-QUIET:]):
                del audio[-QUIET * CHUNK : (1 - QUIET) * CHUNK], loud[-QUIET]  # a pause keeps its last QUIET chunks
            else:
                new += 1
            audio += chunk
            loud.append(speech)
        if new >= STEP:
            await decode(False)
    if audio:  # the stream ended; under 100 ms is left unread
        await decode(True)
