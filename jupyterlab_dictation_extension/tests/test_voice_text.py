"""Digit runs become cardinal words and LaTeX math becomes words before tokenising
(ACC-VOICE-203-NUMBER-WORDS, ACC-VOICE-205-MATH-WORDS, DEF-VOICE-42, DEF-VOICE-43)."""

import re

import pytest

from jupyterlab_dictation_extension.voice import CACHE, CORE
from jupyterlab_dictation_extension.voice.onnx.text import _expand_cardinals, _rewrite_math, split_text
from jupyterlab_dictation_extension.voice.onnx.tokenizer import Tokenizer

# inflect 7.6.0's recorded output for every number ACC-VOICE-203 lists, from
# tmp/workflows/voice-onnx-integrate/number-speech/libs/libs.json. split_text renders the
# expansion's hyphens and thousands commas as spaces, so the expected words do the same.
CARDINALS = [
    ("0", "zero"),
    ("7", "seven"),
    ("13", "thirteen"),
    ("42", "forty-two"),
    ("142", "one hundred forty-two"),
    ("158", "one hundred fifty-eight"),
    ("202", "two hundred two"),
    ("999", "nine hundred ninety-nine"),
    ("1000", "one thousand"),
    ("1001", "one thousand one"),
    ("12345", "twelve thousand, three hundred forty-five"),
    ("1000000", "one million"),
    ("1,000,000", "one million"),
]

# mathra 1.12.0's recorded output for the three ACC-VOICE-205 controls, from
# tmp/workflows/voice-onnx-integrate/number-speech/math/libs/probe.json (the $-delimited rows).
MATH_CONTROLS = [
    (r"$x^2 + y^2 = z^2$", "x squared plus y squared equals z squared"),
    (r"$\frac{a}{b}$", "a over b"),
    (r"$\int_0^1 x^2 dx$", "integral from 0 to 1 of x squared d x"),
]

# mathra 1.12.0's recorded output for the operator-only spans the enumerated syntax class missed; the
# split_text form words the two spans mathra leaves as digits, because the cardinal pass follows the rewrite.
OPERATOR_SPANS = [
    ("$a + b$", "a plus b", "a plus b"),
    ("$a - b$", "a minus b", "a minus b"),
    ("$a/b$", "a divided by b", "a divided by b"),
    ("$f(x)$", "f open paren x close paren", "f open paren x close paren"),
    ("$x < y$", "x is less than y", "x is less than y"),
    ("$x + 1$", "x plus 1", "x plus one"),
    ("$2 + 2$", "2 plus 2", "two plus two"),
]

# A sentence longer than the 50-token chunk, with 142 just after a comma the fallback splits at.
LONG_SENTENCE = (
    "The first survey team checked every shelf in the archive before the audit, and the second "
    "survey team recounted 142 tapes from the north wall after the move, while the third team "
    "wrote the totals in the ledger."
)

# The control paragraph from the DEF-VOICE-42 repro: 142, 158 and 202 in two sentences.
ARCHIVE_PARAGRAPH = (
    "The archive keeps 142 tapes from the first survey, and every one was checked twice before "
    "storage. A note on the last shelf says 158 boxes were moved in the spring and 202 were "
    "added after the summer count, which the clerk thought was too many to shelve by hand."
)

TOKENIZER_PATH = CACHE / CORE["id"] / CORE["revision"] / "tokenizer.model"


class CharacterTokenizer:
    """One token per character: deterministic chunking without the model file."""

    def encode(self, text):
        return [ord(char) for char in text]

    def decode(self, tokens):
        return "".join(chr(token) for token in tokens)


@pytest.fixture(scope="module")
def shipped_tokenizer():
    if not TOKENIZER_PATH.exists():
        pytest.skip("the shipped tokenizer is not in the model cache")
    return Tokenizer(TOKENIZER_PATH)


@pytest.mark.parametrize("digits,recorded", CARDINALS)
def test_a_digit_run_expands_to_its_cardinal_words_acc_voice_203_number_words(digits, recorded):
    words = " ".join(recorded.replace("-", " ").replace(",", " ").split())

    expanded = _expand_cardinals(digits)

    assert expanded == words
    assert not re.search(r"\d", expanded)


def test_the_surrounding_sentence_is_kept_acc_voice_203_number_words():
    assert _expand_cardinals("The box holds 142 samples.") == "The box holds one hundred forty two samples."


def test_decimals_ordinals_and_alphanumerics_stay_as_written_acc_voice_203_number_words():
    for text in ("3.5", "3rd", "mp3", "142-158"):
        assert _expand_cardinals(text) == text


@pytest.mark.parametrize("amount", ["1,000.00", "12,345.67", "1,234,567.89", "$1,000.00"])
def test_a_comma_grouped_decimal_stays_as_written_acc_voice_203_number_words(amount):
    assert _expand_cardinals(amount) == amount


def test_the_invoice_amount_survives_chunking_whole_acc_voice_203_number_words():
    chunks = split_text(CharacterTokenizer(), "The invoice is $1,000.00.")

    assert chunks == ["The invoice is $1,000.00."]


def test_runs_up_to_the_library_limit_still_word_acc_voice_203_number_words():
    for digits in (str(10**35), str(2**64)):
        assert not re.search(r"\d", _expand_cardinals(digits))


def test_a_run_past_the_library_limit_stays_as_written_acc_voice_203_number_words():
    huge = str(2**128)

    assert _expand_cardinals(huge) == huge


def test_chunking_a_run_past_the_library_limit_does_not_raise_acc_voice_203_number_words():
    huge = str(2**128)

    chunks = split_text(CharacterTokenizer(), f"The count is {huge} in total.")

    assert any(huge in chunk for chunk in chunks)


