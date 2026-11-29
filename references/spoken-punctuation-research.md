# jupyterlab_dictation_extension - Spoken punctuation research

Status: DRAFT for internal review, 2026-11-25.

The extension must write a spoken punctuation word as the mark it names, as `ACC-TEXT-85-PUNCTWORDS` requires. No library found maps those words to marks on the extension's ONNX runtime, and a model fine-tune is not a small change; a phrase table in the server's `pieces()` is the smallest complete change.

## 1. Outcome

- **Criterion** - `ACC-TEXT-85-PUNCTWORDS` in `docs/acc-crit.md`: comma, full stop, question mark, exclamation mark, colon, semicolon, open and close bracket, open and close quote, dash and new line, each written as its mark in an editor, terminal or text field
- **Library** - none fits: the English ITN toolchain normalizes numbers, dates and money, and its punctuation tagger reads symbols only; the grammars that do map the words require the Talon application or a cloud speech service (section 3)
- **Model** - neither Bark nor Parakeet has a prompt or instruction input; a fine-tune needs a purpose-recorded corpus, a GPU and an ONNX re-export (section 4)
- **Layer** - a phrase table in `pieces()` covers the draft, the final text and all three targets; `src/text.ts` needs one character changed for the newline (section 5)
- **Measurement** - no text-to-speech tool is installed, so "hello comma world full stop" was not synthesized; the real model on the shipped fixture writes marks from prosody only (section 2)

## 2. Current behaviour

- **Marks** - `pieces()` returns words with a leading space and `.` `,` `?` `!` `:` `;` as pieces of their own (`MARKS`, `transcriber.py:54`, `66-82`); `listen()` sends final segments and a draft from them, holding the mark after the last word until the next word (`transcriber.py:313-325`)
- **Spacing** - `spaced()` in `src/text.ts:40-44` adds one space only when the text before the caret ends in a character that is neither whitespace nor an opener and the segment does not start with `.,?!:;`
- **Fixture, measured** - the real model on `jupyterlab_dictation_extension/tests/data/librispeech-1272-128104-0000.wav` returns `Mr. Quilter is the apostle of the middle classes, and we are glad to welcome his gospel.`, with `,` and `.` as separate pieces; the marks come from pauses, not from spoken words
- **Vocabulary, measured** - `tokens.txt` of the pinned akoway build holds 8,193 entries; `▁comma`, `▁period`, `▁bracket`, `▁quote`, `▁colon`, `▁semicolon`, `▁dash`, `▁hyphen`, `▁new`, `▁open`, `▁close` and `▁full` have no whole-word entry, while `▁stop` and `▁point` have one and `line` is a bare piece; a spoken command word, if heard, is spelled from subword pieces
- **No map** - no code or test maps a punctuation word today; the transcribed word is written as heard

## 3. Libraries

