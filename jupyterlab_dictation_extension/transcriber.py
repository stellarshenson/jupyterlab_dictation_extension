"""Speech to text on the CPU: an ONNX speech model on onnxruntime fed with 16 kHz s16le mono PCM."""

import asyncio
import ctypes
import os
import re
import shutil
import time
import urllib.request
import wave
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import brotli
import numpy as np
import onnxruntime as ort
from text_processing_rs import itn_normalize_sentence_lang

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
LATEST = 22  # chunks (2.2 s) after a word's start by which it is final or held anyway
# Chunks (1.8 s) with no new token after which the streaming model's trailing group of tokens counts as whole,
# so settled() may cut after it and a word before a pause that begins no spoken phrase is final: the model emits
# a token about 1 s after its start, so LATEST's 2.2 s would put the word past 3 s from the token's start.
# shortcut: a continuation token more than 18 chunks (1.8 s) after its predecessor starts a new word when the
# stream cut after the predecessor; upgrade if measured dictation shows such a gap inside a word.
HOLD = 18
# Chunks (0.6 s) after a word's start from which the draft shows it; before, the audio ends inside the word and the
# model hears a part of it ("apost") or another word
HEARD = 6
QUIET = 25  # chunks (2.5 s) a pause keeps; longer than LATEST, so every word before a pause is final or held in it
# Chunks (0.2 s) of audio the model hears before the first word of a dictation: with 0.8 s and more of quiet audio
# before the speech Bark writes the first words in lower case. Bark puts a word's start about 0.4 s before its sound
LEAD = 2
CONTEXT = 96000  # samples (6 s) of final speech the model hears before the speech not yet final
# Samples (12 s) one decode hears at most: CONTEXT, SETTLE, QUIET and LATEST add to 11.9 s, so the cut that keeps a
# decode short normally does not move its start while a plain word after a pause waits for its mark. Noise without
# words can last longer, and marks and a held word can wait longer than LATEST.
# shortcut: after about 12 s of kept audio with no new final word, the cut can reach the last final word and the text
# that waits, so a word can be written again and text can be lost or changed; worth removing if measured dictation
# shows this.
LONGEST = 192000
# onnxruntime's default, a thread per core, used 21-81 CPU s per 6 s clip here for no lower latency
THREADS = 4
# Seconds after its last use from which a start loads the model anew: the system moves an idle server's memory to swap,
# from where the first decode took 15.1 s (Bark) and 11.4 s (Nemotron), while a new load takes 2 to 3 s
IDLE = 3600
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
# Mel frames of the closing zeros a finish window passes past its real frames: the encoder must not attend over the
# tail, and 0 measured to keep the model's own terminal mark where the padded window wrote blank.
NEMOTRON_FINISH = 0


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
    """Whether a piece is a word: it holds more than the marks and the spaces around them; a dash counts as a word."""
    return bool(text.strip(MARKS).strip())


def pieces(tokens):
    """The words and marks of decoded tokens, each [text, sample it starts at]; a word's text starts with a space.

    Filler words go, each with a comma directly after it. A whole-word, case-insensitive spoken mark
    (PUNCTUATION) becomes the mark it names, a piece of its own at its own place. A word directly after
    an opening mark loses its leading space, a closing mark has none, a dash keeps one space on each
    side and a newline ends the line, so the word after it starts at column 0. A mark the model wrote
    next to a spoken mark at the same boundary goes, whatever its kind.
    """
    return [piece[:2] for piece in _pieces(tokens)]


