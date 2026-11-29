"""The spoken punctuation table of a language, read from the vendored hex TSVs.

The hex tables (MIT, see ATTRIBUTION.md beside them) are structured: each row names one phrase,
the mark it writes and the kind that places the mark. Only the promised marks are read, a phrase
that names more than one mark is dropped, and the first word of a multi-word phrase is the hold
set.
"""

from pathlib import Path

DATA = Path(__file__).parent / "data" / "spoken_punctuation"
FILES = DATA / "spoken-punctuation-hex.tsv", DATA / "SpokenPunctuation-en-extra.tsv"

# The extension's language code and the hex table it reads; the five others are carried for the future.
LANGUAGES = {
    "en": "english",
    "es": "spanish",
    "fr": "french",
    "de": "german",
    "it": "italian",
    "pt": "portuguese",
}

# Each kind and the marks it places: attach joins the word before it, spaced keeps one space on
# each side, open joins the word after it, close joins the word before it, break ends the line.
KINDS = {
    "attach": frozenset(".,?!:;"),
    "spaced": frozenset("–"),
    "open": frozenset('("'),
    "close": frozenset(')"'),
    "break": frozenset("\n"),
}


def load(language):
    """The phrase-to-mark table, the first-word hold set, and the first words that open a mark."""
    name = LANGUAGES[language]
    marks = {}
    kinds = {}
    for path in FILES:
        for row in path.read_text("utf-8").splitlines()[1:]:
            fields = row.split("\t")
            if len(fields) != 4 or fields[0] != name:
                continue
            _, phrase, mark, kind = fields
            mark = "\n" if mark == "\\n" else mark
            if mark not in KINDS.get(kind, ()):
                continue
            phrase = tuple(phrase.split())
            marks.setdefault(phrase, set()).add(mark)
            kinds.setdefault(phrase, set()).add(kind)
    # A phrase that names more than one mark is ambiguous and is dropped.
    table = {phrase: next(iter(found)) for phrase, found in marks.items() if len(found) == 1}
    # A longer phrase first, so pieces() takes "full stop" before "full".
    table = dict(sorted(table.items(), key=lambda item: (-len(item[0]), item[0])))
    return (
        table,
        {phrase[0] for phrase in table if len(phrase) > 1},
        {phrase[0] for phrase in table if "open" in kinds[phrase]},
    )


PUNCTUATION, PREFIXES, OPENING = load("en")
