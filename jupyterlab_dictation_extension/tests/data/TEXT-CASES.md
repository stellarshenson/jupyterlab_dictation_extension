# Text cases

`jupyterlab_dictation_extension/tests/data/text-cases.jsonl` pins the dictation final text and the TTS spoken text in one data file. `jupyterlab_dictation_extension/tests/test_text_cases.py` runs every row: a dictation row asserts `transcriber.normalized(input) == expect`, a TTS row asserts `voice.onnx.text._expand_cardinals(_rewrite_math(input)) == expect`.

## Counts

| Kind | Category | Rows | Rule |
|---|---|---|---|
| dictation | public-cardinal | 12 | ACC-TEXT-208, NeMo cardinal slice |
| dictation | spoken-number | 21 | ACC-TEXT-208: span-bounded ITN, round-1 CA and round-2 A cases |
| dictation | spoken-letters | 9 | ACC-TEXT-209: run join, round-1 CA and round-2 B cases |
| dictation | prose-control | 2 | unchanged prose and mixed input |
| tts | math-words | 4 | ACC-VOICE-205: three controls and display math |
| tts | currency-span | 5 | DEF-VOICE-43: currency amounts stay written |
| tts | math-currency-mixed | 10 | DEF-VOICE-43: a currency amount beside a LaTeX span |
| tts | prose-control | 2 | unchanged prose |
| total | | 65 | 44 dictation, 21 tts |

## Provenance

The six `public-cardinal` rows are taken from NVIDIA/NeMo-text-processing at commit `f884147ccf39f2ccac3485288ce1246f15c5bf98`, file `tests/nemo_text_processing/en/data_inverse_text_normalization/test_cases_cardinal.txt`, file lines 4, 8, 15, 19, 23 and 27. Their six capitalised variants are the same inputs with the first letter capitalised, as the models write the first word of a sentence; the expectations are the same.

- Raw URL: `https://raw.githubusercontent.com/NVIDIA/NeMo-text-processing/f884147ccf39f2ccac3485288ce1246f15c5bf98/tests/nemo_text_processing/en/data_inverse_text_normalization/test_cases_cardinal.txt`
- Licence: Apache License 2.0, the repository's `LICENSE` file. Attribution: NVIDIA/NeMo-text-processing.
- Each row is the file's `spoken~written` pair; the written form is the expected dictation text.

All other rows are curated from the project's documents: `docs/acc-crit.md` (ACC-TEXT-208, ACC-TEXT-209, ACC-VOICE-203, ACC-VOICE-205, ACC-VOICE-207), `docs/defects.md` (DEF-VOICE-43), and the two rounds' adjudications at `tmp/workflows/voice-onnx-integrate/adversarial/adjudication.json` and `tmp/workflows/voice-onnx-integrate/adversarial-round2/adjudication.json`. Every expectation was derived from the documented rule; no expectation was taken from the implementation's output.

## Why the non-cardinal public classes are not adopted

Our rules differ from the NeMo grammar by design for money, measure, dates, times and ordinals. One example from `public-reference.json` for each class:

| Class | NeMo pair | Our rule |
|---|---|---|
| money | `two dollars` -> `$2` | A currency phrase stays words (ACC-TEXT-208: `it costs five dollars` unchanged); TTS speaks `$5` as `$five` |
| measure | `two hundred meters` -> `200 m` | The unit must stay a word, so an abbreviated unit is rejected (`I ran five miles` unchanged) |
| date | `july twenty fifth two thousand twelve` -> `july 25 2012` | Ordinals stay words and no date is restructured (`the one hundred and first customer` unchanged) |
| time | `three o'clock` -> `03:00` | A rewritten time is rejected (`the meeting is at two o'clock` unchanged) |
| ordinal | `first` -> `1st` | Ordinals stay words (`first of all` unchanged) |

Adopting those classes would test behaviour the criteria deliberately exclude.

## Regeneration

The public slice was fetched and verified by the scripts in `tmp/workflows/voice-onnx-integrate/text-corpus/scripts/` (gitignored; network access needed):

1. `fetch-meta.py` records the commit sha of the repository default branch and the raw URLs at that sha.
2. `build-slices.py` keeps the cardinal rows whose written form is digits only, drops rows containing `minus`, `crore`, `lakh` or `point`, selects every fourth qualifying row starting with the fourth, and writes `public-slice.json`; with this file that selection is the six rows at the lines named above.
3. `verify-slices.py` re-reads the upstream files and asserts each slice row's spoken field, written field and line number against the pinned sha.

The curated rows are the strings named in the two adjudications and the criteria. To re-derive an expectation, apply the documented acceptance rule to the input; never run `normalized()` or `_expand_cardinals` to obtain the expected value.

Run the corpus:

```
PYTHONPATH=<repo>:<mathra vendor dir>:<text_processing_rs vendor dir> python3 -m pytest jupyterlab_dictation_extension/tests/test_text_cases.py -q
```

The JSONL is the source of truth; after a row lands there, no network access is needed to run it.

## Notes

- The sentence rows in `spoken-letters` exercise `letters()` inside `normalized()`. The whole-audio hold is a separate `listen()` path, pinned by the named tests in `test_transcriber.py`.
- A TTS expectation is the full pipeline output: math first, then every digit run as cardinal words. For example, `integral from 0 to 1` becomes `integral from zero to one` after the math rewrite.