def _pieces(tokens):
    """pieces() with each piece's spoken phrase and its last word's sample: [text, sample, phrase, last_at], None for a word or a mark the model wrote."""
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
            marked.append([speech[i][0], speech[i][1], None, speech[i][1]])
            i += 1
        else:
            marked.append([PUNCTUATION[phrase], speech[i][1], phrase, speech[i + len(phrase) - 1][1]])
            i += len(phrase)
    # A model-written mark beside a spoken mark at the same boundary goes, whatever its kind; the spoken one stays
    collapsed = []
    for piece in marked:
        model_mark = piece[2] is None and not word_piece(piece[0])
        if model_mark and collapsed and collapsed[-1][2] is not None:
            continue
        if piece[2] is not None:
            while collapsed and collapsed[-1][2] is None and not word_piece(collapsed[-1][0]):
                collapsed.pop()  # the model's marks before the spoken one go with it
        collapsed.append(piece)
    # Each mark stays a piece of its own; the word directly after an opening mark or a newline loses its leading space
    result = []
    n = 0
    while n < len(collapsed):
        text, at, phrase, last_at = collapsed[n]
        following = collapsed[n + 1] if n + 1 < len(collapsed) else None
        if phrase is None:
            result.append([text, at, phrase, last_at])
        elif phrase[0] in OPENING:
            lead = "" if not result or result[-1][0].endswith("\n") else " "
            if following is not None and following[2] is None and following[0].strip(MARKS):
                result.append([lead + text, at, phrase, last_at])
                following[0] = following[0].lstrip(" ")
            else:  # No word yet to open: the mark waits for it, with a space before the mark
                result.append([" " + text, at, phrase, last_at])
        elif text == "\n":
            result.append([text, at, phrase, last_at])
            if following is not None:
                following[0] = following[0].lstrip(" ")
        elif text in DASHES:
            result.append([f" {text}", at, phrase, last_at])
        else:
            result.append([text, at, phrase, last_at])
        n += 1
    return result


def final_mark(piece):
    """Whether final text may end at a piece: a whole spoken mark that keeps the next word's space.

    A closing quote is left out: the client writes the word after a quote with a space only after a word
    character, and a quote at the end of final text can follow an opening mark such as an opening bracket.
    """
    return piece[2] is not None and piece[2][0] not in OPENING and piece[0].strip(" ") not in ("\n", '"')


def end_mark(text, before=""):
    """text with the full stop the final text ends with when it carries no terminal mark.

    before is the end of the final text sent already, so a closing mark directly after it sees the
    terminal mark before it. Empty text stays empty, and no full stop is added after a terminal mark,
    after a closing bracket or quote that directly follows one, or after a new line.
    """
    end = before + text
    if not end or end[-1] in ENDS or end[-1] == "\n" or (len(end) > 1 and end[-1] in ')]"' and end[-2] in ENDS):
        return text
    return text + "."


# ACC-TEXT-209: a run of three or more single spoken letters joins into an uppercase word. The letter I and the
# article a are never joined, so they break a run; a mark, a hyphen or a longer word breaks it too.
LETTER_RUN = re.compile(r"(?<![\w'-])[A-HJ-Zb-z](?: [A-HJ-Zb-z]){2,}(?![\w'-])")


def letters(text):
    """The final text with each run of three or more single spoken letters joined into one uppercase word."""
    return LETTER_RUN.sub(lambda run: run.group().replace(" ", "").upper(), text)


def _itn(text):
    """The ITN grammar's written form of text.

    use_fst_engine=True: the default rule engine turns "one of them" into "1 of them" (ACC-TEXT-208).
    """
    return itn_normalize_sentence_lang(text, "en", True)


# ACC-TEXT-208: a span rewrite is kept only when it starts with a numeral and yields digits and the span's own
# words, never an abbreviation ("five miles" -> "5 mi"), a currency symbol ("five dollars" -> "$5"), a partial
# hybrid that keeps a word ("One million 156173") or any other word.
NUMERAL = re.compile(r"\d[\d.,]*[" + re.escape(MARKS) + r"]*")


def _converted(source):
    """The ITN rewrite of source when it is a full conversion, else None: it differs from source, starts with a
    numeral, and every token is a numeral or a word of source."""
    rewritten = _itn(source)
    known = {word.strip(MARKS).casefold() for word in source.split(" ")}
    tokens = rewritten.split(" ")
    if (
        rewritten != source
        and NUMERAL.fullmatch(tokens[0])
        and all(NUMERAL.fullmatch(token) or token.strip(MARKS).casefold() in known for token in tokens)
    ):
        return rewritten
    return None


