import asyncio
import ctypes
import difflib
import itertools
import random
import re
import statistics
import subprocess
import sys
import threading
import time
import wave
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

from jupyterlab_dictation_extension import spoken_punctuation
from jupyterlab_dictation_extension.models import MODELS
from jupyterlab_dictation_extension.transcriber import REFERENCE
from jupyterlab_dictation_extension.spoken_punctuation import (
    LANGUAGES,
    OPENING,
    PREFIXES,
    PUNCTUATION,
    load,
)
from jupyterlab_dictation_extension.transcriber import (
    CHUNK,
    CONTEXT,
    ENDS,
    FRAME,
    GATE,
    HEARD,
    HOLD,
    LATEST,
    LEAD,
    LONGEST,
    MARKS,
    MEL_WIN,
    NEAR,
    QUIET,
    SETTLE,
    STEP,
    THREADS,
    Model,
    NemotronModel,
    NemotronStream,
    end_mark,
    listen,
    listen_stream,
    normalized,
    number_start,
    number_word,
    pieces,
    without_leading_marks,
    words,
)

FIXTURE = Path(__file__).parent / "data" / "librispeech-1272-128104-0000.wav"
SIZE = CHUNK // 2  # samples in a chunk


def reader(pcm):
    """The same reader the parec output goes through, fed pcm as s16le."""
    stream = asyncio.StreamReader()
    stream.feed_data(pcm)
    stream.feed_eof()
    return stream


class Spoken(asyncio.StreamReader):
    """The parec output as it is spoken: one 100 ms chunk a read, so listen() decodes every STEP chunks."""

    count = 0  # the reads so far

    async def read(self, n=-1):
        self.count += 1
        return await super().read(min(n, CHUNK))


async def dictate(pcm, model):
    """listen() on pcm as it is spoken; each final text and each draft, as (chunks read by then, text, whether a draft)."""
    stream = Spoken()
    stream.feed_data(pcm)
    stream.feed_eof()
    events = []
    await listen(
        stream,
        model,
        lambda text: events.append((stream.count, text, False)),
        lambda text: events.append((stream.count, text, True)),
        "en",
    )
    return events


def final(events):
    """The final texts among the events, each with the chunks read by then."""
    return [(count, text) for count, text, draft in events if not draft]


def joined(frames):
    """The text the frames make at the caret, joined as src/text.ts joins them."""
    written = ""
    for _, text in frames:
        if text:
            attaches = re.match(r"[\s.,?!:;)\]]", text) or re.match(r'"(?=[\s.,?!:;)\]]|$)', text)
            written += text if attaches else " " + text
    return written.strip(" ")


def displays(events):
    """What the browser shows after each decode: (chunks read, the text at the caret, the draft after it)."""
    written = []
    for count, text, draft in events:
        if draft:
            yield count, joined(written), text
        else:
            written.append((count, text))


def said(*levels):
    """PCM of 100 ms chunks, each at one level."""
    return np.repeat(np.array(levels, np.int16), SIZE).tobytes()


def word(n, chunks=3):
    """A word the stand-in model hears: chunks at level n * 1000."""
    return [n * 1000] * chunks


def hears(self, audio):
    """A stand-in for Bark: each run of chunks at one level from 1000 up is the word w<level // 1000>, from its
    first chunk; a pause between two words is a comma, a pause after the last word a full stop."""
    level = np.round(audio[::SIZE] * 32768).astype(int)
    found = []
    for i in range(len(level)):
        if level[i] >= 1000 and (i == 0 or level[i] != level[i - 1]):
            if found and level[i - 1] < 1000:
                found.append((",", i * SIZE))
            found.append((f"▁w{level[i] // 1000}", i * SIZE))
    if found and level[-1] < 1000:
        found.append((".", len(level) * SIZE))
    return found


def tokens(text):
    """Decoded tokens of text, all at sample 0."""
    return [(token if token in MARKS else "▁" + token, 0) for token in re.findall(r"[\w']+|[.,?!]", text)]