| Option                                                                                                                                                                                                  | English                                                                                                                                           | Release, upkeep                                                            | Licence                                                | Server weight                                                                                                     | Words to marks                                                                                                                                                                                                                                                  | Fit                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| [NeMo ITN](https://github.com/NVIDIA/NeMo-text-processing) - WFST inverse text normalization for numbers, dates, money and similar classes                                                              | yes; `en` is one of [18 language trees](https://github.com/NVIDIA/NeMo-text-processing/tree/main/nemo_text_processing/inverse_text_normalization) | [1.2.0, 2026-06-05](https://pypi.org/project/nemo-text-processing/)        | Apache-2.0                                             | `pynini==2.1.6.post1`, transformers, pandas; the [pinned wheel is about 154 MB](https://pypi.org/project/pynini/) | no: the [punctuation tagger](https://github.com/NVIDIA/NeMo-text-processing/blob/main/nemo_text_processing/inverse_text_normalization/en/taggers/punctuation.py) matches ASCII punctuation symbols and has no word list                                         | no: new heavy runtime |
| [Pynini](https://pypi.org/project/pynini/) / [Thrax](https://www.openfst.org/twiki/bin/view/GRM/Thrax) / [Sparrowhawk](https://github.com/google/sparrowhawk) - FST grammar compiler and its C++ runner | grammar-dependent                                                                                                                                 | Pynini 2.1.7, 2025-09-04; Sparrowhawk archived 2022-09-10                  | Apache-2.0                                             | 165 MB wheel; C++ build for Sparrowhawk                                                                           | no: NeMo defines the classes, and they hold numbers, dates and money                                                                                                                                                                                            | no                    |
| [Talon community](https://github.com/talonhub/community) - voice-command set for the [Talon application](https://talonvoice.com/)                                                                       | yes                                                                                                                                               | pushed 2026-11-24                                                          | MIT                                                    | the Talon application, not importable                                                                             | yes: [symbols.py](https://github.com/talonhub/community/blob/main/core/keys/symbols.py) maps comma, full stop/period, question mark, exclamation mark, colon, semicolon, parens, hyphen and dashes in dictation mode; brackets and quotes are command-mode only | no                    |
| [Numen](https://pkg.go.dev/git.sr.ht/~geb/numen) - Linux voice control on Vosk                                                                                                                          | yes                                                                                                                                               | last commit 2025-10-26                                                     | AGPL-3.0                                               | Vosk and a 40 MB English model                                                                                    | no documented map: user phrase files map speech to keys or text                                                                                                                                                                                                 | no                    |
| [Dragon](https://www.nuance.com/products/help/dragon16/dragon-for-pc/enx/dpg-cp/Content/Dictation/dictating_punctuation.htm) - commercial dictation                                                     | yes                                                                                                                                               | Dragon 16 help page                                                        | proprietary                                            | not local code                                                                                                    | yes: comma, period/full stop, question mark, exclamation point/mark, colon, semicolon, open/close bracket, open/close quote, dash                                                                                                                               | no                    |
| [deepmultilingualpunctuation](https://github.com/oliverguhr/deepmultilingualpunctuation) - punctuation restoration                                                                                      | yes, with de/fr/it                                                                                                                                | [1.0.1, 2022-02-11](https://pypi.org/project/deepmultilingualpunctuation/) | MIT                                                    | torch and transformers                                                                                            | no: it infers marks from the words around them                                                                                                                                                                                                                  | no                    |
| [LiveKit Google STT](https://docs.livekit.io/agents/models/stt/google/) - cloud speech service                                                                                                          | yes                                                                                                                                               | pushed 2026-11-25                                                          | [Apache-2.0 client](https://github.com/livekit/agents) | cloud                                                                                                             | yes: `spoken_punctuation` is on by default                                                                                                                                                                                                                      | no: cloud             |

- **No dedicated package** - no PyPI package for the map was found; the implementations found sit inside applications, for example [vocalinux's command processor](https://github.com/VocaHQ/vocalinux/blob/main/src/vocalinux/speech_recognition/command_processor.py), an AGPL-3.0 application that replaces comma, period, full stop, open bracket and new line in a transcript
- **Existing server** - the transcription stack adds brotli, numpy and onnxruntime; every option above adds a framework or a service

## 4. Model options

- **Parakeet card** - FastConformer-TDT, 0.6B parameters, 25 languages, CC BY 4.0, "Punctuations and Capitalizations included", "without requiring additional prompting", fine-tuning supported ([card](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3))
- **Bark card** - based on Parakeet TDT 0.6B v3 through Bark 3.0 Plus; "the tokenizer and output conventions (punctuation, casing, numerals) are the original's"; no prompt documented ([pinned card](https://huggingface.co/ConwayResearch/Underdog-Bark-3.0-Clean/blob/6d34ed8639b2b9a33e764acf06748519bbb950cf/README.md))
- **ONNX inputs, measured** - preprocessor `waveforms`, `lengths`; encoder `features`, `feature_lengths`; decoder `targets` of shape `[1,1]` int64 plus `states_h`, `states_c`; joiner `encoder_outputs`, `decoder_outputs`; there is no text, prompt or instruction input; the joiner emits 8,198 logits (8,193 tokens and 5 skip classes)
- **Fine-tune cost** - NeMo supervised fine-tuning on a GPU with manifests of audio and transcript text ([NeMo docs](https://docs.nvidia.com/nemo/speech/latest/asr/fine_tuning.html)); the transcripts must map each spoken command word to its mark, so the corpus must be recorded for this purpose; the vocabulary lacks whole-word tokens for the command words, so the tokenizer and the joiner output need extending; the result needs ONNX export and re-hosting. Not a small change
- **Prompting** - cannot be tried: neither session family has an input that carries text

## 5. Recommendation

- **Layer** - server, in `pieces()` in `transcriber.py`, after the filler filter, as a whole-word phrase table. It reaches the draft and the final text and needs no per-target frontend logic
- **Not the frontend** - the draft is built on the server and would show the spoken words until they become final; `listen()` settles words one at a time in the common case, so "full stop" and "open bracket" can arrive in separate frames, where a `src/text.ts` map cannot join them

| Spoken, case-insensitive                      | Mark |
| --------------------------------------------- | ---- |
| comma                                         | `,`  |
| period, full stop, fullstop                   | `.`  |
| question mark                                 | `?`  |
| exclamation mark, exclamation point           | `!`  |
| colon                                         | `:`  |
| semicolon                                     | `;`  |
| open bracket, open parenthesis, open paren    | `(`  |
| close bracket, close parenthesis, close paren | `)`  |
| open square bracket                           | `[`  |
| close square bracket                          | `]`  |
| open quote                                    | `"`  |
| close quote                                   | `"`  |
| dash                                          | `-`  |
| new line, newline                             | `\n` |

- **Scope** - comma, full stop, question mark, exclamation mark, colon, semicolon, open and close bracket, open and close quote, dash and new line are the criterion's words; every other alias in the table is optional
- **Bracket** - the round bracket, matching the British "full stop"; "square bracket" is explicit
- **Assembly** - an opening mark glues to the next word and a closing mark to the previous word, so brackets and quotes need no space rule; a dash keeps one space on each side; a newline attaches after the previous word and the next word starts at column 0
- **Model duplicates** - a mapped mark directly followed by the same mark from the model collapses to one, since the pause around a spoken "comma" can make the model write its own comma
- **Newline plumbing** - the joins in `listen()` strip spaces only, not newlines, so a trailing newline survives; `spaced()` treats a leading whitespace as needing no extra space (`/^[\s.,?!:;]/`)
- **Terminal** - a newline reaches the terminal as Enter and runs the line; that is what the mark does, and the criterion asks for it
- **Capitals** - none added after a mapped sentence end; the model's casing stands, so a lower-case word after a spoken "full stop" is possible and outside the criterion
- **Literal words** - accepted: "the comma is missing" becomes "the , is missing". A context rule ("the" or "a" before) would fail the criterion
- **Split phrase** - a pause between "full" and "stop" can settle "full" before "stop" arrives; the single-word aliases (period, fullstop) avoid the phrase
- **Tests** - pytest for the table and the assembly, jest for `spaced()`, galata for the caret in a cell and a terminal, as the criterion's `test:` hint names

## 6. Sources

- <https://github.com/NVIDIA/NeMo-text-processing>
- <https://github.com/NVIDIA/NeMo-text-processing/blob/main/nemo_text_processing/inverse_text_normalization/en/taggers/punctuation.py>
- <https://github.com/NVIDIA/NeMo-text-processing/tree/main/nemo_text_processing/inverse_text_normalization>
- <https://pypi.org/project/nemo-text-processing/>
- <https://pypi.org/project/pynini/>
- <https://www.openfst.org/twiki/bin/view/GRM/Thrax>
- <https://github.com/google/sparrowhawk>
- <https://github.com/talonhub/community>
- <https://talonvoice.com/>
- <https://github.com/talonhub/community/blob/main/core/keys/symbols.py>
- <https://pkg.go.dev/git.sr.ht/~geb/numen>
- <https://www.nuance.com/products/help/dragon16/dragon-for-pc/enx/dpg-cp/Content/Dictation/dictating_punctuation.htm>
- <https://www.nuance.com/products/help/dragon/dragon-for-mac/enx/Content/Dictating/Dictating_punctuation.htm>
- <https://github.com/oliverguhr/deepmultilingualpunctuation>
- <https://pypi.org/project/deepmultilingualpunctuation/>
- <https://docs.livekit.io/agents/models/stt/google/>
- <https://github.com/livekit/agents>
- <https://github.com/VocaHQ/vocalinux/blob/main/src/vocalinux/speech_recognition/command_processor.py>
- <https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3>
- <https://huggingface.co/ConwayResearch/Underdog-Bark-3.0-Clean/blob/6d34ed8639b2b9a33e764acf06748519bbb950cf/README.md>
- <https://docs.nvidia.com/nemo/speech/latest/asr/fine_tuning.html>