def _rewritten(span):
    """The ITN rewrite of a number-word span, or the span itself when the rewrite is not a full conversion.

    The models write sentence case, and the ITN reads a capitalised first word as noise ("One million 156173"),
    so the span is converted from its lower-first form and keeps its own case when the conversion is rejected.
    """
    source = span[:1].lower() + span[1:] if span[:1].isupper() else span
    rewritten = _converted(source)
    if rewritten is not None:
        return rewritten
    if " and " in span:  # "five dollars and twenty five": rewrite the pieces, keep the join word
        head = span.split(" and ")[0]
        head = head[:1].lower() + head[1:] if head[:1].isupper() else head
        if _converted(head) is not None:  # the head is one cardinal: the whole span stays words
            return span
        return " and ".join(_rewritten(piece) for piece in span.split(" and "))
    return span


def normalized(text):
    """The final text as it is written: a spoken number phrase becomes digits, a run of spoken letters an acronym."""
    lines = []
    for line in text.split("\n"):
        words = line.split(" ")
        marked = [number_word(word) for word in words]
        # A word between two number words continues the phrase: the "and" of "one hundred and forty two"
        marked = [mark or (0 < i < len(words) - 1 and marked[i - 1] and marked[i + 1]) for i, mark in enumerate(marked)]
        result = []
        i = 0
        while i < len(words):
            j = i
            while j < len(words) and marked[j]:
                j += 1
            if j > i:  # a marked span: its leading words that cannot start a number stay words (ACC-TEXT-208)
                k = i
                while k < j and not number_start(words[k]):
                    k += 1
                result += words[i:k]
                if k < j:
                    result.append(_rewritten(" ".join(words[k:j])))
                i = j
            else:
                result.append(words[i])
                i += 1
        lines.append(" ".join(result))
    return letters("\n".join(lines))


def _number_probe(phrase):
    """Whether the ITN rewrite of phrase writes a digit: "five dollars" -> "$5" does, "five mister" -> "five mr."
    does not, so an abbreviation is no number."""
    rewritten = _itn(phrase)
    return rewritten != phrase and re.search(r"\d", rewritten) is not None


def number_word(word):
    """Whether the ITN grammar reads word as part of a number: "five <word>" or "<word> hundred" becomes digits."""
    word = word.strip(MARKS).casefold()
    if not word:
        return False
    return _number_probe(f"five {word}") or _number_probe(f"{word} hundred")


def number_start(word):
    """Whether the ITN reads word as the start of a number phrase: "five <word>" or "<word> hundred" converts whole.

    number_word takes any word the ITN joins to a number, such as "five d" -> "5D" or "five dollars" -> "$5"; such a
    word may continue a phrase but cannot start one, since the span's full conversion rejects the attached letter
    and the symbol (ACC-TEXT-208).
    """
    word = word.strip(MARKS).casefold()
    return _converted(f"five {word}") is not None or _converted(f"{word} hundred") is not None


def number_tail(words):
    """The index where the trailing words that may still grow into a number start; len(words) when there are none.

    A number word may start one, and a word between two number words (such as "and") continues it. A membership
    word that cannot start a phrase ("d", "won", "dollars") is passed over; when no start word remains there is
    no number (ACC-TEXT-208).
    """
    i = len(words) - 1
    while i >= 0 and (number_word(words[i]) or (i >= 1 and number_word(words[i - 1]))):
        i -= 1
    start = i + 1
    while start < len(words) and not number_start(words[start]):
        start += 1
    return start


def number_split(text):
    """text split before its trailing number: (the text before it, the number's words).

    The number waits for the word that ends it, so the ITN pass sees the whole phrase; a newline ends one.
    """
    head, newline, body = text.rpartition("\n")
    line = body.strip(" ")
    words = line.split()
    start = number_tail(words)
    if start == len(words):
        return (head + newline + line).strip(" "), ""
    if start == 0:
        return (head + newline).strip(" "), " ".join(words)
    return (head + newline + " ".join(words[:start])).strip(" "), " ".join(words[start:])


def without_leading_marks(tokens):
    """tokens without the model-written marks at the front, which collapse with a spoken mark before them."""
    while True:
        found = _pieces(tokens)
        if not found or found[0][2] is not None or word_piece(found[0][0]):
            return tokens
        tokens = tokens[1:]


