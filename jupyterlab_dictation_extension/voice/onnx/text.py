"""Text prompt preparation and sentence chunking.

Ported from pocket_tts.models.text_chunking with the bundle's text flags
applied, so the runtime produces the same prepared text and the same chunks
as the torch model.
"""
import math
import re

from . import config

_TERMINAL_PUNCTUATION = ".!?…"
_WEAK_PUNCTUATION = ",;:-–—"
_CLOSERS = "\"'”’)]»"


def _ensure_terminal_punctuation(text):
    core = text.rstrip(_CLOSERS + " ")
    closers = text[len(core):].strip()
    if not core or core[-1] in _TERMINAL_PUNCTUATION:
        return text
    if core[-1] in _WEAK_PUNCTUATION:
        return core.rstrip(_WEAK_PUNCTUATION + " ") + "." + closers
    return text + "."


def prepare_text_prompt(text):
    """Return (prepared text, frames_after_eos_guess) for one prompt."""
    text = text.strip()
    text = " ".join(text.translate(str.maketrans(config.REPLACE_CHARACTERS)).split())
    text = re.sub(r"([.!?…])\s*[,;:]", r"\1", text)
    if text == "":
        raise ValueError("Text prompt cannot be empty")
    text = text.replace("\n", " ").replace("\r", " ").replace("  ", " ")
    if config.REMOVE_SEMICOLONS:
        text = text.replace(";", ",")
    guess = 3 if len(text.split()) <= 4 else 1
    if config.CAPITALIZE_FIRST_LETTER and not text[0].isupper():
        text = text[0].upper() + text[1:]
    if config.APPEND_TERMINAL_PUNCTUATION:
        text = _ensure_terminal_punctuation(text)
    if config.PAD_WITH_SPACES_FOR_SHORT_INPUTS and len(text.split()) < 5:
        text = " " * 8 + text
    return text, guess


def _is_decimal_period_boundary(tokens, start, tokenizer):
    prefix = tokenizer.decode(tokens[:start])
    suffix = tokenizer.decode(tokens[start:])
    return (
        len(prefix) >= 2
        and prefix[-1] == "."
        and prefix[-2].isdigit()
        and bool(suffix)
        and suffix[0].isdigit()
    )


def _find_boundary_indices(tokens, boundary_tokens, tokenizer=None, skip_decimal_periods=False):
    boundary_set = set(boundary_tokens)
    indices = [0]
    previous_was_boundary = False
    for index, token in enumerate(tokens):
        if token in boundary_set:
            previous_was_boundary = True
        else:
            if previous_was_boundary:
                if (
                    skip_decimal_periods
                    and tokenizer is not None
                    and _is_decimal_period_boundary(tokens, index, tokenizer)
                ):
                    previous_was_boundary = False
                    continue
                indices.append(index)
            previous_was_boundary = False
    indices.append(len(tokens))
    return indices


def _segments_from_boundaries(tokens, boundaries, tokenizer):
    return [
        (boundaries[i + 1] - boundaries[i], tokenizer.decode(tokens[boundaries[i]:boundaries[i + 1]]))
        for i in range(len(boundaries) - 1)
    ]


def split_text(tokenizer, text, max_tokens=config.MAX_TOKENS_PER_CHUNK):
    """Split text into the sentence chunks the model generates one at a time."""
    prepared, _ = prepare_text_prompt(text)
    prepared = prepared.strip()
    tokens = tokenizer.encode(prepared)
    _, *sentence_tokens = tokenizer.encode(".!...?")
    boundaries = _find_boundary_indices(tokens, sentence_tokens, tokenizer, skip_decimal_periods=True)
    segments = _segments_from_boundaries(tokens, boundaries, tokenizer)

    _, *fallback_tokens = tokenizer.encode(",;:")
    refined = []
    for token_count, segment in segments:
        if token_count <= max_tokens:
            refined.append((token_count, segment))
        else:
            sub_tokens = tokenizer.encode(segment.strip())
            sub_boundaries = _find_boundary_indices(sub_tokens, fallback_tokens)
            sub_segments = _segments_from_boundaries(sub_tokens, sub_boundaries, tokenizer)
            if len(sub_segments) > 1:
                refined.extend(sub_segments)
            else:
                refined.append((token_count, segment))

    chunks = []
    current = ""
    current_tokens = 0
    for token_count, sentence in refined:
        if current == "":
            current = sentence
            current_tokens = token_count
            continue
        if current_tokens + token_count > max_tokens:
            chunks.append(current.strip())
            current = sentence
            current_tokens = token_count
        else:
            current += " " + sentence
            current_tokens += token_count
    if current != "":
        chunks.append(current.strip())
    return chunks


def estimate_max_gen_len(token_count):
    """Frames safety limit, from pocket_tts TTSModel._estimate_max_gen_len."""
    seconds = token_count / config.TOKENS_PER_SECOND_ESTIMATE + config.GEN_SECONDS_PADDING
    return math.ceil(seconds * config.FRAME_RATE)