def test_a_character_tokenizer_keeps_an_expanded_number_whole_acc_voice_203_number_words():
    tokenizer = CharacterTokenizer()
    assert len(tokenizer.encode(LONG_SENTENCE)) > 50

    chunks = split_text(tokenizer, LONG_SENTENCE)

    assert any("one hundred forty two" in chunk for chunk in chunks)
    assert all(not re.search(r"\d", chunk) for chunk in chunks)


def test_the_shipped_tokenizer_keeps_a_number_whole_across_a_comma_chunk_boundary_acc_voice_203_number_words(shipped_tokenizer):
    assert len(shipped_tokenizer.encode(LONG_SENTENCE)) > 50

    chunks = split_text(shipped_tokenizer, LONG_SENTENCE)

    assert len(chunks) > 1
    assert any("one hundred forty two" in chunk for chunk in chunks)
    assert all(not re.search(r"\d", chunk) for chunk in chunks)


def test_the_archive_paragraph_keeps_all_three_numbers_whole_acc_voice_203_number_words(shipped_tokenizer):
    chunks = split_text(shipped_tokenizer, ARCHIVE_PARAGRAPH)

    for phrase in ("one hundred forty two", "one hundred fifty eight", "two hundred two"):
        assert any(phrase in chunk for chunk in chunks)
    assert all(not re.search(r"\d", chunk) for chunk in chunks)


@pytest.mark.parametrize("latex,recorded", MATH_CONTROLS)
def test_a_latex_span_rewrites_to_its_recorded_words_acc_voice_205_math_words(latex, recorded):
    rewritten = _rewrite_math(latex)

    assert rewritten == recorded
    assert "$" not in rewritten and "\\" not in rewritten


@pytest.mark.parametrize("latex,recorded,spoken", OPERATOR_SPANS)
def test_an_operator_span_rewrites_and_is_worded_acc_voice_205_math_words(latex, recorded, spoken):
    assert _rewrite_math(latex) == recorded
    chunks = split_text(CharacterTokenizer(), f"Use {latex} here.")
    assert chunks == [f"Use {spoken} here."]
    assert "$" not in chunks[0] and not re.search(r"\d", chunks[0])


def test_math_runs_before_numbers_so_a_kept_digit_is_worded_once_acc_voice_205_math_words():
    chunks = split_text(CharacterTokenizer(), r"The area is $\int_0^1 x^2 dx$.")

    assert chunks == ["The area is integral from zero to one of x squared d x."]
    assert all(not re.search(r"\d", chunk) for chunk in chunks)
    words = " ".join(chunks).split()
    assert words.count("zero") == 1
    assert words.count("one") == 1


def test_a_span_mathra_cannot_rewrite_stays_as_written_acc_voice_205_math_words():
    fragment = r"$\text{$"

    assert _rewrite_math(fragment) == fragment


def test_a_sentence_without_math_is_unchanged_acc_voice_205_math_words():
    text = "The archive keeps 142 tapes from the first survey."

    assert split_text(CharacterTokenizer(), text) == [
        "The archive keeps one hundred forty two tapes from the first survey."
    ]


def test_display_math_rewrites_as_one_span_acc_voice_205_math_words():
    chunks = split_text(CharacterTokenizer(), "The area is $$x^2 + y^2 = z^2$$.")

    assert chunks == ["The area is x squared plus y squared equals z squared."]


@pytest.mark.parametrize(
    "text,rewritten",
    [
        ("He wrote “$x^2$” in the margin.", "He wrote “x squared” in the margin."),
        ("The formula **$x^2$** holds.", "The formula **x squared** holds."),
        ("_$x^2$_", "_x squared_"),
    ],
)
def test_math_beside_prose_punctuation_rewrites_acc_voice_205_math_words(text, rewritten):
    assert _rewrite_math(text) == rewritten


def test_a_currency_pair_around_identifiers_stays_as_written_def_voice_43():
    text = "For x_1 the cost is $5 and for x_2 the cost is $6."

    assert _rewrite_math(text) == text


def test_currency_amounts_before_identifiers_stay_as_written_def_voice_43():
    text = "The cost is $5 for x_1 and $6 for x_2."

    assert _rewrite_math(text) == text


def test_a_currency_pair_stays_as_written_def_voice_43():
    text = "It costs $5 and $6 today."

    assert _rewrite_math(text) == text


def test_dollar_amounts_beside_each_other_stay_as_written_def_voice_43():
    assert _rewrite_math("$5 and $6") == "$5 and $6"


def test_a_single_dollar_amount_stays_as_written_def_voice_43():
    assert _rewrite_math("$5") == "$5"


def test_a_dollar_pair_without_math_syntax_stays_as_written_def_voice_43():
    assert _rewrite_math("$x$") == "$x$"


def test_a_math_span_beside_a_currency_pair_rewrites_only_the_span_def_voice_43():
    assert _rewrite_math("It costs $5; $x^2$ holds.") == "It costs $5; x squared holds."


def test_a_price_and_an_equation_in_one_sentence_rewrite_only_the_equation_def_voice_43():
    text = "The cost is $5 when x = 2 and the area is $x^2$."

    assert _rewrite_math(text) == "The cost is $5 when x = 2 and the area is x squared."


def test_a_price_and_a_subscripted_variable_rewrite_only_the_equation_def_voice_43():
    text = "The cost is $5 for x_1 and $x^2$ is the area."

    assert _rewrite_math(text) == "The cost is $5 for x_1 and x squared is the area."


@pytest.mark.parametrize("amount", ["$.5", "$ 6"])
def test_a_price_beside_a_spaced_dollar_amount_stays_as_written_def_voice_43(amount):
    text = f"The cost is $5 and x_2 costs {amount}."

    assert _rewrite_math(text) == text