def letter_run(tokens):
    """The index where the trailing run of single spoken letters starts; len(tokens) when there is none.

    A single letter is one character of the class LETTER_RUN joins, so the letter I and the article a end a
    run; every other token ends it too.
    """
    i = len(tokens)
    while i and re.fullmatch(r"[A-HJ-Zb-z]", tokens[i - 1][0].replace("▁", " ").strip()):
        i -= 1
    return i


def settled(tokens, closed, limit=None):
    """The largest b from which pieces() converts tokens[b:] alone as it does after tokens[:b], whatever follows.

    pieces() is back in its start state at b when token b begins a new group of tokens (closed: the
    trailing group is whole, so b may be len(tokens)) and the group before b is the last piece of
    pieces(tokens[:b]) as a word that begins no spoken phrase. Then no decision of pieces() before b
    reads a token after b: the group is no filler, mark, opening mark or new line, a spoken phrase has
    at most two words, and an opening mark directly before the word has its word. The only decision after
    b that reads the word before it is the leading space of an opening mark, which every frame strips.
    With limit, the largest b at or before limit: a trailing run of single letters waits whole for the
    token, pause or stop that ends it. 0 when there is no such b.
    """
    # Token i begins a group unless pieces() adds it to the group before it
    bounds = [0] + [
        i
        for i in range(1, len(tokens))
        if tokens[i][0].startswith("▁") or not tokens[i][0].strip(MARKS) or not tokens[i - 1][0].strip(MARKS)
    ]
    bounds += [len(tokens)] if closed else []
    if limit is not None:
        bounds = [b for b in bounds if b <= limit]
    for start, b in reversed(list(zip(bounds, bounds[1:]))):
        done = _pieces(tokens[:b])
        if done and final_mark(done[-1]):
            return b
        word = "".join(token for token, _ in tokens[start:b]).replace("▁", " ").strip()
        if done and done[-1][0].lstrip(" " + MARKS) == word and spoken(word) not in PREFIXES:
            return b
    return 0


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
    """One model of the list, shared by every socket; it loads on the first start or init, and anew
    on a start after IDLE."""

    streaming = False  # decodes the running audio whole again; NemotronModel streams

    def __init__(self, entry):
        self.entry = entry
        self.sessions = None  # the onnxruntime sessions and the tokens, once loaded
        self._used = 0.0  # when the worker last got work, on the monotonic clock
        self._lock = asyncio.Lock()
        # One worker: downloads, loads and transcriptions run one at a time, in the order they came.
        self._worker = ThreadPoolExecutor(1)

    @property
    def loaded(self):
        """Whether a start can use the model as it is: it is loaded and was used within IDLE."""
        return self.sessions is not None and time.monotonic() - self._used < IDLE

    async def _run(self, function, *args):
        self._used = time.monotonic()
        return await asyncio.get_running_loop().run_in_executor(self._worker, function, *args)

    async def load(self):
        """Load the model unless it is loaded; it is on disk, since it has passed initialisation."""
        async with self._lock:
            if not self.loaded:
                await self._run(self._renew)

    def _renew(self):
        """Drop the old sessions and load new ones, in the worker, so that no decode runs between the two."""
        # shortcut: dropping the old sessions holds Python's global lock for 1.1 to 2.3 s when their memory is in swap,
        # change it when users notice the pause
        self.sessions = None
        # The C library keeps freed memory, which goes to swap; a load that got it back read it 4 kB at a time, for 36 s.
        # Only glibc has malloc_trim.
        getattr(ctypes.CDLL(None), "malloc_trim", lambda pad: None)(0)
        self.sessions = self._load()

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
                    await self._run(self._renew)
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

        language is the spoken language, or None for the model to detect it; every listed model transcribes
        English only, so it selects nothing in them.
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
        self.real = 0  # the real-audio mel frames in self.frames when finish() runs; the closing zeros follow them
        self.frame = 0  # the global encoder frame of the next decode
        self.tokens = []  # (text, sample) emitted and not yet returned

    def feed(self, pcm):
        """Feed s16le PCM; return the tokens it made determined."""
        return self._feed(pcm, False)

    def finish(self):
        """Feed the end-of-stream zeros; return their tokens."""
        self.real = len(self.frames)
        return self._feed(np.zeros(int(NEMOTRON_TAIL * 16000), np.int16).tobytes(), True)

    def _feed(self, pcm, finished):
        samples = np.frombuffer(pcm, np.int16).astype(np.float32) / 32768
        self.frames = np.concatenate((self.frames, self.mel.feed(samples, finished)))
        next = 0
        while next + self.window <= len(self.frames):
            length = self.window
            if finished:
                # A window of the closing zeros alone decides nothing, and one with real frames passes their count:
                # the encoder must not attend over the zeros after them.
                real = max(0, min(self.real - next, self.window))
                if not real:
                    next += self.shift
                    continue
                length = min(self.window, real + NEMOTRON_FINISH)
            block = np.ascontiguousarray(self.frames[next : next + self.window])
            out = self.encoder.run(None, {
                "audio_signal": np.ascontiguousarray(block.T[None, :, :]),
                "length": np.array([length], np.int64),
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


async def listen_stream(stream, model, send, draft, punctuation=True):
    """Dictate with a cache-aware streaming model: one stream state carries the whole dictation.

    Every chunk is fed, silence too: a breath inside a sentence continues the same stream, and the
    model writes no stop for it. A greedy RNNT never revises a token it emitted, but a later token
    can change what the tokens before it say, and final text is only appended. So after each feed
    the tokens are cut at settled(): the text of the tokens before the cut is final, the tokens
    after it stay, and their text is the draft, so a word shows as the draft on the feed of its
    token. A trailing number's words wait for the word that ends it, so the whole phrase is written
    as digits, and a trailing run of single letters waits whole for the token, pause or stop that
    ends it, so a spelled run joins as one word. In order, the frames hold the pieces of all tokens
    converted in one call. After HOLD chunks with no new token the trailing group counts as whole,
    so the cut may follow it, and a whole spoken mark at the end is final at once. The end of the
    stream feeds NEMOTRON_TAIL seconds of zeros and sends the rest, with a full stop when the final
    text carries no terminal mark. One empty draft goes first, so a draft a dictation before left is
    removed. With punctuation off the marks the model wrote are not sent or drafted, and no automatic
    end mark is written; the spoken ones and the words stay.
    """
    # In the worker, so that it never meets the missing sessions of a renewal
    state = await model._run(model.start)
    tokens = []  # the tokens after the last final text
    quiet = 0  # chunks fed since the last token; from HOLD chunks on the trailing group counts as whole
    draft("")
    rest = b""
    sent = None  # the last final piece, while it is a spoken mark and no piece has followed it
    tail = ""  # the last two characters of the final text sent, which the end mark reads
    holding = ""  # the words of a trailing number, which wait for the word that ends it

    async def decode(chunk=None):
        nonlocal tokens, quiet, sent, tail, holding
        if chunk is None:
            found = await model._run(state.finish)
        else:
            found = await model._run(state.feed, chunk)
        quiet = 0 if chunk is None or found else quiet + 1
        tokens += found
        if sent is not None:  # a model mark beside the spoken mark just sent goes, as it would in one conversion
            tokens = without_leading_marks(tokens)
            if _pieces(tokens):
                sent = None
        # ACC-TEXT-209: a trailing run of single letters waits whole for the token, pause or stop that ends it
        limit = None if chunk is None or quiet >= HOLD else letter_run(tokens)
        cut = len(tokens) if chunk is None else settled(tokens, quiet >= HOLD, limit)
        final = _pieces(tokens[:cut])
        if not punctuation:  # the model's marks go; the spoken ones and the words stay
            final = [piece for piece in final if piece[2] is not None or word_piece(piece[0])]
        text = ""
        if final:
            text, holding = number_split(holding + "".join(piece[0] for piece in final))
            text = normalized(text)
        if holding and (chunk is None or quiet >= HOLD):  # the pause or the end of the stream ends the number
            text = f"{text} {normalized(holding)}".strip()
            holding = ""
        if chunk is None and punctuation:  # the final send ends the final text with a terminal mark
            if text:
                text = end_mark(text, tail)
            elif end_mark("", tail):
                text = "."
        if text:
            send(text)
            tail = (tail + text)[-2:]
        if cut:
            sent = final[-1] if final and final[-1][2] is not None else None
        tokens = tokens[cut:]
        if sent is not None:  # a model mark left after the spoken mark just sent goes with it
            tokens = without_leading_marks(tokens)
        shown = _pieces(tokens)
        if not punctuation:
            shown = [piece for piece in shown if piece[2] is not None or word_piece(piece[0])]
        draft("".join(piece[0] for piece in shown).strip())  # a new line alone is no draft to show

    while data := await stream.read(1 << 16):
        rest += data
        while len(rest) >= CHUNK:
            chunk, rest = rest[:CHUNK], rest[CHUNK:]
            await decode(chunk)
    await decode()


async def listen(stream, model, send, draft, language, punctuation=True):
    """Read PCM from stream until it ends; send(text) the final text and draft(text) the words heard after it.

    Every STEP chunks the model decodes the running audio whole: the speech not written yet after CONTEXT samples of
    the speech written before it, so the speech on both sides of every word decides its marks and capitals. A word
    is final, with the marks before it, once SETTLE chunks of speech or LATEST chunks of audio have followed its
    start. Until the stream ends, final text ends at a word or at a whole spoken mark, and the marks after a word
    wait for the next word. The last word heard is held when it begins a two-word spoken mark: it waits for the word
    after it, and the marks before it wait with it. A decode that hears no word and no mark of its phrase near its
    place changes none of them. Final text is never taken back; what is left is final when the stream ends.
    A trailing number's words wait for the word after them, or for the pause or the stop that ends the number,
    so the whole phrase is written as digits.
    After each decode the draft holds the words not final yet whose start HEARD chunks
    of audio have followed, in place of the draft before it; it is empty when there is none. A word the draft shows
    that no chunk over the gate follows makes its first chunk speech, so the pause that is cut to QUIET chunks begins
    after it and the word is final or held before the cut reaches it. Until a word is final, each decode leaves LEAD
    chunks of audio before the first word it hears or before the first chunk over the gate, the earlier of the two:
    after a longer quiet lead the model writes the first words of a dictation in lower case. When the
    stream ends the final text ends with a full stop unless it carries a terminal mark. With punctuation off
    the marks the model wrote are not sent or drafted, and no automatic end mark is written; the spoken
    ones and the words stay.
    """
    if model.streaming:
        return await listen_stream(stream, model, send, draft, punctuation)
    audio = bytearray()  # the running audio
    loud = []  # whether each of its chunks is speech
    last = None  # the word the final text ends at, [text, sample in audio]
    held = []  # the marks after that word and the held word, which the next word may make the first of a spoken mark
    new = 0  # chunks since the last decode
    rest = b""
    tail = ""  # the last two characters of the final text sent, which the end mark reads
    holding = ""  # the words of a trailing number, which wait for the word that ends it

    async def decode(final):
        nonlocal last, new, held, tail, holding
        new = 0
        if not any(loud):  # audio without speech, as before the first word: Bark hears "Okay" or "Yeah" in it
            return
        # The model hears CONTEXT samples before the last final word, LONGEST at most
        cut = max(last[1] - CONTEXT if last else 0, len(audio) // 2 - LONGEST) // (CHUNK // 2)
        if cut > 0:
            del audio[: cut * CHUNK], loud[:cut]
            for piece in [last, *held] if last else held:
                piece[1] -= cut * (CHUNK // 2)
        found = _pieces(await model.transcribe(bytes(audio), language))
        if not punctuation:  # the model's marks go; the spoken ones and the words stay
            found = [piece for piece in found if piece[2] is not None or word_piece(piece[0])]
        if last:  # go on after the last final piece: the piece nearest to where it was, the same piece first
            near = [
                i
                for i, (text, at, phrase, _) in enumerate(found)
                if (word_piece(text) if last[2] is None else phrase is not None) and abs(at - last[1]) <= NEAR
            ]
            if near:
                start = min(near, key=lambda i: (found[i][0].lower() != last[0].lower(), abs(found[i][1] - last[1])))
                found = found[start + 1 :]
            else:  # the decode lost that piece: what comes after where it was
                found = [piece for piece in found if piece[1] > last[1]]
            # A model mark beside the spoken mark just sent goes, as it would in one conversion
            if last[2] is not None:
                while found and found[0][2] is None and not word_piece(found[0][0]):
                    found = found[1:]
        elif found:  # no word is final yet: the quiet audio before the first word heard goes, but for LEAD chunks
            lead = max(0, min(found[0][1] // (CHUNK // 2), loud.index(True)) - LEAD)
            del audio[: lead * CHUNK], loud[:lead]
            for piece in found + held:
                piece[1] -= lead * (CHUNK // 2)
        if held:  # a word or a mark of its phrase near its place counts as the held word; without one, held stays
            word, place = held[-1][:2]
            marks = [mark for phrase, mark in PUNCTUATION.items() if phrase[0] == spoken(word)]
            if not any(abs(at - place) <= NEAR and (word_piece(text) or text.strip(" ") in marks) for text, at, _, _ in found):
                found = held + [piece for piece in found if piece[1] > place + NEAR]
            held = []
        settled = shown = len(found) if final else 0  # the pieces that are final, and those the draft ends with
        if not final:  # both end at a word or a whole spoken mark: the marks after a word wait for the next word
            for i, (text, at, phrase, _) in enumerate(found):
                first = max(0, at) // (CHUNK // 2)  # the chunk the word starts in
                if word_piece(text) and len(loud) - first >= HEARD:
                    shown = i + 1
                    if not any(loud[first:]):  # a word under the gate after the last speech: the pause begins after it
                        loud[first] = True
                    if sum(loud[first:]) >= SETTLE or len(loud) - first >= LATEST:
                        settled = i + 1
            # The last word may begin a spoken mark: it is held, and the marks before it with it
            ends = [0, *(i + 1 for i, (text, _, _, _) in enumerate(found) if word_piece(text))]
            if settled and settled == ends[-1] and spoken(found[settled - 1][0]) in PREFIXES:
                settled = ends[-2]
                held = found[settled : ends[-1]]
            # A decode that hears a whole spoken mark sends it once the phrase's first word is stable, as every
            # word is; the draft drops what became final
            if not held:
                end = 0
                for i, piece in enumerate(found):
                    if final_mark(piece):
                        first = max(0, piece[3]) // (CHUNK // 2)  # the chunk the phrase's last word starts in
                        if sum(loud[first:]) >= SETTLE or len(loud) - first >= LATEST:
                            end = i + 1
                if end > settled:
                    settled = end
                    shown = max(shown, end)
            # ACC-TEXT-209: a run of single letters waits whole for the word, pause or stop that ends it
            run = letter_run(found)
            if 0 < settled < len(found):
                run = min(run, letter_run(found[: settled + 1]))
            if run < settled:
                settled = run
        text = ""
        if settled:
            text, holding = number_split(holding + "".join(text for text, _, _, _ in found[:settled]))
            text = normalized(text)
            last = found[settled - 1]
        if final and holding:  # the end of the dictation ends the number
            text = f"{text} {normalized(holding)}".strip()
            holding = ""
        if final and punctuation:  # the final decode ends the final text with a terminal mark
            if text:
                text = end_mark(text, tail)
            elif end_mark("", tail):
                text = "."
        if text:
            send(text)
            tail = (tail + text)[-2:]
        draft("".join(text for text, _, _, _ in found[settled:shown]).strip(" "))

    while data := await stream.read(1 << 16):  # what has arrived; it waits only while nothing has
        rest += data
        while len(rest) >= CHUNK:
            chunk, rest = rest[:CHUNK], rest[CHUNK:]
            samples = np.frombuffer(chunk, np.int16).astype(np.float32) / 32768
            rms = np.sqrt(np.mean(samples**2))
            speech = bool(rms >= GATE)
            if not speech and len(loud) >= QUIET and not any(loud[-QUIET:]):
                del audio[-QUIET * CHUNK : (1 - QUIET) * CHUNK], loud[-QUIET]  # a pause keeps its last QUIET chunks
                if holding:  # the pause ends the number: write it now
                    number = normalized(holding)
                    send(number)
                    tail = (tail + number)[-2:]
                    holding = ""
            else:
                new += 1
            audio += chunk
            loud.append(speech)
        if new >= STEP:
            await decode(False)
    if audio:  # the stream ended; under 100 ms is left unread
        await decode(True)