def hears_named(names):
    """A stand-in for Bark: a run of chunks at level n * 1000 hears names[n - 1], a word or a mark the model writes,
    from its first chunk."""
    heard = [name if name in MARKS else f"▁{name}" for name in names]

    def decode(self, audio):
        level = np.round(audio[::SIZE] * 32768).astype(int)
        return [
            (heard[value // 1000 - 1], i * SIZE)
            for i, value in enumerate(level)
            if value >= 1000 and (i == 0 or value != level[i - 1])
        ]

    return decode


async def test_speech_becomes_text_on_cpu_without_torch_acc_model_27_transcribe_acc_model_22_cpu_acc_model_54_onnx(
    bark_cache, monkeypatch
):
    # conftest imported the package before this test, so a fresh interpreter checks the imports at load.
    block = "import sys; sys.modules['torch'] = None; import jupyterlab_dictation_extension"
    subprocess.run([sys.executable, "-c", block], cwd=Path(__file__).parents[2], check=True)
    monkeypatch.setenv("CUDA_VISIBLE_DEVICES", "")
    monkeypatch.setitem(sys.modules, "torch", None)  # any import of torch raises ImportError
    with wave.open(str(FIXTURE)) as clip:
        assert (clip.getframerate(), clip.getnchannels(), clip.getsampwidth()) == (16000, 1, 2)
        pcm = clip.readframes(clip.getnframes())
    model = Model(MODELS[0])
    steps = []
    await model.initialise(steps.append, threading.Event())  # downloads into the pytest cache on the first run only
    assert {"type": "step", "step": "load", "state": "done"} in steps
    texts = []

    await listen(reader(pcm), model, texts.append, lambda text: None, "en")

    for session in model.sessions[:4]:
        assert session.get_providers() == ["CPUExecutionProvider"]
        assert session.get_session_options().intra_op_num_threads == THREADS
    heard = " ".join(words(" ".join(texts)))
    for phrase in ("quilter", "apostle", "middle classes", "glad to welcome", "gospel"):
        assert phrase in heard


async def test_every_word_shows_within_3_s_of_being_spoken_acc_model_66_realtime(bark_cache, monkeypatch):
    with wave.open(str(FIXTURE)) as clip:
        samples = np.frombuffer(clip.readframes(clip.getnframes()), np.int16)
    loud = np.flatnonzero(np.abs(samples) >= GATE * 32768)
    # The fixture twice with the silence between the copies cut out: 10.7 s of audio, no pause in the speech.
    pcm = samples[: loud[-1]].tobytes() + samples[loud[0] :].tobytes()
    model = Model(MODELS[0])
    await model.initialise(lambda frame: None, threading.Event())
    # Where each word starts, from the decode of the whole audio
    starts = [(words(text)[0], max(0, at)) for text, at in pieces(await model.transcribe(pcm, "en")) if words(text)]
    took = []  # the seconds each decode of the dictation takes
    transcribe = model.transcribe

    async def timed(audio, language):
        began = time.perf_counter()
        found = await transcribe(audio, language)
        took.append(time.perf_counter() - began)
        return found

    monkeypatch.setattr(model, "transcribe", timed)

    events = await dictate(pcm, model)

    assert final(events)[0][0] < len(pcm) // CHUNK  # final text came while the user still spoke
    first = {}  # the chunks read when each word first shows, as the draft or as final text
    for count, written, draft in displays(events):
        at = 0
        for heard in words(f"{written} {draft}"):  # against the next word of the whole decode it matches, within three
            match = next((k for k in range(at, at + 3) if k < len(starts) and starts[k][0] == heard), None)
            if match is not None:
                first.setdefault(match, count)
                at = match + 1
    assert len(first) >= len(starts) - 2, (starts, events)
    # The seconds of audio fed after a word's start before the decode that shows it; they do not depend on the load
    fed = max(count / 10 - starts[k][1] / 16000 for k, count in first.items())
    # In real time a decode may be running when that audio arrives, and then the decode that shows the word runs
    assert fed + 2 * statistics.median(took) <= 3, (fed, sorted(took))


def test_tokens_become_words_and_marks_acc_model_67_stream():
    found = pieces([("▁Mister", 0), ("▁Quil", 3200), ("ter", 4480), (".", 5760), ("▁Is", 9600)])

    # A word's tokens join, a mark stays apart, and each keeps the sample it starts at.
    assert found == [[" Mister", 0], [" Quilter", 3200], [".", 5760], [" Is", 9600]]


def test_a_skip_over_a_blank_ends_at_a_full_stop_acc_model_67_stream_def_text_3_punct():
    names = ["▁w1", "▁w2", "▁w3", ",", ".", "<blank>"]
    # What a stand-in model writes on each encoder frame and the frames it says to skip then: as Bark in a pause that
    # holds noise, it says to skip 4 frames over a blank and writes the full stop on one frame among them
    frames = [
        ("▁w1", 1),
        ("<blank>", 2),
        (",", 1),  # skipped
        ("<blank>", 2),
        ("▁w3", 1),  # skipped
        ("<blank>", 4),
        ("<blank>", 1),
        (".", 1),  # among the 4 frames to skip
        ("<blank>", 1),
        ("▁w2", 1),
        ("<blank>", 4),  # the audio ends before the frames to skip do
    ]

    class Session:
        def __init__(self, run):
            self.run = run

        def get_inputs(self):
            return [None, SimpleNamespace(shape=(1, 1, 1))]

    def joiner(_, inputs):
        token, skip = frames[int(inputs["encoder_outputs"][0, 0, 0])]
        logits = np.zeros(len(names) + 5)  # the tokens, blank last, then skips of 0 to 4 frames
        logits[[names.index(token), len(names) + skip]] = 1
        return [logits]

    model = Model(MODELS[0])
    model.sessions = (
        Session(lambda _, inputs: (inputs["waveforms"], inputs["lengths"])),
        Session(lambda _, inputs: (np.arange(len(frames), dtype=np.float32)[None, None, :], [len(frames)])),
        Session(lambda _, inputs: (0, inputs["states_h"], inputs["states_c"])),
        Session(joiner),
        names,
    )

    # The full stop on a skipped frame is written; the comma and the word on one are not, as the model says
    assert [token for token, _ in model._decode(np.zeros(0, np.float32))] == ["▁w1", ".", "▁w2"]


async def test_fillers_are_removed_acc_text_50_fillers(monkeypatch):
    def text(spoken):
        return "".join(piece for piece, _ in pieces(tokens(spoken))).strip()

    assert text("Um, I think, uh, we should go") == "I think, we should go"
    assert text("Hmm the umbrella, er, and the hummus") == "the umbrella, and the hummus"
    assert text("Erm, em, so UH yes") == "so yes"
    # Speech the model hears as a filler alone sends no text.
    monkeypatch.setattr(Model, "_decode", lambda self, audio: tokens("uh"))
    texts, drafts = [], []

    await listen(reader(np.full(16000, 8000, np.int16).tobytes()), Model(MODELS[0]), texts.append, drafts.append, "en")

    assert texts == [] and set(drafts) == {""}


def test_the_loader_reads_the_vendored_hex_data_acc_text_85_punctwords():
    # The extension's code maps to the hex table it reads; the five other languages are carried for the future.
    assert LANGUAGES == {
        "en": "english",
        "es": "spanish",
        "fr": "french",
        "de": "german",
        "it": "italian",
        "pt": "portuguese",
    }
    # The criterion's words, the hex aliases of them, and the supplement.
    expected = {
        ("comma",): ",",
        ("full", "stop"): ".",
        ("period",): ".",
        ("question", "mark"): "?",
        ("exclamation", "mark"): "!",
        ("exclamation", "point"): "!",
        ("colon",): ":",
        ("semicolon",): ";",
        ("semi", "colon"): ";",
        ("open", "bracket"): "(",
        ("close", "bracket"): ")",
        ("open", "parenthesis"): "(",
        ("close", "parenthesis"): ")",
        ("open", "paren"): "(",
        ("close", "paren"): ")",
        ("open", "quote"): '"',
        ("close", "quote"): '"',
        ("end", "quote"): '"',
        ("dash",): "–",
        ("new", "line"): "\n",
        ("line", "break"): "\n",
        ("newline",): "\n",
    }
    assert {phrase: PUNCTUATION[phrase] for phrase in expected} == expected
    # Only the promised marks are loaded; the hyphen is a join mark, so it stays a word.
    assert set(PUNCTUATION.values()) == {".", ",", "?", "!", ":", ";", "(", ")", '"', "–", "\n"}
    # The first-word hold set comes from the multi-word phrases; the opening and closing words from the kinds.
    assert PREFIXES == {"begin", "close", "end", "exclamation", "full", "line", "new", "open", "question", "semi"}
    assert OPENING == {"begin", "open"}
    # The five other tables are vendored and read by their code.
    assert load("es")[0][("coma",)] == "," and load("pt")[0][("travessão",)] == "–"


def test_the_loader_drops_an_unpromised_mark_and_a_phrase_with_two_marks_acc_text_85_punctwords(monkeypatch, tmp_path):
    table = tmp_path / "spoken-punctuation-hex.tsv"
    table.write_text(
        "language\tphrase\tmark\tkind\n"
        "english\tcomma\t,\tattach\n"
        "english\tcomma\t?\tattach\n"  # two marks: ambiguous, dropped
        "english\thyphen\t-\tjoin\n"  # a kind the extension does not read
        "english\tdash\t.\tspaced\n"  # the spaced kind places the en dash only
        "english\tquestion mark\t?\tattach\n"
        "french\tvirgule\t,\tattach\n"  # another language
        "english\tbroken\n",  # not four fields
    )
    monkeypatch.setattr(spoken_punctuation, "FILES", (table,))

    marks, prefixes, opening = spoken_punctuation.load("en")

    assert marks == {("question", "mark"): "?"}
    assert prefixes == {"question"} and opening == set()


def test_every_spoken_punctuation_word_becomes_its_mark_acc_text_85_punctwords():
    def written(spoken):
        return "".join(piece for piece, _ in pieces(tokens(spoken))).strip(" ")

    cases = {
        "comma": "a, b",
        "full stop": "a. b",
        "question mark": "a? b",
        "exclamation mark": "a! b",
        "colon": "a: b",
        "semicolon": "a; b",
        "open bracket": "a (b",
        "close bracket": "a) b",
        "open quote": 'a "b',
        "close quote": 'a" b',
        "dash": "a – b",
        "new line": "a\nb",
    }
    for phrase, expected in cases.items():
        assert written(f"a {phrase} b") == expected, phrase
    # The hex aliases of the criterion's words and the supplement's newline.
    aliases = {
        "period": "a. b",
        "exclamation point": "a! b",
        "semi colon": "a; b",
        "open parenthesis": "a (b",
        "open paren": "a (b",
        "close parenthesis": "a) b",
        "close paren": "a) b",
        "begin quote": 'a "b',
        "end quote": 'a" b',
        "unquote": 'a" b',
        "line break": "a\nb",
        "newline": "a\nb",
    }
    for phrase, expected in aliases.items():
        assert written(f"a {phrase} b") == expected, phrase
    # A word is whole and case does not matter; a word that only contains the command word stays
    assert written("A Comma B") == "A, B"
    assert written("commas are") == "commas are"
    assert written("periods are") == "periods are"
    # The literal word becomes the mark too: there is no context rule, as the research accepts
    assert written("the comma is missing") == "the, is missing"


def test_the_loretoparisi_unigram_regression_stays_dead_acc_text_85_punctwords():
    def written(spoken):
        return "".join(piece for piece, _ in pieces(tokens(spoken))).strip(" ")

    # The old data read every contiguous run of a row's words, so these ordinary words became
    # marks. None is a phrase of the hex table, so each stays the word it is.
    for word in ("full", "new", "line", "point", "question", "quote", "double", "end", "stop", "marks", "hyphen"):
        assert written(f"a {word} b") == f"a {word} b", word


def test_an_ambiguous_or_unlisted_spoken_form_stays_a_word_acc_text_85_punctwords():
    def written(spoken):
        return "".join(piece for piece, _ in pieces(tokens(spoken))).strip(" ")

    # A form the data names under more than one mark is ambiguous and dropped; hex names none, so
    # these strings of the old data are ordinary words.
    for phrase in ("bracket", "brackets", "square bracket", "paren", "parenthesis", "open", "close", "mark"):
        assert written(f"a {phrase} b") == f"a {phrase} b", phrase
    # The old opening and closing words are gone with their data: only the hex kinds decide.
    for phrase in ("left parenthesis", "right parenthesis"):
        assert written(f"a {phrase} b") == f"a {phrase} b", phrase
    # A form the data does not carry, and a mark this extension does not promise, stay words.
    for phrase in ("fullstop", "dot dot dot", "ellipsis", "hashtag", "hyphen"):
        assert written(f"a {phrase} b") == f"a {phrase} b", phrase


def test_a_spoken_mark_joins_the_word_on_its_side_acc_text_85_punctwords():
    def written(spoken):
        return "".join(piece for piece, _ in pieces(tokens(spoken))).strip(" ")

    # An opening mark joins the word after it and a closing mark the word before it
    assert written("open bracket hello close bracket") == "(hello)"
    assert written("open quote hello close quote") == '"hello"'
    assert written("open bracket close bracket") == "()"
    # A phrase that begins with close or end closes, and one that begins with begin opens
    assert written("open parenthesis hello close parenthesis") == "(hello)"
    assert written("begin quote hello end quote") == '"hello"'
    # A dash keeps one space on each side
    assert written("hello dash world") == "hello – world"
    # A newline attaches after the word before it, and the word after it starts at column 0
    assert written("hello new line world") == "hello\nworld"
    assert written("hello newline world") == "hello\nworld"
    # A model mark beside a spoken one at the same boundary goes, whatever its kind; a different one stays
    assert written("a comma, b") == "a, b"
    assert written("a , comma b") == "a, b"
    assert written("a period. b") == "a. b"
    assert written("a comma. b") == "a, b"
    # The model's own marks do not collapse with each other
    assert written("a . . . b") == "a... b"


async def test_a_spoken_mark_between_two_words_is_written_as_its_mark_while_the_dictation_runs_acc_text_85_punctwords(
    monkeypatch,
):
    monkeypatch.setattr(Model, "_decode", hears_named(["hello", "comma", "world"]))

    # hello, comma, world, then a pause that makes the words final
    events = await dictate(said(*[1000] * 3, *[2000] * 3, *[3000] * 3, *[0] * 30), Model(MODELS[0]))

    assert joined(final(events)) == "hello, world."
    # The spoken word is never written as a word
    assert all("comma" not in text for _, text in final(events))


async def test_a_two_word_spoken_mark_joins_when_its_words_become_final_apart_acc_text_85_punctwords(monkeypatch):
    monkeypatch.setattr(Model, "_decode", hears_named(["hello", "full", "stop"]))

    # hello, full, a 3 s pause that makes "full" final on its own, then stop
    events = await dictate(
        said(*[1000] * 3, *[2000] * 3, *[0] * 30, *[3000] * 3, *[0] * 30), Model(MODELS[0])
    )

    assert joined(final(events)) == "hello."
    assert all("full" not in text and "stop" not in text for _, text in final(events))


async def test_a_two_word_opening_mark_joins_when_its_words_become_final_apart_acc_text_85_punctwords(monkeypatch):
    monkeypatch.setattr(Model, "_decode", hears_named(["open", "bracket", "hello"]))

    # open, a 3 s pause that makes it final on its own, then bracket hello
    events = await dictate(
        said(*[1000] * 3, *[0] * 30, *[2000] * 3, *[3000] * 3, *[0] * 30), Model(MODELS[0])
    )

    assert joined(final(events)) == "(hello."
    assert all("open" not in text and "bracket" not in text for _, text in final(events))


async def test_a_three_word_square_bracket_phrase_is_written_literally_acc_text_85_punctwords(monkeypatch):
    monkeypatch.setattr(Model, "_decode", hears_named(["open", "square", "bracket", "hello"]))

    # open square, a 2.3 s pause that makes them final apart, then bracket hello: every word is written as spoken,
    # since the phrase is not a spoken mark and the pause does not lose the words after it
    events = await dictate(
        said(*[1000] * 3, *[2000] * 3, *[0] * 23, *[3000] * 3, *[4000] * 3, *[0] * 30), Model(MODELS[0])
    )

    assert joined(final(events)) == "open square bracket hello."

    # The same phrase without the pause: its three words stay words
    events = await dictate(said(*[1000] * 3, *[2000] * 3, *[3000] * 3, *[0] * 30), Model(MODELS[0]))

    assert joined(final(events)) == "open square bracket."


async def test_a_spoken_phrase_the_data_does_not_carry_stays_a_word_acc_text_85_punctwords(monkeypatch):
    monkeypatch.setattr(Model, "_decode", hears_named(["hello", "fullstop", "world"]))

    # "fullstop" is not a form in the data; it stays a word, also when a pause makes it final on its own
    events = await dictate(
        said(*[1000] * 3, *[2000] * 3, *[0] * 30, *[3000] * 3, *[0] * 30), Model(MODELS[0])
    )

    assert joined(final(events)) == "hello fullstop world."


async def test_an_opening_mark_waits_for_the_word_it_opens_acc_text_85_punctwords(monkeypatch):
    monkeypatch.setattr(Model, "_decode", hears_named(["open", "bracket", "hello"]))

    # open bracket, a 3 s pause that makes the mark final on its own, then the word it opens
    events = await dictate(
        said(*[1000] * 3, *[2000] * 3, *[0] * 30, *[3000] * 3, *[0] * 30), Model(MODELS[0])
    )

    assert joined(final(events)) == "(hello."


async def test_a_mark_before_a_held_word_is_written_once_def_text_12_repeatmark_acc_text_85_punctwords(monkeypatch):
    assert 3 * SIZE < NEAR < 4 * SIZE
    written = []
    # A spoken new line and a comma the model writes, each 300 ms after the start of "it" and 400 ms or more before
    # "open", with a pause of 2.5 s in which "open" waits for "bracket"
    for mark, between in (["new", "line"], [*word(3), *word(4)]), ([","], word(3, 4)):
        monkeypatch.setattr(Model, "_decode", hears_named(["do", "it", *mark, "open", "bracket", "x"]))
        n = 3 + len(mark)  # the level of "open"
        pcm = said(*word(1, 4), *word(2), *between, *word(n, 4), *[0] * 25, *word(n + 1, 4), *word(n + 2, 4), *[0] * 15)
        written.append(joined(final(await dictate(pcm, Model(MODELS[0])))))

    # The code that sent the mark and kept the word back found "it" near the mark and sent the mark at each decode;
    # the spoken opening mark takes the model comma's boundary when both are heard, so the comma goes
    assert written == ["do it\n(x.", "do it (x."]


async def test_a_mark_and_the_word_after_it_are_written_once_at_every_pause_def_text_12_repeatmark_acc_text_85_punctwords(
    monkeypatch,
):
    # "do it" or nothing, a mark, a word and what follows it are written as one conversion of all the words, at pauses
    # from none to 3 s before and after that word, with words closer than NEAR and further apart. "open" begins a
    # spoken phrase ("open bracket"), "run" begins none.
    # The stand-in hears the same words at the same places in every decode. The test cannot show what Bark does: a
    # word or a mark that changes, moves or is lost between two decodes, and where Bark places its marks.
    marks = ["new", "line"], ["comma"], [","], ["dash"], ["open", "bracket"]
    assert 3 * SIZE < NEAR < 5 * SIZE
    pauses = 0, 20, 30
    wrong = []
    count = 0
    for lead, size, mark, held, after in itertools.product(
        ([], ["do", "it"]), (3, 5), marks, ("open", "run"), (["bracket", "x"], ["x"], [])
    ):
        heard = [*lead, *mark, held, *after]
        whole = "".join(text for text, _ in pieces([(name if name in MARKS else f"▁{name}", 0) for name in heard]))
        monkeypatch.setattr(Model, "_decode", hears_named(heard))
        spoken = [word(n, size) for n in range(1, len(heard) + 1)]
        place = len(lead) + len(mark)  # of the word after the mark
        for before, behind in itertools.product(pauses, pauses):
            levels = [*spoken[:place], [0] * before, spoken[place], [0] * behind, *spoken[place + 1 :]]
            pcm = said(*sum(levels, []))
            frames = final(await dictate(pcm, Model(MODELS[0])))
            count += 1
            # Until the stop every final text ends at a word, a dash or a whole spoken mark, so no cut falls inside one
            ends = all(text[-1].isalnum() or text[-1] in "–" + MARKS for read, text in frames if read <= len(pcm) // CHUNK)
            if joined(frames) != end_mark(whole.strip(" ")) or not ends:
                wrong.append(f"{heard}, {size} chunks a word, pauses {before} and {behind}: {frames}, not {whole!r}")
    assert count and not wrong, f"{len(wrong)} of {count} dictations differ: " + "; ".join(wrong[:5])


async def test_a_held_word_a_decode_loses_is_written_once_with_its_mark_def_text_12_repeatmark_acc_text_85_punctwords(
    monkeypatch,
):
    # After "do it" and a mark, "open" waits in a pause of 3 s; the decodes from 2.5 s after its start do not hear it,
    # or only those of the next 300 ms do not. They still hear the mark, which starts less than NEAR before "open",
    # but for the new line.
    marks = ([], "do it "), ([","], "do it, "), (["comma"], "do it, "), (["dash"], "do it – "), (["new", "line"], "do it\n")
    for mark, text in marks:
        heard = hears_named(["do", "it", *mark, "open", "bracket", "x"])
        n = 3 + len(mark)  # the level of "open"
        before = [*word(1, 4), *word(2), *(level for k in range(3, n) for level in word(k))]
        pcm = said(*before, *word(n, 4), *[0] * 30, *word(n + 1, 4), *word(n + 2, 4), *[0] * 6)
        for end, phrase in (len(pcm), "open bracket x"), (len(before) + 28, "(x"):

            def lost(self, audio, first=len(before) + 25, end=end, heard=heard):
                late = first <= audio.size // SIZE <= end
                return [token for token in heard(self, audio) if not (late and token[0] == "▁open")]

            monkeypatch.setattr(Model, "_decode", lost)
            # When the phrase is heard whole, its opening mark takes the boundary of the model comma before it
            want = "do it " if mark == [","] and phrase == "(x" else text
            assert joined(final(await dictate(pcm, Model(MODELS[0])))) == want + end_mark(phrase)

    # A decode each 500 ms, as when one takes that long, and 8 s of words: "a" goes out in the decode that holds "open",
    # so the next decode cuts the audio, and the place of "open" moves with it. Every decode hears "open".
    monkeypatch.setattr("jupyterlab_dictation_extension.transcriber.STEP", 5)
    names = [f"w{n}" for n in range(1, 8)] + ["a", "open", "bracket", "x"]
    monkeypatch.setattr(Model, "_decode", hears_named(names))
    levels = [word(n % 7 + 1, 5) for n in range(16)] + [word(8), word(9, 4), [0] * 30, word(10, 4), word(11, 4)]
    for shift in range(5):  # the decodes fall at each chunk of the words
        frames = final(await dictate(said(*[0] * shift, *sum(levels, [])), Model(MODELS[0])))
        assert joined(frames).endswith("w2 a (x."), frames


async def test_the_word_after_an_opening_mark_is_not_cut_short_def_text_14_openword_acc_text_85_punctwords(monkeypatch):
    cases = {
        "print open bracket wonderful close bracket now": "print (wonderful) now",
        "say open quote wonderful close quote now": 'say "wonderful" now',
        "print open bracket close bracket now": "print () now",
    }
    wrong = []
    # 300 to 500 ms a word, with no pause or a pause of 0.5 s or 1.5 s after the opening mark
    for (text, written), size, pause in itertools.product(cases.items(), (3, 4, 5), (0, 5, 15)):
        whole = hears_named(text.split())

        def part(self, audio, whole=whole, size=size):
            # The last word only as far as it has been spoken: its first letter, then the others evenly
            *found, (token, at) = whole(self, audio)
            chunks = min(size, (audio.size - at) // SIZE)
            return [*found, (token[: 2 + (len(token) - 2) * chunks // size], at)]

        levels = [word(n, size) for n in range(1, len(text.split()) + 1)]
        pcm = said(*sum([*levels[:3], [0] * pause, *levels[3:]], []))
        for how, decode in ("whole", whole), ("in part", part):
            monkeypatch.setattr(Model, "_decode", decode)
            got = joined(final(await dictate(pcm, Model(MODELS[0]))))
            if got != end_mark(written):
                wrong.append(f"heard {how}, {size} chunks a word, pause {pause}: {got!r}, not {written!r}")
    # The code that joined the word to the opening mark wrote "(close", or only the first letters of "wonderful"
    assert not wrong, f"{len(wrong)} dictations differ: " + "; ".join(wrong)


async def test_a_word_goes_out_once_the_speech_after_it_settles_it_acc_model_67_stream(monkeypatch):
    monkeypatch.setattr(Model, "_decode", hears)
    model = Model(MODELS[0])

    # Without a pause, a word goes out once SETTLE chunks of speech have followed its start.
    frames = final(await dictate(said(*word(1), *word(2), *word(3), *word(4), *word(5), *word(6)), model))
    assert frames[0][1] == "w1" and SETTLE <= frames[0][0] < SETTLE + STEP, frames
    assert joined(frames) == "w1 w2 w3 w4 w5 w6."
    # A pause does not count: a word before one goes out after LATEST chunks, before the pause ends.
    frames = final(await dictate(said(*word(1), *[0] * 40), model))
    assert frames[0][1] == "w1" and LATEST <= frames[0][0] < LATEST + STEP, frames


async def test_a_mark_waits_for_the_next_word_and_the_rest_comes_at_the_end_acc_model_67_stream_def_text_3_punct(
    monkeypatch,
):
    monkeypatch.setattr(Model, "_decode", hears)

    # While the pause runs, each decode ends w1 with a full stop; w2 makes it a comma.
    events = await dictate(said(*word(1), *[0] * 20, *word(2), *[0] * 8), Model(MODELS[0]))

    # w1 is final in the pause without a mark; its mark comes with w2, and the last mark at the end.
    assert [text for _, text in final(events)] == ["w1", ", w2."]


async def test_the_draft_holds_the_words_heard_and_not_final_yet_acc_text_70_draft(monkeypatch):
    monkeypatch.setattr(Model, "_decode", hears)

    events = await dictate(said(*word(1), *[0] * 20, *word(2), *[0] * 8), Model(MODELS[0]))

    drafts = [(count, text) for count, text, draft in events if draft]
    # A word shows once HEARD chunks have followed its start, not before: until then the audio may end inside it.
    assert [text for count, text in drafts if count < HEARD] == [""] * ((HEARD - 1) // STEP)
    # Each draft takes the place of the one before: the mark before a word shows with it, the mark after the last
    # word does not, and a word that is final leaves the draft.
    changes = [text for n, (_, text) in enumerate(drafts) if n == 0 or text != drafts[n - 1][1]]
    assert changes == ["", "w1", "", ", w2", ""]
    # A draft follows every decode, also the one that makes text final, and the last one is empty.
    for n, (count, text, draft) in enumerate(events):
        assert draft or events[n + 1] == (count, events[n + 1][1], True), events
    assert events[-1][1:] == ("", True)


async def test_a_long_pause_keeps_its_last_quiet_chunks_acc_model_67_stream(monkeypatch):
    heard = []

    def decode(self, audio):
        heard.append(np.round(audio[::SIZE] * 32768).astype(int))
        return hears(self, audio)

    monkeypatch.setattr(Model, "_decode", decode)

    # A 6 s pause; its last chunk holds a soft sound, under the gate.
    frames = final(await dictate(said(*word(1), *[0] * 59, 100, *word(2)), Model(MODELS[0])))

    def quiet_run(levels):  # the longest run of chunks under the gate
        runs = "".join("q" if level < GATE * 32768 else "s" for level in levels).split("s")
        return max(len(run) for run in runs)

    assert max(quiet_run(levels) for levels in heard) == QUIET
    assert 100 in heard[-1]  # the soft sound before the speech goes on is kept
    assert len(heard) <= (3 + QUIET + 3) // STEP + 1  # no decode while the pause outlasts QUIET
    assert joined(frames) == "w1, w2."


async def test_a_word_under_the_gate_before_a_pause_is_written_def_text_4_quiet_acc_text_70_draft(monkeypatch):
    heard = []

    def decode(self, audio):  # a stand-in that hears words a tenth as loud: w1 at level 100, under the gate
        heard.append(audio.size)
        return hears(self, audio * 10)

    monkeypatch.setattr(Model, "_decode", decode)
    assert 200 < GATE * 32768 <= 1000

    # A word over the gate, two under it that start 0.5 s and 1.1 s into the quiet chunks, a 4 s pause, the stop
    soft = said(*word(1), *[0] * 5, *[100] * 3, *[0] * 3, *[200] * 3, *[0] * 40)
    events = await dictate(soft, Model(MODELS[0]))
    assert joined(final(events)) == "w10, w1, w2."
    # Each word the draft showed is written; the code that cut the pause from its first quiet chunk showed w1 and
    # w2 and wrote neither, not at the stop either
    shown = {heard for _, _, draft in displays(events) for heard in draft.replace(",", "").split()}
    assert shown == {"w10", "w1", "w2"}
    # The pause begins after w2, which starts in chunk 14: no decode once QUIET chunks have followed, but the stop's
    assert len(heard) <= (15 + QUIET) // STEP + 1
    # The speech goes on after the pause
    assert joined(final(await dictate(soft + said(*word(2)), Model(MODELS[0])))) == "w10, w1, w2, w20."

    def dash(self, audio):  # the same stand-in, which hears w2 as a spoken dash: a dash counts as a word
        return [(token.replace("w2", "dash"), at) for token, at in decode(self, audio)]

    monkeypatch.setattr(Model, "_decode", dash)
    # The spoken dash takes the boundary: the model's comma before it and full stop after it go
    assert joined(final(await dictate(soft, Model(MODELS[0])))) == "w10, w1 –."

    def early(self, audio):  # a stand-in that hears each word start one chunk early, in the quiet chunk before it
        return [(token, at - SIZE) for token, at in hears(self, audio)]

    monkeypatch.setattr(Model, "_decode", early)
    # Speech follows each of these words, so none makes its first chunk speech: w1 goes out once SETTLE chunks over the
    # gate have followed it, the 4 quiet chunks among them not counted
    frames = final(await dictate(said(*[level for n in range(1, 8) for level in (0, *word(n))]), Model(MODELS[0])))
    assert frames[0] == (SETTLE + 4, "w1"), frames


async def test_audio_without_speech_is_not_decoded_acc_model_67_stream(monkeypatch):
    heard = []

    def decode(self, audio):
        heard.append(np.round(audio[::SIZE] * 32768).astype(int))
        return hears(self, audio)

    monkeypatch.setattr(Model, "_decode", decode)

    # 1 s of silence with a sound under the gate, then a word; in audio without speech Bark hears "Okay".
    frames = final(await dictate(said(*[0] * 9, 100, *word(1, 2 * STEP)), Model(MODELS[0])))

    assert all(levels.max() == 1000 for levels in heard) and len(heard) <= 3  # each decode hears the word
    assert joined(frames) == "w1."
    # A dictation stopped before any speech is not decoded either.
    heard.clear()
    assert await dictate(said(*[0] * 39, 100), Model(MODELS[0])) == [] and heard == []


async def test_the_quiet_audio_before_the_first_word_is_cut_def_text_5_firstword_acc_model_67_stream(monkeypatch):
    heard = []

    def decode(self, audio):
        heard.append(np.round(audio[::SIZE] * 32768).astype(int))
        return hears(self, audio)

    monkeypatch.setattr(Model, "_decode", decode)

    def lead(levels):  # the chunks a decode hears before the first word
        return int(np.argmax(levels >= 1000))

    # 2 s without speech, then six words; after such a lead Bark writes the first words in lower case
    frames = final(await dictate(said(*[0] * 20, *[level for n in range(1, 7) for level in word(n)]), Model(MODELS[0])))
    # The first decode hears the lead whole and leaves LEAD chunks of it to the later ones
    assert lead(heard[0]) == 20 and {lead(levels) for levels in heard[1:]} == {LEAD}, [lead(levels) for levels in heard]
    # w1 is final as early as without a lead: once SETTLE chunks of speech have followed its start
    assert frames[0][1] == "w1" and 20 + SETTLE <= frames[0][0] < 20 + SETTLE + STEP, frames
    assert joined(frames) == "w1 w2 w3 w4 w5 w6."

    def deaf(self, audio):  # the fourth decode does not hear w1: its first word is w2
        found = decode(self, audio)
        return found[1:] if len(heard) == 4 else found

    monkeypatch.setattr(Model, "_decode", deaf)
    heard.clear()
    # w1, 0.3 s without speech, then five words: the cut ends before the first chunk over the gate, so w1 stays
    spoken = said(*[0] * 20, *word(1), *[0] * 3, *[level for n in range(2, 7) for level in word(n)])
    assert joined(final(await dictate(spoken, Model(MODELS[0])))) == "w1, w2 w3 w4 w5 w6."
    assert all(lead(levels) == LEAD for levels in heard[1:])


async def test_the_audio_decoded_stays_bounded_acc_model_67_stream(monkeypatch):
    heard = []

    def decode(self, audio):
        heard.append(audio.size)
        return hears(self, audio)

    monkeypatch.setattr(Model, "_decode", decode)
    model = Model(MODELS[0])

    # 60 s of speech without a pause: CONTEXT before the last word sent and what is not sent yet.
    levels = [level for n in range(200) for level in word(n % 9 + 1)]
    frames = final(await dictate(said(*levels), model))
    assert joined(frames) == " ".join(f"w{n % 9 + 1}" for n in range(200)) + "."  # each word once, in order
    assert max(heard) <= CONTEXT + (SETTLE + 2 * STEP + 3) * SIZE
    # 40 s of loud noise with no word in it: LONGEST at most.
    heard.clear()
    assert final(await dictate(said(*[500] * 400), model)) == []
    assert max(heard) == LONGEST


async def test_a_word_after_a_pause_keeps_the_audio_its_mark_is_decided_on_acc_model_67_stream_def_text_3_punct(
    monkeypatch,
):
    heard = []

    def decode(self, audio):
        heard.append(audio.size)
        return hears(self, audio)

    monkeypatch.setattr(Model, "_decode", decode)
    # 6 s of words, a 2.5 s pause, three words, and the quiet after them: the word after the pause is final by
    # LATEST 10.8 s in, so its decode holds the start of the dictation and must not lose it to a shorter cap.
    spoken = said(
        *[level for n in range(20) for level in word(n % 9 + 1)],
        *[0] * 25,
        *[level for n in range(1, 4) for level in word(n)],
        *[0] * 25,
    )
    frames = final(await dictate(spoken, Model(MODELS[0])))
    assert joined(frames) == ", ".join([" ".join(f"w{n % 9 + 1}" for n in range(20)), "w1 w2 w3."])
    assert max(heard) == 108 * SIZE  # the decode that sends w1 after the pause hears the audio from sample 0


async def test_text_goes_on_after_the_last_word_sent_acc_model_67_stream(monkeypatch):
    # w1 0.5 s, w2 0.4 s from chunk 5, then 0.5 s words; the decodes after the one that sends w2 hear it otherwise.
    spoken = said(*word(1, 5), *word(2, 4), *word(3, 5), *word(4, 5), *word(5, 5), *word(6, 5), *word(7, 5))
    model = Model(MODELS[0])
    sent = -(-(5 + SETTLE) // STEP) * STEP  # the chunks heard by the decode that sends w2

    def reheard(self, audio):  # later decodes hear w2 as x2, a frame later
        found = hears(self, audio)
        late = audio.size > sent * SIZE
        return [("▁x2", at + FRAME) if late and token == "▁w2" else (token, at) for token, at in found]

    monkeypatch.setattr(Model, "_decode", reheard)
    assert joined(final(await dictate(spoken, model))) == "w1 w2 w3 w4 w5 w6 w7."  # x2 stands for w2: not sent again

    def lost(self, audio):  # later decodes lose w2; w3 is the nearest word, yet further than a word moves
        late = audio.size > sent * SIZE
        return [(token, at) for token, at in hears(self, audio) if not (late and token == "▁w2")]

    monkeypatch.setattr(Model, "_decode", lost)
    assert joined(final(await dictate(spoken, model))) == "w1 w2 w3 w4 w5 w6 w7."  # nothing lost, nothing sent twice


def marked(text):
    """Each word of text in lower case, with whether it starts with a capital and the mark after it."""
    found = re.findall(r"([A-Za-z']+)([.,?!:;]?)", text.replace("Mr.", "Mister"))
    return [(word.lower(), word[0].isupper(), mark) for word, mark in found]


async def test_punctuation_and_capitals_come_from_the_speech_on_both_sides_acc_model_67_stream_def_text_3_punct(
    bark_cache,
):
    with wave.open(str(FIXTURE)) as clip:
        samples = np.frombuffer(clip.readframes(clip.getnframes()), np.int16)
    loud = np.flatnonzero(np.abs(samples) >= GATE * 32768)
    said, again = samples[: loud[-1]], samples[loud[0] :]  # without the silence after the speech, and before it
    # The sentence with 400 ms of its quiet before it and 100 ms after it, so the first offset cuts no speech, and
    # again with 100 ms on each side
    opening = samples[loud[0] - 4 * SIZE : loud[-1] + SIZE]
    speech = opening[3 * SIZE :]
    pause = np.zeros(11200, np.int16)  # 700 ms, a breath
    rng = np.random.default_rng(7)

    def hiss(seconds, level):
        """White noise at level dBFS, under the gate: what a microphone gives in a pause."""
        return (rng.standard_normal(seconds * 16000) * 10 ** (level / 20) * 32768).astype(np.int16)

    # The quietest 20 ms between "apostle" and "of" and between "glad" and "to", and the gap before "gospel"
    first, second, third = 31360, 64640, 77920
    streams = [
        np.concatenate(  # breath pauses inside the sentence; the last before its last word
            [samples[:first], pause, samples[first:second], pause, samples[second:third], pause, samples[third:]]
        ),
        np.concatenate([said, np.zeros(16000, np.int16), again]),  # a sentence end at a 1 s pause
        np.concatenate([opening, hiss(3, -46), speech]),  # a sentence end at a 3 s pause that holds noise
        np.concatenate([opening, hiss(6, -60), speech]),  # and at a 6 s pause with softer noise
    ]
    # Each stream at 6 offsets: its start cut by 0.3 to 2.3 s in steps of 0.4 s, so the decodes fall at other places in
    # the speech; the code that cut the speech into stretches lost the sentence end at 1.9 s and 2.3 s, and the decoder
    # whose skips passed the frame with the full stop lost it at the pauses with noise
    dictations = [stream[offset * SIZE :].tobytes() for stream in streams for offset in range(3, 24, 4)]
    model = Model(MODELS[0])
    await model.initialise(lambda frame: None, threading.Event())

    async def check(worker, share):
        """The uncut decode and the dictation of each stream this worker takes, with the words heard alike."""
        found = []
        for pcm in share:
            uncut = "".join(piece for piece, _ in pieces(await worker.transcribe(pcm, "en"))).strip()
            got = joined(final(await dictate(pcm, worker)))
            expected, have = marked(uncut), marked(got)
            blocks = difflib.SequenceMatcher(None, [w for w, _, _ in expected], [w for w, _, _ in have]).get_matching_blocks()
            # The first two words, cut by the offset, may be heard otherwise
            same = [(expected[i + k], have[j + k]) for i, j, n in blocks for k in range(n) if i + k >= 2]
            found.append((uncut, got, len(expected), same))
        return found

    # Six workers on the one loaded model decode six dictations at a time.
    workers = [Model(MODELS[0]) for _ in range(6)]
    for worker in workers:
        worker.sessions = model.sessions
    results = await asyncio.gather(*(check(worker, dictations[n::6]) for n, worker in enumerate(workers)))

    for share in results:
        for stream, (uncut, got, count, same) in enumerate(share):  # a worker's share holds each stream once, in order
            assert len(same) >= count - 3, (uncut, got)  # a word may be heard otherwise
            # Every word heard alike has the capital and the mark of the uncut decode: none added, none lost.
            assert all(want == have for want, have in same), (uncut, got)
            assert stream == 0 or "gospel. M" in got, got  # the sentence end at a pause has its full stop


async def test_a_breath_pause_keeps_its_clause_running_def_text_3_punct(bark_cache):
    with wave.open(str(FIXTURE)) as clip:
        samples = np.frombuffer(clip.readframes(clip.getnframes()), np.int16)
    pause = np.zeros(40000, np.int16)  # 2.5 s of zeros, the pause the defect measured
    # The one sentence with a pause after "apostle", "classes" and "glad", the quietest point between each pair
    pcm = np.concatenate(
        [samples[:31200], pause, samples[31200:51840], pause, samples[51840:64640], pause, samples[64640:]]
    ).tobytes()
    model = Model(MODELS[0])
    await model.initialise(lambda frame: None, threading.Event())

    got = joined(final(await dictate(pcm, model)))

    # The sentence stays one: no full stop, question mark or exclamation mark inside it
    assert not re.search(r"[.?!]", got.rstrip(".")), got
    # The words after the pauses keep the comma the speech gives them and the model's lower case; the code before
    # wrote "classes. And" from a decode whose start the length cut had moved into the quiet lead
    assert "apostle of the middle" in got and "classes, and" in got and "glad to welcome" in got, got


async def test_the_first_words_after_a_quiet_lead_have_the_capital_of_the_uncut_decode_def_text_5_firstword(bark_cache):
    with wave.open(str(FIXTURE)) as clip:
        samples = np.frombuffer(clip.readframes(clip.getnframes()), np.int16)
    loud = np.flatnonzero(np.abs(samples) >= GATE * 32768)
    speech = samples[loud[0] - SIZE : loud[-1] + SIZE]
    hiss = (np.random.default_rng(7).standard_normal(32000) * 10 ** (-60 / 20) * 32768).astype(np.int16)
    # A dictation starts without speech, as after the click on the button: 2 s, 2.08 s or 1.04 s of zeros, or 2 s of
    # noise at -60 dBFS; the code that kept such a lead wrote "mister Quilter" or "mister quilter"
    leads = [np.zeros(32000, np.int16), np.zeros(33280, np.int16), np.zeros(16640, np.int16), hiss]
    dictations = [np.concatenate([lead, speech, np.zeros(16000, np.int16)]).tobytes() for lead in leads]
    model = Model(MODELS[0])
    await model.initialise(lambda frame: None, threading.Event())

    async def check(worker, pcm):
        uncut = "".join(piece for piece, _ in pieces(await worker.transcribe(pcm, "en"))).strip()
        return uncut, joined(final(await dictate(pcm, worker)))

    workers = [Model(MODELS[0]) for _ in dictations]
    for worker in workers:
        worker.sessions = model.sessions
    for uncut, got in await asyncio.gather(*(check(worker, pcm) for worker, pcm in zip(workers, dictations))):
        assert words(got) == words(uncut), (uncut, got)  # the cut of the lead takes no word
        # The first two words have the capital of the uncut decode and no mark that it has not ("mister. Quilter")
        assert marked(got)[:2] == marked(uncut)[:2] == [("mister", True, ""), ("quilter", True, "")], (uncut, got)


async def test_words_under_the_gate_before_a_pause_are_written_def_text_4_quiet_acc_text_70_draft(bark_cache):
    with wave.open(str(FIXTURE)) as clip:
        samples = np.frombuffer(clip.readframes(clip.getnframes()), np.int16)
    loud = np.flatnonzero(np.abs(samples) >= GATE * 32768)
    speech = samples[loud[0] - SIZE : loud[-1] + SIZE]
    cut = 64640 - (loud[0] - SIZE)  # the quietest 20 ms between "glad" and "to"
    # The sentence with "to welcome his gospel" 25 dB lower: every chunk of them is under the gate
    soft = np.concatenate([speech[:cut], (speech[cut:] * 10 ** (-25 / 20)).astype(np.int16)])
    tail = soft[-(-cut // SIZE) * SIZE :].astype(np.float32) / 32768
    assert max(np.sqrt(np.mean(tail[n : n + SIZE] ** 2)) for n in range(0, tail.size, SIZE)) < GATE
    hiss = (np.random.default_rng(7).standard_normal(48000) * 10 ** (-60 / 20) * 32768).astype(np.int16)
    # A 3 s pause that holds noise at -60 dBFS, then the stop, or the sentence again and the stop
    dictations = [np.concatenate([soft, hiss]).tobytes(), np.concatenate([soft, hiss, speech]).tobytes()]
    model = Model(MODELS[0])
    await model.initialise(lambda frame: None, threading.Event())

    async def check(worker, pcm):
        uncut = "".join(piece for piece, _ in pieces(await worker.transcribe(pcm, "en"))).strip()
        return uncut, await dictate(pcm, worker)

    workers = [Model(MODELS[0]) for _ in dictations]
    for worker in workers:
        worker.sessions = model.sessions
    for uncut, events in await asyncio.gather(*(check(worker, pcm) for worker, pcm in zip(workers, dictations))):
        got = joined(final(events))
        whole = words(got)
        # Every word of the uncut decode is written; the code that cut the pause from its first quiet chunk lost
        # "his gospel"
        assert whole == words(uncut) and whole[13:17] == ["to", "welcome", "his", "gospel"], (uncut, got)
        # and each of the four showed as the draft at its place before it was final
        drafted = {
            (len(words(written)) + n, heard)
            for _, written, draft in displays(events)
            for n, heard in enumerate(words(draft))
        }
        assert drafted >= set(enumerate(whole[13:17], 13)), events
    assert "gospel. M" in got, got  # the sentence end at the pause has its full stop


async def test_a_dictation_shows_its_words_as_the_draft_before_they_are_final_acc_text_70_draft(bark_cache):
    with wave.open(str(FIXTURE)) as clip:
        samples = np.frombuffer(clip.readframes(clip.getnframes()), np.int16)
    loud = np.flatnonzero(np.abs(samples) >= GATE * 32768)
    # The sentence, a 1 s pause, the sentence again
    pcm = np.concatenate([samples[: loud[-1]], np.zeros(16000, np.int16), samples[loud[0] :]]).tobytes()
    model = Model(MODELS[0])
    await model.initialise(lambda frame: None, threading.Event())

    events = await dictate(pcm, model)

    whole = words(joined(final(events)))  # the words of the final text
    drafted, other = set(), []
    for count, written, draft in displays(events):
        assert draft[-1:] not in tuple(MARKS), events  # the mark after the draft's last word waits, as in the final text
        place = len(words(written))  # the draft's words stand after the final text so far
        for n, heard in enumerate(words(draft)):
            if whole[place + n : place + n + 1] == [heard]:
                drafted.add(place + n)
            else:
                other.append((count, heard))
    # Each word shows as the draft before it is final; the last words become final at the stop.
    assert len(drafted) >= len(whole) - 3, (sorted(drafted), events)
    # A draft word may change before it is final (Mr, Mister); a word cut where the audio ends does not show.
    assert len(other) <= 3, other
    assert events[-1][1:] == ("", True)  # the last text takes its draft away


def nemotron():
    """The streaming entry of the model list."""
    return next(entry for entry in MODELS if entry.get("kind") == "streaming")


async def loaded_nemotron(nemotron_cache):
    """The real streaming model, initialised: the cache seeded or downloaded, loaded and self-tested."""
    model = NemotronModel(nemotron())
    await model.initialise(lambda frame: None, threading.Event())
    return model


async def test_nemotron_breath_pauses_leave_no_inner_stop_acc_model_69_nemotron(nemotron_cache):
    with wave.open(str(FIXTURE)) as clip:
        samples = np.frombuffer(clip.readframes(clip.getnframes()), np.int16)
    # 0.8 s of zeros at 2.0 s and 3.2 s: two breaths inside the sentence, one stream state across both
    pause = np.zeros(int(0.8 * 16000), np.int16)
    pcm = np.concatenate((samples[:32000], pause, samples[32000:51200], pause, samples[51200:]))
    pcm = pcm.tobytes()
    model = await loaded_nemotron(nemotron_cache)

    # The word starts of the whole decode, then the dictation of the same audio as parec reads it.
    starts = [max(0, at) for text, at in await model.transcribe(pcm, "en") if text.startswith("▁") and words(text)]
    assert len(starts) == len(words(REFERENCE))
    events = await dictate(pcm, model)
    heard = " ".join(text for _, text in final(events))

    assert words(heard) == words(REFERENCE), heard
    # The only sentence end is the full stop the extension writes at the stop; a breath is none.
    assert heard.endswith(".") and not set(heard[:-1]) & set("?!."), heard
    # Every word was sent within 3 s of the token that starts it: a pause adds no wait of its own.
    sent = ""
    first = {}
    for count, text in final(events):
        sent = f"{sent} {text}".strip()
        for k in range(len(words(sent))):
            first.setdefault(k, count)
    assert len(first) == len(starts), (first, starts)
    fed = max(first[k] / 10 - starts[k] / 16000 for k in range(len(starts)))
    assert fed <= 3, fed


async def test_nemotron_words_show_within_3_s_of_being_spoken_acc_model_69_nemotron(nemotron_cache, monkeypatch):
    with wave.open(str(FIXTURE)) as clip:
        samples = np.frombuffer(clip.readframes(clip.getnframes()), np.int16)
    loud = np.flatnonzero(np.abs(samples) >= GATE * 32768)
    # The fixture twice with the silence between the copies cut out: 10.7 s of audio, no pause in the speech.
    pcm = samples[: loud[-1]].tobytes() + samples[loud[0] :].tobytes()
    model = await loaded_nemotron(nemotron_cache)
    # Where each word starts, from the decode of the whole audio.
    starts = [(words(text)[0], max(0, at)) for text, at in pieces(await model.transcribe(pcm, "en")) if words(text)]

    took = []  # the seconds each feed of the dictation takes
    begin = model.start

    def start():
        state = begin()
        feed = state.feed

        def timed(pcm):
            began = time.perf_counter()
            found = feed(pcm)
            took.append(time.perf_counter() - began)
            return found

        state.feed = timed
        return state

    monkeypatch.setattr(model, "start", start)

    events = await dictate(pcm, model)

    assert final(events)[0][0] < len(pcm) // CHUNK  # final text came while the user still spoke
    # The chunks read when each word of the final text first shows; only the final frames are read, drafts ignored.
    first = {}
    shown = ""
    for count, text in final(events):
        shown = f"{shown} {text}".strip()
        for k in range(len(words(shown))):
            first.setdefault(k, count)
    assert len(first) == len(starts), (starts, events)
    # The seconds of audio fed after a word's start before the feed that shows it; a feed may still be running
    fed = max(count / 10 - starts[k][1] / 16000 for k, count in first.items())
    assert fed + 2 * statistics.median(took) <= 3, (fed, sorted(took))


async def test_nemotron_a_held_word_shows_as_the_draft_and_goes_final_in_a_pause_acc_model_69_nemotron(
    nemotron_cache, monkeypatch
):
    with wave.open(str(FIXTURE)) as clip:
        samples = np.frombuffer(clip.readframes(clip.getnframes()), np.int16)
    # 2.5 s of zeros at 2.0 s splits "apostle": its tokens come out before the pause, and the word waits
    pause = np.zeros(int(2.5 * 16000), np.int16)
    pcm = np.concatenate((samples[:32000], pause, samples[32000:])).tobytes()
    model = await loaded_nemotron(nemotron_cache)
    feeds = []  # the tokens each feed returns
    begin = model.start

    def start():
        state = begin()
        feed = state.feed

        def counted(pcm):
            found = feed(pcm)
            feeds.append(found)
            return found

        state.feed = counted
        return state

    monkeypatch.setattr(model, "start", start)
    stream = Spoken()
    stream.feed_data(pcm)
    stream.feed_eof()
    events = []  # (chunks read, text, whether a draft)
    await listen_stream(
        stream,
        model,
        lambda text: events.append((stream.count, text, False)),
        lambda text: events.append((stream.count, text, True)),
    )

    split = next(
        (i for i, found in enumerate(feeds) if any(text.lstrip("▁").startswith("ap") for text, _ in found)), None
    )
    token_start = next((at for found in feeds for text, at in found if text.lstrip("▁").startswith("ap")), None)
    drafted = next((count for count, text, draft in events if draft and "apost" in text), None)
    final = next((count for count, text, draft in events if not draft and "apost" in text), None)
    assert split is not None and token_start is not None and drafted is not None, (feeds, events)
    assert drafted == split + 1, (split, drafted)  # the feed after its token shows the split word as the draft
    assert final is not None and final - drafted <= 30, (drafted, final)  # and it goes final within 3 s
    assert final / 10 - token_start / 16000 <= 3, (token_start, final)  # 3 s from the token's own start
    assert words(" ".join(text for _, text, draft in events if not draft)) == words(REFERENCE)
    assert sum("apostle" in text for _, text, draft in events if not draft) == 1  # once, not resent


def test_the_unknown_token_is_not_written_acc_model_69_nemotron():
    class Meta:
        custom_metadata_map = {
            "window_size": "65",
            "chunk_shift": "56",
            "vocab_size": "1024",
            "cache_last_channel_dim1": "1",
            "cache_last_channel_dim2": "1",
            "cache_last_channel_dim3": "1",
            "cache_last_time_dim3": "1",
            "pred_hidden": "1",
        }

    class Encoder:
        def get_modelmeta(self):
            return Meta()

        def run(self, names, inputs):
            return [
                np.zeros((1, 1, 7), np.float32),
                np.array([7]),
                inputs["cache_last_channel"],
                inputs["cache_last_time"],
                np.array([0], np.int64),
            ]

    class Decoder:
        def run(self, names, inputs):
            zero = np.zeros((2, 1, 1), np.float32)
            return [np.zeros((1, 1, 1), np.float32), np.array([1]), zero, zero]

    class Joiner:
        def __init__(self, ids):
            self.ids = list(ids)

        def run(self, names, inputs):
            logits = np.zeros((1, 1, 1, 1025), np.float32)
            logits[0, 0, 0, self.ids.pop(0) if self.ids else 1024] = 1
            return [logits]

    vocabulary = ["<unk>", "▁word", "▁w2", "▁w3"] + ["x"] * 1020 + ["<blk>"]
    stream = NemotronStream((Encoder(), Decoder(), Joiner([0, 1, 1024]), vocabulary))

    found = stream.feed(b"\x00\x00" * 32000)

    # Token 0 (<unk>) went to the decoder but is no word; the word after it is written with the frame it starts at.
    assert found == [("▁word", 0)]
    assert stream.tokens == []  # the tokens went out with the feed


def stand_in_nemotron(ids=()):
    """Stand-in Nemotron sessions: the encoder records each length it runs with, and the joiner writes ids on a run
    whose length is below window_size - the valid length a finish window passes once the stream tracks the frames
    real audio made. A padded finish window matches no valid length and writes nothing, which is the defect."""

    class Meta:
        custom_metadata_map = {
            "window_size": "65",
            "chunk_shift": "56",
            "vocab_size": "1024",
            "cache_last_channel_dim1": "1",
            "cache_last_channel_dim2": "1",
            "cache_last_channel_dim3": "1",
            "cache_last_time_dim3": "1",
            "pred_hidden": "1",
        }

    record = SimpleNamespace(lengths=[], valid=False, ids=list(ids))

    class Encoder:
        def get_modelmeta(self):
            return Meta()

        def run(self, names, inputs):
            record.lengths.append(int(inputs["length"][0]))
            record.valid = record.lengths[-1] < 65
            return [
                np.zeros((1, 1, 7), np.float32),
                np.array([7]),
                inputs["cache_last_channel"],
                inputs["cache_last_time"],
                np.array([0], np.int64),
            ]

    class Decoder:
        def run(self, names, inputs):
            zero = np.zeros((2, 1, 1), np.float32)
            return [np.zeros((1, 1, 1), np.float32), np.array([1]), zero, zero]

    class Joiner:
        def run(self, names, inputs):
            logits = np.zeros((1, 1, 1, 1025), np.float32)
            logits[0, 0, 0, record.ids.pop(0) if record.valid and record.ids else 1024] = 1
            return [logits]

    vocabulary = ["x"] * 1025
    vocabulary[0] = "<unk>"
    vocabulary[1] = "▁hello"
    vocabulary[977] = "?"
    vocabulary[1024] = "<blk>"
    return (Encoder(), Decoder(), Joiner(), vocabulary), record


class StandIn:
    """A streaming model whose start() is a real NemotronStream over stand-in sessions, run inline as Model._run does."""

    streaming = True

    def __init__(self, sessions):
        self.sessions = sessions

    def start(self):
        return NemotronStream(self.sessions)

    async def _run(self, function, *args):
        return function(*args)


async def stand_in_dictation(sessions):
    """The final texts listen_stream sends for 1 s of stand-in speech and its finish."""
    sent = []
    await listen_stream(
        reader(said(*[1000] * 10)),
        StandIn(sessions),
        sent.append,
        lambda text: None,
    )
    return sent


def test_nemotron_finish_windows_pass_the_valid_length_def_text_19_endqmark():
    sessions, record = stand_in_nemotron()
    stream = NemotronStream(sessions)
    stream.feed(said(*[1000] * 10))  # 1 s of speech: one full window completes in the feed
    pending = len(stream.frames)  # the real mel frames the finish window holds
    assert record.lengths == [65]  # a feed window that completed keeps the padded window

    stream.finish()

    finish = record.lengths[1:]
    assert len(finish) == 1, record.lengths  # the windows the zeros alone fill are not run
    assert pending <= finish[0] <= pending + 13, finish  # pending real frames + N, N in 0..13
    assert finish[0] < 65, finish  # the valid length, not the padded window
    assert stream.frame == 14, stream.frame  # the 7 frames of the feed window and the 7 of the finish one


def test_a_finish_with_no_real_frames_runs_no_zero_only_encoder_window_def_text_19_endqmark():
    sessions, record = stand_in_nemotron()
    stream = NemotronStream(sessions)

    found = stream.finish()

    assert record.lengths == [], record.lengths  # the finish zeros alone make no window worth encoding
    assert found == []


async def test_a_question_that_ends_the_dictation_gets_a_question_mark():
    # No question clip ships under tests/data, the shipped LibriSpeech sample being a statement, so the stand-in's
    # joiner writes '?' only on a run at the valid finish length. The real owner-clip run is the workflow's RealRun phase.
    sessions, record = stand_in_nemotron([1, 977])  # ▁hello, then the model's '?'

    assert await stand_in_dictation(sessions) == ["hello?"]
    assert record.lengths[-1] < 65  # the finish window ran at the valid length, not the padded one


async def test_a_dictation_with_no_model_mark_still_ends_with_a_full_stop_acc_text_100_endqmark():
    # The stand-in writes the word but no mark even at the valid finish length: the end mark stays the fallback full stop.
    sessions, record = stand_in_nemotron([1])  # ▁hello only

    assert await stand_in_dictation(sessions) == ["hello."]
    assert record.lengths[-1] < 65  # the word came from the valid-length finish window


async def test_a_streamed_dictation_begins_after_a_renewal_of_its_model_acc_model_260_idle_load(monkeypatch):
    model = NemotronModel(MODELS[1])
    sessions, _ = stand_in_nemotron([1])
    monkeypatch.setattr(NemotronModel, "_load", lambda self: time.sleep(0.2) or sessions)
    renewal = asyncio.ensure_future(model.load())
    await asyncio.sleep(0.05)
    assert model.sessions is None  # the renewal runs

    sent = []
    await listen_stream(reader(said(*[1000] * 10)), model, sent.append, lambda text: None)

    assert sent == ["hello."]
    await renewal


async def test_a_held_word_after_a_spoken_mark_is_sent_once_acc_model_69_nemotron():
    class Scripted:
        """A streaming model that hears the given tokens, one feed each."""

        streaming = True

        def __init__(self, feeds):
            self.feeds = feeds

        def start(self):
            return SimpleNamespace(feed=lambda pcm: self.feeds.pop(0), finish=lambda: [])

        async def _run(self, function, *args):
            return function(*args)

    async def frames(feeds):
        sent = []
        model = Scripted(feeds)
        await listen_stream(reader(b"\x00\x00" * CHUNK), model, sent.append, lambda text: None)
        return sent

    # A spoken new line or opening quote gives the first word after it no leading space; the next feed
    # must not send the text before it again. The new line goes out with the word after it: final text
    # ends at a word.
    assert await frames(
        [
            [("▁hello", 0), ("▁new", 3200), ("▁line", 6400), ("▁world", 9600)],
            [("▁next", 12800)],
        ]
    ) == ["hello", "\nworld", "next."]
    assert await frames(
        [
            [("▁say", 0), ("▁open", 3200), ("▁quote", 6400), ("▁hello", 9600)],
            [("▁world", 12800)],
        ]
    ) == ["say", '"hello', "world."]
    # The plain feed stays byte-identical.
    assert await frames(
        [
            [("▁say", 0), ("▁hello", 3200)],
            [("▁world", 6400)],
        ]
    ) == ["say", "hello", "world."]
    # A token that alone is a filler may begin a word: it stays for the token after it.
    assert await frames([[("▁em", 0)], [("ail", 3200), ("▁world", 6400)]]) == ["email", "world."]


async def test_a_held_word_shows_as_the_draft_and_goes_final_in_a_pause_acc_model_69_nemotron():
    class Scripted:
        """A streaming model that hears the given tokens, one feed each, and counts the feeds."""

        streaming = True

        def __init__(self, feeds):
            self.feeds = feeds
            self.count = 0

        def start(self):
            def feed(pcm):
                self.count += 1
                return self.feeds.pop(0)

            return SimpleNamespace(feed=feed, finish=lambda: [])

        async def _run(self, function, *args):
            return function(*args)

    # One word, 4 s of silence with no new token, then the next word
    model = Scripted([[("▁hello", 0)]] + [[] for _ in range(40)] + [[("▁world", 32000)]])
    events = []  # (feeds so far, text, whether a draft)
    await listen_stream(
        reader(b"\x00" * (CHUNK * 42)),
        model,
        lambda text: events.append((model.count, text, False)),
        lambda text: events.append((model.count, text, True)),
    )

    drafts = [(count, text) for count, text, draft in events if draft]
    assert drafts[1] == (1, "hello")  # the feed after the word's token shows it as the draft
    sent = [(count, text) for count, text, draft in events if not draft]
    assert sent[0][1] == "hello"  # during the silence the word goes final,
    assert sent[0][0] <= 1 + 30  # within 3 s of its token,
    assert sent[0][0] < 42  # before the next token arrives
    # and it is sent once: the later token is neither a repeat of it nor lost
    assert [text for _, text in sent] == ["hello", "world."]


class Scripted:
    """A streaming model that hears the given tokens, one feed each."""

    streaming = True

    def __init__(self, feeds):
        self.feeds = feeds

    def start(self):
        return SimpleNamespace(feed=lambda pcm: self.feeds.pop(0), finish=lambda: [])

    async def _run(self, function, *args):
        return function(*args)


async def frames(feeds):
    """The final texts listen_stream sends when the model hears the feeds, one feed a chunk."""
    sent = []
    model = Scripted(feeds)
    await listen_stream(reader(b"\x00" * (CHUNK * len(feeds))), model, sent.append, lambda text: None)
    return sent


def test_a_standalone_boundary_token_at_the_front_is_dropped_acc_model_69_nemotron():
    # The model emits its boundary token '▁' alone (shipped vocabulary id 941). No token is then mark-only,
    # and the old search for the first mark-only token raised StopIteration, ending the dictation.
    assert without_leading_marks([("▁", 0)]) == []
    assert without_leading_marks([("▁", 0), ("▁hello", 3200)]) == [("▁hello", 3200)]
    assert without_leading_marks([(".", 0)]) == []


async def test_a_held_phrase_prefix_waits_for_its_deciding_word_acc_text_85_punctwords_acc_model_69_nemotron():
    # A two-word spoken mark's first word waits out a pause longer than HOLD: released as a word, its mark
    # could never be written, since final text is only appended. The whole-audio path holds it the same way.
    assert await frames(
        [[("▁say", 0), ("▁full", 3200)]] + [[] for _ in range(19)] + [[("▁stop", 6400), ("▁world", 9600)]]
    ) == ["say", ".", "world."]  # the mark goes once its phrase is whole; the word after it waits
    assert await frames(
        [[("▁say", 0), ("▁open", 3200)]] + [[] for _ in range(19)] + [[("▁quote", 6400), ("▁hello", 9600)]]
    ) == ["say", '"hello.']


def spaced(before, text):
    """The frame as the client writes it after the text before it: src/text.ts spaced()."""
    attaches = re.match(r'[\s.,?!:;)\]]|"(?=[\s.,?!:;)\]]|\Z)', text)
    return f" {text}" if re.search(r'[^\s(\[{"\']\Z|\w"\Z', before) and not attaches else text


def split_marks():
    """Every spoken mark between two words, as (the feeds of its tokens, the text of the tokens in one feed).

    The mark's words are one token each; also with its last word going on in one more token, which makes a
    longer word and no mark; with each of its words in turn in two tokens, cut after every letter but the last;
    and, for a mark of MARKS, with the model's own mark after the spoken one and before it. Every token list
    comes in every split into consecutive feeds, and each split again with a pause longer than HOLD before
    each feed that starts with a new word or a mark. A two-word mark comes a second time directly after a
    spoken opening mark, so the mark's first word has no leading space until the whole mark is heard; the
    opening mark's tokens come in the first feed.
    """
    for phrase, mark in PUNCTUATION.items():
        named = [f"▁{part}" for part in phrase]
        spellings = [named, named + ["er"]] + [
            named[:n] + [part[:cut], part[cut:]] + named[n + 1 :]
            for n, part in enumerate(named)
            for cut in range(2, len(part))
        ]
        if mark in MARKS:
            spellings += [named + [mark], [mark] + named]
        for lead in [["▁say"], ["▁say", "▁open", "▁paren"]] if named[1:] else [["▁say"]]:
            for spelling in spellings:
                heard = [(token, 3200 * n) for n, token in enumerate([*lead, *spelling, "▁world"])]
                whole = "".join(text for text, _ in pieces(heard)).strip(" ")
                rest = heard[len(lead) :]
                for cuts in range(2 ** len(rest)):
                    feeds = [heard[: len(lead)]]
                    for n, token in enumerate(rest):
                        if cuts >> n & 1:
                            feeds.append([token])
                        else:
                            feeds[-1].append(token)
                    yield feeds, whole
                    for n in range(1, len(feeds)):
                        if feeds[n][0][0].startswith("▁") or feeds[n][0][0] in MARKS:
                            yield feeds[:n] + [[] for _ in range(HOLD + 1)] + feeds[n:], whole


async def test_a_spoken_mark_is_written_alike_however_its_tokens_are_fed_def_text_9_split_acc_text_85_punctwords_acc_model_69_nemotron():
    # A token is never revised, but a later one changes what the tokens before it say: the stream sends
    # only what no later token changes, so a feed boundary inside a word leaves its text unchanged.
    wrong = []
    count = 0
    for feeds, whole in split_marks():
        count += 1
        text = ""
        for frame in await frames(list(feeds)):
            text += spaced(text, frame)
        want = end_mark(whole)
        if text != want:
            wrong.append(f"{[' '.join(token for token, _ in feed) for feed in feeds]} gives {text!r}, not {want!r}")
    assert count and not wrong, f"{len(wrong)} of {count} streams differ: " + "; ".join(wrong[:5])


def random_streams():
    """Seeded random token lists, as (the feeds of their tokens, the text of the tokens in one feed).

    The tokens are of every kind pieces() reads past a token: words in one token or two, a token that goes
    on with the token before it, spoken marks and opening marks with their words in one token or two, a word
    that begins a spoken phrase followed by any word ('full moon', 'open door'), fillers, words whose first
    token alone is a filler ('em ail') and marks the model writes. Each list comes in a random split into
    feeds three ways: consecutive feeds, short runs of empty feeds between them, and a pause longer than HOLD
    before feeds that start with a new word or a mark.
    """
    rng = random.Random("stream-commit")
    opening = [phrase for phrase in PUNCTUATION if phrase[0] in OPENING]

    def word(text):
        """A word as one token, or as two cut at a random letter."""
        if len(text) > 1 and rng.random() < 0.5:
            cut = rng.randrange(1, len(text))
            return [f"▁{text[:cut]}", text[cut:]]
        return [f"▁{text}"]

    kinds = [
        lambda: word(rng.choice(["hello", "world", "table", "water", "seven", "marker"])),
        lambda: [token for part in rng.choice(list(PUNCTUATION)) for token in word(part)],
        lambda: [token for part in rng.choice(opening) for token in word(part)],
        lambda: word(rng.choice(sorted(PREFIXES))),
        lambda: [rng.choice(["er", "s", "ing"])],
        lambda: [rng.choice('.,?!:"')],
        lambda: rng.choice([["▁um"], ["▁uh", ","], ["▁em"]]),
        lambda: rng.choice([["▁em", "ail"], ["▁um", "p", "ire"]]),
    ]
    for _ in range(1000):
        heard = [token for _ in range(rng.randint(3, 7)) for token in rng.choice(kinds)()]
        heard = [(token, 1600 * n) for n, token in enumerate(heard)]
        whole = "".join(text for text, _ in pieces(heard)).strip(" ")
        feeds = [[heard[0]]]
        for token in heard[1:]:
            if rng.random() < 0.5:
                feeds.append([token])
            else:
                feeds[-1].append(token)
        yield feeds, whole
        yield [step for feed in feeds for step in [[] for _ in range(rng.randint(0, 5))] + [feed]], whole
        paused = [feeds[0]]
        for feed in feeds[1:]:
            if (feed[0][0].startswith("▁") or feed[0][0] in MARKS) and rng.random() < 0.6:
                paused += [[] for _ in range(HOLD + 1 + rng.randint(0, 6))]
            paused.append(feed)
        yield paused, whole


async def test_random_token_streams_are_written_alike_however_they_are_fed_def_text_9_split_def_text_10_fillertoken_acc_model_69_nemotron():
    # A cut after a word that begins no spoken phrase ends every phrase only while no phrase has more than two words
    assert max(len(phrase) for phrase in PUNCTUATION) == 2
    wrong = []
    count = 0
    for feeds, whole in random_streams():
        count += 1
        text = ""
        for frame in await frames(list(feeds)):
            text += spaced(text, frame)
        # As above, a feed boundary inside a word leaves the text unchanged
        want = whole.replace(" ", "")
        # Without spaces: the client gives each frame its space (src/text.ts spaced()) and cannot tell an
        # opening quote from a closing one; the class test pins the spaces of every spoken mark
        if text.replace(" ", "") != end_mark(want):
            wrong.append(f"{[' '.join(token for token, _ in feed) for feed in feeds]} gives {text!r}, not {want!r}")
    assert count and not wrong, f"{len(wrong)} of {count} streams differ: " + "; ".join(wrong[:5])


async def test_nemotron_buffers_stay_bounded_acc_model_69_nemotron(nemotron_cache):
    model = await loaded_nemotron(nemotron_cache)
    state = model.start()

    # 30 s of audio fed as parec reads it: the samples before the next mel frame and the frames before the
    # next encoder window go, and the tokens of a feed go out with it.
    for _ in range(300):
        state.feed(b"\x00\x00" * (CHUNK // 2))
        assert len(state.frames) < state.window
        assert len(state.mel.signal) <= MEL_WIN
        assert state.tokens == []


async def test_a_spoken_mark_is_written_at_once(monkeypatch):
    # "hello", then the spoken phrase "question mark", then 2 s of silence: 3 chunks a word.
    monkeypatch.setattr(Model, "_decode", hears_named(["hello", "question", "mark"]))
    events = await dictate(said(*word(1), *word(2), *word(3), *[0] * 20), Model(MODELS[0]))

    # The phrase's last word is stable 2.2 s after its start: hello goes out at the 22nd chunk and the mark
    # at the 28th, before the stop, joining to "hello?".
    wrong = [] if final(events) == [(22, "hello"), (28, "?")] else [f"listen(): {final(events)}"]

    # The streaming path sends the mark at the HOLD feed, before the finish.
    class Counted(Scripted):
        def __init__(self, feeds):
            super().__init__(feeds)
            self.count = 0

        def start(self):
            state = super().start()
            feed = state.feed

            def counted(pcm):
                self.count += 1
                return feed(pcm)

            state.feed = counted
            return state

    feeds = [[("▁hello", 0), ("▁question", 3200), ("▁mark", 6400)]] + [[] for _ in range(20)]
    model = Counted(feeds)
    sent = []
    await listen_stream(
        reader(b"\x00" * (CHUNK * len(feeds))),
        model,
        lambda text: sent.append((model.count, text)),
        lambda text: None,
    )
    if sent != [(1, "hello"), (19, "?")]:
        wrong.append(f"listen_stream(): {sent}")
    assert not wrong, "; ".join(wrong)


async def test_a_two_word_phrase_waits_for_its_last_word(monkeypatch):
    # "the question", 2 s of silence, then "marked the answer": a decode cut inside "marked" hears "mark",
    # which with "question" before it looks like the spoken phrase "question mark". The mark may go out only
    # once its last word is stable; reading the first word's sample instead sent "the?" and dropped "question".
    names = {1: "the", 2: "question", 4: "the", 5: "answer"}

    def decode(self, audio):
        level = np.round(audio[::SIZE] * 32768).astype(int)
        found = []
        for i, value in enumerate(level):
            if value >= 1000 and (i == 0 or value != level[i - 1]):
                if value // 1000 == 3:  # the audio cut inside "marked" has heard only its start
                    name = "mark" if level[-1] == value else "marked"
                else:
                    name = names[value // 1000]
                found.append((f"▁{name}", i * SIZE))
        return found

    monkeypatch.setattr(Model, "_decode", decode)
    events = await dictate(
        said(*word(1), *word(2), *[0] * 20, *word(3), *word(4), *word(5), *[0] * 20), Model(MODELS[0])
    )
    assert joined(final(events)) == "the question marked the answer."


async def test_a_model_mark_reaches_the_final_text(monkeypatch):
    # The decoder writes its own '?' after hello: the mark reaches the final text unchanged...
    monkeypatch.setattr(Model, "_decode", hears_named(["hello", "?"]))
    events = await dictate(said(*word(1), *word(2), *[0] * 20), Model(MODELS[0]))
    # ...and it keeps the model's timing: hello goes out in the silence, the trailing mark only at the stop.
    assert final(events) == [(22, "hello"), (27, "?")], final(events)
    assert joined(final(events)) == "hello?"

    # A model mark heard mid-dictation waits for the next word and goes out with it, never alone.
    monkeypatch.setattr(Model, "_decode", hears_named(["hello", "?", "world"]))
    events = await dictate(said(*word(1), *word(2), *word(3, 12), *[0] * 20), Model(MODELS[0]))
    assert final(events) == [(12, "hello"), (18, "? world"), (39, ".")], final(events)
    assert joined(final(events)) == "hello? world."


async def test_a_dictation_ends_with_a_full_stop(monkeypatch):
    # The model writes no mark after the last word: the extension writes the full stop when the dictation stops.
    monkeypatch.setattr(Model, "_decode", hears_named(["hello", "world"]))
    events = await dictate(said(*word(1), *word(2), *[0] * 20), Model(MODELS[0]))

    spoken = final(events)
    assert joined(spoken) == "hello world."
    # It comes at the stop: no final text before the last ends with a mark.
    assert all(not text.endswith(tuple(ENDS)) for _, text in spoken[:-1])

    # The streaming path writes it at its final send too.
    assert await frames([[("▁hello", 0)], [("▁world", 3200)]]) == ["hello", "world."]


async def test_a_model_question_mark_is_kept(monkeypatch):
    # A '?' the model wrote ends the final text: no full stop is added after it.
    monkeypatch.setattr(Model, "_decode", hears_named(["hello", "?"]))
    events = await dictate(said(*word(1), *word(2), *[0] * 20), Model(MODELS[0]))

    assert joined(final(events)) == "hello?"

    # The streaming path keeps it too.
    assert await frames([[("▁hello", 0)], [("?", 3200)]]) == ["hello", "?"]


async def test_punctuation_off_writes_no_automatic_end_mark(monkeypatch):
    # Recognition off: no automatic full stop, while the spoken comma still stands.
    monkeypatch.setattr(Model, "_decode", hears_named(["hello", "world", "comma"]))
    events = []
    stream = Spoken()
    stream.feed_data(said(*word(1), *word(2), *word(3), *[0] * 20))
    stream.feed_eof()
    await listen(
        stream,
        Model(MODELS[0]),
        lambda text: events.append((0, text, False)),
        lambda text: None,
        "en",
        punctuation=False,
    )

    assert joined(final(events)) == "hello world,"

    # The streaming path writes no automatic mark either.
    sent = []
    await listen_stream(
        reader(b"\x00" * CHUNK),
        Scripted([[("▁hello", 0), ("▁world", 3200), ("▁comma", 6400)]]),
        sent.append,
        lambda text: None,
        punctuation=False,
    )
    assert joined([(0, text) for text in sent]) == "hello world,"


def test_a_spoken_mark_replaces_the_inferred_mark():
    def written(spoken):
        return "".join(piece for piece, _ in pieces(tokens(spoken))).strip(" ")

    # A model-written mark at the same boundary as a spoken one goes, whatever its kind; the spoken mark stays.
    assert written("a comma. b") == "a, b"
    assert written("a . comma b") == "a, b"
    assert written("a full stop, b") == "a. b"
    assert written("a question mark, b") == "a? b"
    # A model mark at another boundary stays.
    assert written("a comma b. c") == "a, b. c"


def test_two_spoken_marks_both_stay():
    def written(spoken):
        return "".join(piece for piece, _ in pieces(tokens(spoken))).strip(" ")

    # Two spoken marks at one boundary both stay; only a model mark beside a spoken one gives way.
    assert written("question mark question mark") == "??"
    assert written("comma comma") == ",,"
    assert written("comma question mark") == ",?"


async def test_a_spoken_number_is_written_as_digits_acc_text_208_spoken_number(monkeypatch):
    # One 100 ms chunk a word: the whole phrase is heard before any word settles, so one final text carries it.
    model = Model(MODELS[0])

    monkeypatch.setattr(Model, "_decode", hears_named(["five", "thousand", "two", "hundred"]))
    assert joined(final(await dictate(said(1000, 2000, 3000, 4000), model))) == "5200."

    monkeypatch.setattr(Model, "_decode", hears_named(["one", "hundred", "forty", "two"]))
    assert joined(final(await dictate(said(1000, 2000, 3000, 4000), model))) == "142."


async def test_a_number_word_outside_a_count_stays_a_word_acc_text_208_spoken_number(monkeypatch):
    model = Model(MODELS[0])

    monkeypatch.setattr(Model, "_decode", hears_named(["one", "of", "them"]))
    assert joined(final(await dictate(said(1000, 2000, 3000), model))) == "one of them."

    monkeypatch.setattr(Model, "_decode", hears_named(["one", "of", "the", "best"]))
    assert joined(final(await dictate(said(1000, 2000, 3000, 4000), model))) == "one of the best."


async def test_a_sentence_with_two_spoken_numbers_is_written_as_digits_acc_text_208_spoken_number(monkeypatch):
    monkeypatch.setattr(
        Model,
        "_decode",
        hears_named(["there", "are", "five", "thousand", "two", "hundred", "apples", "and", "forty", "two", "oranges"]),
    )

    events = await dictate(said(*[n * 1000 for n in range(1, 12)]), Model(MODELS[0]))

    assert joined(final(events)) == "there are 5200 apples and 42 oranges."


async def test_the_draft_is_not_normalized_acc_text_208_spoken_number(monkeypatch):
    # The words stay in the draft until the stop: the draft shows them as spoken, the final text as digits.
    monkeypatch.setattr(Model, "_decode", hears_named(["one", "hundred", "forty", "two"]))
    events = await dictate(said(1000, 2000, 3000, 4000, *[0] * 8), Model(MODELS[0]))

    drafts = [text for _, text, draft in events if draft]
    assert "one hundred forty two" in drafts, drafts
    assert not any(re.search(r"\d", text) for text in drafts), drafts
    assert joined(final(events)) == "142."


async def test_a_number_heard_a_word_at_a_time_is_written_whole_acc_text_208_spoken_number(monkeypatch):
    # 300 ms a word: "five" leaves the final text before "hundred" is heard, so the number waits for its
    # last word and the one frame written carries 5200, not "five thousand 200".
    monkeypatch.setattr(Model, "_decode", hears_named(["five", "thousand", "two", "hundred"]))

    events = await dictate(said(*word(1), *word(2), *word(3), *word(4)), Model(MODELS[0]))

    assert joined(final(events)) == "5200."


async def test_a_number_is_written_when_a_pause_ends_it_acc_text_208_spoken_number(monkeypatch):
    # "twenty", then a pause: the pause ends the number, so the digits go out before the dictation ends.
    monkeypatch.setattr(Model, "_decode", hears_named(["twenty"]))
    events = await dictate(said(*word(1), *[0] * 30), Model(MODELS[0]))

    assert [text for _, text in final(events)][0] == "20"
    assert joined(final(events)) == "20."


async def test_a_streamed_number_is_written_whole_acc_text_208_spoken_number():
    # The streaming model emits its words one feed each; the number waits for the word that ends it.
    assert await frames([[("▁five", 0)], [("▁thousand", 3200)], [("▁two", 6400)], [("▁hundred", 9600)]]) == ["5200."]


def test_an_ordinal_or_a_verb_word_stays_a_word_acc_text_208_spoken_number():
    # The ITN runs on number-word spans only: a word that is no part of a number is never rewritten.
    assert normalized("I second the motion") == "I second the motion"
    assert normalized("wait a second") == "wait a second"
    assert normalized("first of all") == "first of all"


def test_a_unit_a_currency_or_a_time_stays_spoken_acc_text_208_spoken_number():
    # A rewrite that abbreviates the unit, writes a symbol or moves the time is rejected; the words stay.
    assert normalized("I ran five miles") == "I ran five miles"
    assert normalized("it costs five dollars") == "it costs five dollars"
    assert normalized("the meeting is at two o'clock") == "the meeting is at two o'clock"
    assert normalized("give me one second.") == "give me one second."


def test_a_count_beside_spelled_letters_keeps_the_count_a_word_acc_text_209_spoken_letters():
    # The count stays a word beside a spelled letter run, which still joins: not "5RTX", not "2USB".
    assert normalized("I bought five R T X cards") == "I bought five RTX cards"
    assert normalized("I need two U S B cables") == "I need two USB cables"
    assert normalized("I have two I D cards") == "I have two I D cards"


def test_a_count_before_a_kept_unit_is_written_as_digits_acc_text_208_spoken_number():
    assert normalized("twenty five degrees") == "25 degrees"
    assert normalized("twenty five US dollars") == "25 US dollars"
    # A mixed sentence keeps the words of the phrase whose rewrite is rejected and converts the other count.
    assert normalized("I have five dollars and twenty five apples") == "I have five dollars and 25 apples"


def test_an_and_inside_a_cardinal_does_not_split_the_span_acc_text_208_spoken_number():
    # The "and" belongs to the first cardinal, so the span is never split into "100 and five dollars".
    assert normalized("I paid one hundred and five dollars.") == "I paid one hundred and five dollars."
    assert normalized("one hundred and twenty five dollars") == "one hundred and twenty five dollars"
    assert normalized("one hundred and five miles") == "one hundred and five miles"
    assert normalized("one thousand two hundred and thirty four dollars") == "one thousand two hundred and thirty four dollars"
    assert normalized("the budget is two hundred and fifty thousand dollars") == "the budget is two hundred and fifty thousand dollars"
    assert normalized("five hundred and fifty dollars") == "five hundred and fifty dollars"
    assert normalized("the one hundred and first customer") == "the one hundred and first customer"
    # A head that is not itself convertible still splits: the currency phrase stays words, the count converts.
    assert normalized("I have five dollars and twenty five apples") == "I have five dollars and 25 apples"
    assert normalized("one hundred and five apples") == "105 apples"


def test_a_capitalised_sentence_start_is_still_a_number_acc_text_208_spoken_number():
    # The models write sentence case, and the ITN reads a capitalised first word as noise ("One million 156173"):
    # the span converts from its lower-first form, while a word that is no number keeps its capital.
    assert normalized("One million one hundred fifty six thousand one hundred seventy three") == "1156173"
    assert normalized("One thousand twenty six") == "1026"
    assert normalized("Eighteen million six hundred ninety thousand nine hundred sixteen") == "18690916"
    assert normalized("Twenty one hundred and eleven") == "2111"
    assert normalized("One hundred forty two apples and twenty five oranges") == "142 apples and 25 oranges"
    assert normalized("One of them") == "One of them"
    assert normalized("One hundred and five dollars") == "One hundred and five dollars"


async def test_a_capitalised_number_heard_a_word_at_a_time_is_written_whole_acc_text_208_spoken_number(monkeypatch):
    # 300 ms a word: the model's sentence case capitalises the first word, which must not hide the number.
    names = ["One", "million", "one", "hundred", "fifty", "six", "thousand", "one", "hundred", "seventy", "three"]
    monkeypatch.setattr(Model, "_decode", hears_named(names))
    events = await dictate(
        said(
            *word(1), *word(2), *word(3), *word(4), *word(5), *word(6), *word(7), *word(8), *word(9), *word(10),
            *word(11),
        ),
        Model(MODELS[0]),
    )

    assert joined(final(events)) == "1156173."


async def test_a_streamed_capitalised_number_is_written_whole_acc_text_208_spoken_number():
    # The streaming model writes sentence case too; the trailing number waits for its last token.
    feeds = [
        [("▁One", 0)],
        [("▁million", 3200)],
        [("▁one", 6400)],
        [("▁hundred", 9600)],
        [("▁fifty", 12800)],
        [("▁six", 16000)],
        [("▁thousand", 19200)],
        [("▁one", 22400)],
        [("▁hundred", 25600)],
        [("▁seventy", 28800)],
        [("▁three", 32000)],
    ]
    assert await frames(feeds) == ["1156173."]


def test_a_run_of_spoken_letters_joins_into_an_acronym_acc_text_209_spoken_letters():
    # The number pass leaves uppercase letters alone; the letter pass joins them.
    assert normalized("R T X") == "RTX"


def test_a_run_of_two_spoken_letters_stays_as_spoken_acc_text_209_spoken_letters():
    assert normalized("R T") == "R T"


def test_the_letter_i_and_the_article_a_are_never_joined_acc_text_209_spoken_letters():
    assert normalized("I a I") == "I a I"


def test_a_long_run_of_spoken_letters_joins_whole_acc_text_209_spoken_letters():
    assert normalized("R T X Y") == "RTXY"


def test_a_lowercase_run_of_spoken_letters_joins_uppercase_acc_text_209_spoken_letters():
    assert normalized("r t x") == "RTX"


def test_a_sentence_with_words_and_spoken_letters_keeps_its_words_acc_text_209_spoken_letters():
    assert normalized("send the R T X file") == "send the RTX file"


async def test_a_streamed_run_of_spoken_letters_joins_into_an_acronym_acc_text_209_spoken_letters():
    # One letter token a feed: the run is held whole and written once, joined, at the stop.
    assert await frames([[("▁R", 0)], [("▁T", 3200)], [("▁X", 6400)]]) == ["RTX."]


async def test_a_streamed_run_of_spoken_letters_in_one_feed_joins_whole_acc_text_209_spoken_letters():
    # Every letter arrives in one feed; the cut may not fall after the second letter.
    assert await frames([[("▁R", 0), ("▁T", 3200), ("▁X", 6400)]]) == ["RTX."]


async def test_a_streamed_run_of_two_spoken_letters_stays_as_spoken_acc_text_209_spoken_letters():
    assert await frames([[("▁R", 0)], [("▁T", 3200)]]) == ["R T."]


async def test_a_streamed_letter_i_and_article_a_break_a_run_acc_text_209_spoken_letters():
    # The letter I is never part of a run, so the run after it joins on its own.
    assert await frames([[("▁I", 0)], [("▁R", 3200)], [("▁T", 6400)], [("▁X", 9600)]]) == ["I", "RTX."]
    assert await frames([[("▁a", 0)], [("▁R", 3200)], [("▁T", 6400)], [("▁X", 9600)]]) == ["a", "RTX."]


async def test_a_streamed_letter_run_interrupted_by_a_word_emits_as_spoken_acc_text_209_spoken_letters():
    # The word ends the R T run, which stays as spoken; the run after the word joins.
    assert await frames(
        [[("▁R", 0)], [("▁T", 3200)], [("▁word", 6400)], [("▁X", 9600)], [("▁Y", 12800)], [("▁Z", 16000)]]
    ) == ["R T", "word", "XYZ."]


async def test_a_letter_run_inside_a_sentence_is_held_whole_at_the_cut_acc_text_209_spoken_letters(monkeypatch):
    # 300 ms words: the cut falls between the run's letters, which may not go out a letter at a time. The run
    # waits for the word that ends it and goes out whole: "send the R T X file" is never written with spaced letters.
    monkeypatch.setattr(Model, "_decode", hears_named(["send", "the", "R", "T", "X", "file"]))
    events = await dictate(
        said(*word(1), *word(2), *word(3), *word(4), *word(5), *word(6), *[0] * 20), Model(MODELS[0])
    )

    assert joined(final(events)) == "send the RTX file."


async def test_an_earlier_letter_run_is_held_whole_beside_a_trailing_run_acc_text_209_spoken_letters(monkeypatch):
    # 300 ms words: a later trailing run must not leave the cut inside an earlier run, whose letters then go out
    # spaced. The first run is held too and "send the R T X file R T Y" writes both runs joined.
    monkeypatch.setattr(Model, "_decode", hears_named(["send", "the", "R", "T", "X", "file", "R", "T", "Y"]))
    events = await dictate(
        said(*word(1), *word(2), *word(3), *word(4), *word(5), *word(6), *word(7), *word(8), *word(9), *[0] * 20),
        Model(MODELS[0]),
    )

    assert joined(final(events)) == "send the RTX file RTY."


async def test_a_run_before_a_trailing_run_is_held_whole_too_acc_text_209_spoken_letters(monkeypatch):
    # Both runs join although the decode ends with the second: "set the U S B host to R T X" writes USB and RTX.
    monkeypatch.setattr(Model, "_decode", hears_named(["set", "the", "U", "S", "B", "host", "to", "R", "T", "X"]))
    events = await dictate(
        said(
            *word(1), *word(2), *word(3), *word(4), *word(5), *word(6), *word(7), *word(8), *word(9), *word(10),
            *[0] * 20,
        ),
        Model(MODELS[0]),
    )

    assert joined(final(events)) == "set the USB host to RTX."


def test_a_word_that_only_continues_a_number_starts_no_number_acc_text_208_spoken_number():
    # The ITN joins these words to a number in some way ("five d" -> "5D", "five dollars" -> "$5", "five second"
    # -> "5 s"), so the span scanner keeps them inside a number; the full conversion it applies rejects the attached
    # letter, the symbol and the abbreviation, so none may start one.
    for word in ("d", "g", "won", "dollars", "second"):
        assert number_word(word) and not number_start(word)
    for word in ("five", "twenty", "hundred", "thousand", "million", "one"):
        assert number_word(word) and number_start(word)


def test_a_number_word_that_cannot_start_a_number_stays_a_word_acc_text_208_spoken_number():
    # "won" is a membership word only; the phrase starts at "twenty", so the words before it stay words.
    assert normalized("the team won twenty five games") == "the team won 25 games"
    assert normalized("won twenty five") == "won 25"


async def test_a_spelled_run_after_a_number_word_is_written_whole_acc_text_208_spoken_number_acc_text_209_spoken_letters(
    monkeypatch,
):
    # 300 ms words: "D" is a number word to the ITN ("five d" -> "5D"), so the trailing group started a hold on the
    # word before the run and the listener cut settled text inside it: "S S D drive" went out spaced and "the team
    # won twenty five games" stayed words. The hold now starts at a word that can start a number, so the whole
    # phrase is normalised at once.
    cases = {
        ("S", "S", "D", "drive"): "SSD drive.",
        ("H", "D", "D"): "HDD.",
        ("A", "D", "D"): "ADD.",
        ("C", "A", "D"): "CAD.",
        ("A", "B", "C", "D"): "ABCD.",
        ("R", "T", "X", "D"): "RTXD.",
        ("send", "the", "C", "A", "D", "file"): "send the CAD file.",
        ("the", "team", "won", "twenty", "five", "games"): "the team won 25 games.",
    }
    for names, expected in cases.items():
        monkeypatch.setattr(Model, "_decode", hears_named(list(names)))
        events = await dictate(
            said(*[level for n in range(1, len(names) + 1) for level in word(n)], *[0] * 20), Model(MODELS[0])
        )
        assert joined(final(events)) == expected, names


async def test_a_streamed_run_of_spoken_letters_after_a_number_word_joins_whole_acc_text_208_spoken_number_acc_text_209_spoken_letters():
    # The streaming model emits one letter a feed: "D" is a number word to the ITN, so the run behind it used to
    # wait in the number hold and reach the text as separate words; a membership-only word starts no hold.
    assert await frames([[("▁C", 0)], [("▁A", 3200)], [("▁D", 6400)]]) == ["CAD."]
    assert await frames([[("▁A", 0)], [("▁B", 3200)], [("▁C", 6400)], [("▁D", 9600)]]) == ["ABCD."]
    assert await frames(
        [
            [("▁send", 0), ("▁the", 3200), ("▁C", 6400), ("▁A", 9600)],
            [("▁D", 12800), ("▁file", 16000), (".", 19200)],
        ]
    ) == ["send the", "CAD file", "."]  # the mark goes with the final decode, as the client writes it


def resident():
    """The memory of this process in RAM, in MB."""
    return int(re.search(r"VmRSS:\s+(\d+)", Path("/proc/self/status").read_text())[1]) // 1024


@pytest.mark.parametrize("kind", [Model, NemotronModel])
async def test_a_load_gives_freed_memory_back_to_the_system_first_acc_model_259_load_trim(monkeypatch, kind):
    libc = ctypes.CDLL(None)
    libc.malloc.restype = ctypes.c_void_p
    libc.free.argtypes = [ctypes.c_void_p]
    libc.memset.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_size_t]

    def leave():
        """Free 200 MB in small blocks below one still used, so that free() alone gives nothing back."""
        blocks = [libc.malloc(2000) for _ in range(100_000)]
        for block in blocks:
            libc.memset(block, 1, 2000)
        used = libc.malloc(2000)
        for block in blocks:
            libc.free(block)
        return used

    at_load = []
    monkeypatch.setattr(kind, "_load", lambda self: at_load.append(resident()) or ())
    model = kind(MODELS[0])
    used = await model._run(leave)
    freed = resident()

    await model.load()

    libc.free(used)
    assert freed - at_load[0] > 150, (freed, at_load)
