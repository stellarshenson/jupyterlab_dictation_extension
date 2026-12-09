# Voice text preparation - experiments

**Canonical Experiments Document**

This log records the experiments that prepared dictated text for the VelvetVoice small ONNX text-to-speech model of `jupyterlab_dictation_extension`: making spoken numbers and LaTeX mathematics come out right. The shipped code is `jupyterlab_dictation_extension/voice/onnx/text.py` (`split_text`); every experiment artefact lives under `tmp/workflows/voice-onnx-integrate/` (gitignored). Batch E2 registers three hypotheses, one per text class and one for the learned-normaliser route. Each bar below was pre-registered in its workflow plan (`number-speech/research/plan.json`, `normaliser-bundle/plan.json`, `math/libs/probe.json`) before its run.

## Authors

- `@kj` Konrad Jelen

## Problem overview

- Target: VelvetVoice small ONNX, an 18M-parameter flow model fed by a 4000-piece SentencePiece unigram tokenizer, synthesised on the CPU.
- The tokenizer carries digit characters as separate pieces; the flow model never learned digit-piece sequences. Upstream `kyutai/pocket-tts` states that reading numbers is very hard and its TTS is too small, and expects callers to pre-process. VelvetVoice ships an optional 233,693,152 B GGUF normaliser that the ONNX distribution does not include.
- Two failure classes: Arabic numerals, where a dictated "142" was heard as "fifty two"; and LaTeX spans, whose markers are spoken as text.
- Corpus for the normaliser route: 216 items, 16 controls plus 200 held-out, by category controls 16, numbers in context 20, dates and years 25, currency 25, measures 30, times 15, ordinals 15, identifiers and versions 20, plain prose 25, mixed 25. Gold convention: American cardinals without "and", hyphens and thousands commas rendered as spaces, every fact preserved. The 216 gold lines were blind-reviewed against the convention and passed 216/216.
- Caveats: scoring is exact match after text normalisation; the corpus is written text, not recorded speech; the voice is one 18M-parameter model at its default preset.

## Executive summary

The rule-based number expansion ships: inflect 7.6.0 words all 16 controls and the 142/158/202 round trips come back correctly. The learned int8 normaliser was refuted on its pre-registered bar: 59/200 held-out exact (29.5%) against the strongest rule baseline's 108/200 (54.0%), 3/16 controls, int8-fp32 agreement 29.6-33.8%, p95 1.049 s. mathra 1.12.0 is chosen for LaTeX spans at 0.07 ms per expression and a 3,203,469 B wheel.

### Research at a glance

| Id                       | Lever                                                                            | Mechanism                                                                          | Predicted                                                      | Result                                                                             | Verdict   |
| ------------------------ | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------- | --------- |
| E2-H4 number-words       | digit-run expansion library (num2words / inflect / WeTextProcessing)             | cardinal word pieces are common in the vocabulary; no digit token is left to guess | 16/16 controls worded, round trips correct                     | inflect 7.6.0; 16/16 controls; 142/158/202 and the sentence round-trip transcribed | Confirmed |
| E2-H5 learned-normaliser | MNN-Pocket 0.3B normaliser, fp32 vs dynamic int8                                 | a 0.3B model can learn context-dependent rewrites that per-run rules miss          | beats WeText by 5 points held-out, parity >= 99%, p95 <= 1.0 s | 59/200 held-out (29.5%), 3/16 controls, parity 29.6-33.8%, p95 1.049 s             | Refuted   |
| E2-H6 latex-words        | LaTeX-to-words library (SRE + latex-to-speech / mathra / accessible-math-reader) | the library emits word pieces instead of TeX markers                               | all controls worded, under 5 MB, prose untouched               | mathra 1.12.0; 0.07 ms per expression; 3,203,469 B wheel                           | Confirmed |

### Key findings

- Rule expansion closes the number failure at zero model download: a 37,777 B MIT wheel, 16/16 controls, and the live silent round trip says "one hundred forty two".
- The 0.3B learned normaliser loses to the strongest rule baseline by 24.5 points on held-out items (59/200 vs 108/200) and words none of the 16 controls where inflect words all 16.
- Quantisation breaks parity here: int8 and fp32 agree on 64 to 73 of 216 items (29.6-33.8%), far under the 99% bar; the base echoes or rewrites instead of normalising, and one plain sentence came back in Chinese.
- WeTextProcessing 1.3.0 is the strongest normaliser measured at full-sentence level (116/216, 53.7%); the shipped integration uses inflect for its small MIT footprint, and a switch is an open question, not a result of this batch.
- mathra rewrites the control equations exactly at 0.07 ms each, against speech-rule-engine's 3.1 ms and 214 MB RSS with the dollar signs spoken aloud.

### Baseline and performance

| Metric                    | inflect 7.6.0 | WeText 1.3.0 | int8 best (wetext reference) | fp32 best (wetext reference) |
| ------------------------- | ------------: | -----------: | ---------------------------: | ---------------------------: |
| Overall exact (216)       |    73 (33.8%) |  116 (53.7%) |                   62 (28.7%) |                   50 (23.1%) |
| Held-out exact (200)      |    57 (28.5%) |  108 (54.0%) |                   59 (29.5%) |                   48 (24.0%) |
| Controls exact (16)       |            16 |            8 |                            3 |                            2 |
| int8-fp32 agreement (216) |           n/a |          n/a |                   64 (29.6%) |                          n/a |
| p50 / p95 latency (s)     |           n/a |          n/a |                0.361 / 1.049 |                0.648 / 1.377 |
| Peak RSS                  |           n/a |          n/a |                      1.09 GB |                      2.43 GB |
| Graph on disk             |           n/a |          n/a |                482,315,492 B |              1,212,595,640 B |

## Methodology and metrics

- Metric: exact match after normalisation - case-folded, punctuation stripped, hyphens, dashes and commas replaced by spaces, whitespace collapsed, then string compare. Controls are the 16 fixed numbers; held-out is the remaining 200 items.
- Model agreement: the int8 graph's output against the fp32 graph's output, the same prompt and reference, exact string compare.
- Cost: p50 and p95 latency per scored sentence, median of 3 repeats; peak RSS per variant; file sizes on disk.
- Naive baseline 1: inflect 7.6.0 on every digit run - the shipped rule. 73/216 (33.8%), 16/16 controls, 57/200 held-out (28.5%).
- Naive baseline 2: WeTextProcessing 1.3.0 full-sentence normalisation - the strongest rule baseline. 116/216 (53.7%), 8/16 controls, 108/200 held-out (54.0%). Every held-out result is a delta against this baseline.
- Verdict head: Ships, Kept, Promoted, Confirmed, Blocked, Dropped, Refuted, Refuted (null), Killed-at-gate; a verdict carries the number that justifies it.
- Ordering rule: mathematical spans are rewritten before digit runs, so no digit is worded twice.

## Setup

- Normaliser environment: CPython 3.12.3 venv, torch 2.15.0+cpu (export only), onnxruntime 1.32.0, transformers 4.57.6, optimum 2.1.0, optimum-onnx 0.1.0, onnx 1.23.2, gguf 0.19.0, WeTextProcessing 1.3.0, inflect 7.6.0. CPU only, 64 vCPUs, machine load 17-44 during scoring.
- Extension tests: the live CPython 3.14 environment; pytest from the repository root; Jest and Galata for the frontend side.
- Data and checkpoints: `tmp/workflows/voice-onnx-integrate/number-speech/`, `normaliser-bundle/`, `number-fix/` and `math/`, all gitignored.
- Execution vehicle: dynamic workflow agents; scripts `tmp/workflows/voice-onnx-integrate/voice-number-*.js`, `voice-normaliser-*.js`, `voice-math-rewrite-libs.js`. Speech is generated silently through VoiceManager with a stub player and judged by `jupyterlab-dictation transcribe`; no audio is played.

## E2 - voice text failures

This batch tests the two text classes the small TTS cannot say - digit runs and LaTeX spans - and the learned-normaliser route that was meant to cover both. Standing guardrails: the voice model bundle stays byte-identical; CPU only; no playback through the audio extension; the live voice data directory is never read or written.

### E2-H4 number-words

- **Hypothesis** - because the flow model never learned digit-piece sequences and upstream expects callers to pre-process, expanding each digit run to cardinal words with a standard library will make the spoken numbers transcribe correctly, while the surrounding sentence stays unchanged.
- **Lever** - digit-run expansion library and wording at fixed model, tokenizer and text cleaning - num2words 0.5.14, inflect 7.6.0 or WeTextProcessing 1.3.0, chosen by probe (produced here).
- **Mechanism** - the 4000-piece SentencePiece vocabulary carries cardinal word pieces, so the model can say them, and no digit token is left for it to guess.
- **Prediction** - all 16 controls worded as the recorded American cardinals, 142/158/202 transcribed back correctly, no other sentence changed.
- **Acceptance bar** - 16/16 controls exact and a silent round trip of 142, 158, 202 and one sentence returns the words; the number tests and the suite green.
- **Experiment** - corpus: 16 control numbers (0 to 1,000,000, comma form included) and the archive paragraph<br>harness: split_text unit cases, then VoiceManager silent synthesis plus jupyterlab-dictation transcribe<br>model: VelvetVoice small ONNX, 4000-piece SentencePiece, default preset anna<br>baseline: raw digit tokens reaching the tokenizer<br>source: upstream kyutai/pocket-tts statement that callers must pre-process numbers<br>artefact: tmp/workflows/voice-onnx-integrate/voice-number-fix.js and tests/test_voice_text.py.
- **Result** - inflect 7.6.0 chosen (MIT, 37,777 B wheel, American no-and form, accepts the string 1,000,000); all 16 controls expand to the recorded words; 142 renders as one hundred forty two after hyphens and commas become spaces; the silent round trip transcribes 142, 158, 202 and "The box holds 142 samples." correctly; 18 tests in test_voice_text.py; full pytest 270 green at the fix batch.
- **Verdict** - Confirmed; 16/16 controls and the 142/158/202 round trips match, with pytest 270 green.
- **Log**
  - log: 2026-12-08 @kj - registered
  - log: 2026-12-08 @kj - result recorded
  - log: 2026-12-08 @kj - verdict recorded: Confirmed

### E2-H5 learned-normaliser

- **Hypothesis** - because the upstream normaliser is a re-quantisation of the published 0.3B base and the prompt is the upstream ChatML contract, a properly quantised int8 ONNX normaliser will beat the best rule baseline by at least 5 points on held-out items and stay within 1 percent of fp32, while p95 stays at or under 1.0 s.
- **Lever** - normaliser model and quantisation at fixed corpus and prompt - taobao-mnn/MNN-Pocket-0.3B fp32 versus dynamic int8, scored with the inflect and WeText references (obtained from Hugging Face).
- **Mechanism** - a 0.3B sequence model can learn context-dependent rewrites that per-run rules miss; int8 MatMul quantisation keeps accuracy when the graph bounds are stable.
- **Prediction** - int8 held-out exact at least 5 points above 54.0%, 16/16 controls, int8-fp32 agreement at least 99%, p95 at most 1.0 s.
- **Acceptance bar** - the four pre-registered conditions - 16/16 controls exact; int8 equals fp32 on at least 99% of the 216 items and 100% of controls; held-out at least 5 points above the best rule baseline overall with no category below it; p95 at most 1.0 s.
- **Experiment** - models: taobao-mnn/MNN-Pocket-0.3B, BF16, 361.5M parameters (obtained from Hugging Face); the VelvetVoice text_normalizer.gguf checked against it - norms bit-identical, embedding cosine 0.99998, so a re-quantisation and not a fine-tune<br>export: optimum-cli text-generation-with-past on CPU, deduplicated tied embedding, fp32 1,212,595,640 B<br>quantisation: onnxruntime quantize_dynamic, MatMul only, per_channel, QInt8, 196 matrices, lm_head kept fp32 as the single allowed adjustment, int8 482,315,492 B<br>harness: onnxruntime 1.32.0 CPU, greedy, ChatML prompt from model_cpp.py, max 256 tokens, eos 65512/65510, KV cache<br>corpus: 216 items (16 controls plus 200 held-out), blind-reviewed 216/216<br>baseline: WeTextProcessing 1.3.0 116/216 (53.7%) and inflect 7.6.0 73/216 (33.8%)<br>artefact: tmp/workflows/voice-onnx-integrate/voice-normaliser-build.js; accuracy.json and gate.json.
- **Result** - int8 best 62/216 overall (28.7%), 59/200 held-out (29.5%), 3/16 controls; fp32 best 50/216 (23.1%) and 48/200 (24.0%); int8-fp32 identical 64 to 73 of 216 (29.6-33.8%, 6 to 9 of 16 controls); p95 int8 1.049 s and fp32 1.377 s; peak RSS 1.09 GB and 2.43 GB; the first-pass int8 graph (541,364,075 B) failed the smoke parity at 39.4%/30.3% and the lm_head-fp32 adjustment produced the evaluated 482,315,492 B graph; the base echoes or rewrites instead of normalising, with one plain sentence returned in Chinese.
- **Verdict** - Refuted; 0 of 4 conditions met - 3/16 controls, agreement 29.6-33.8% under the 99% bar, held-out 24.5 points below WeText, p95 1.049 s over 1.0 s; no bundle assembled, nothing uploaded.
- **Log**
  - log: 2026-12-08 @kj - registered
  - log: 2026-12-08 @kj - result recorded
  - log: 2026-12-08 @kj - verdict recorded: Refuted

### E2-H6 latex-words

- **Hypothesis** - because mathra accepts the dollar delimiters and rewrites TeX to words in one pure wheel, it will turn each detected math span into natural-language words the small model can say at negligible CPU cost, while prose outside the spans stays byte-identical.
- **Lever** - LaTeX-to-words library at fixed controls and text pipeline - speech-rule-engine 4.1.5 with latex-to-speech 0.0.4, mathra 1.12.0, accessible-math-reader 0.4.1 (obtained from npm and PyPI).
- **Mechanism** - the library parses TeX and emits a speech string, so the tokenizer sees common word pieces instead of dollar signs, carets and backslashes the model never learned.
- **Prediction** - all controls worded under a few milliseconds each, the dependency under 5 MB, and prose without a math span untouched.
- **Acceptance bar** - the three control equations match their expected strings; under 1 ms per expression warm; wheel at most 5 MB; permissive licence; no audio or network dependency; prose never passed to the library.
- **Experiment** - candidates: speech-rule-engine 4.1.5 with latex-to-speech 0.0.4 (Node), mathra 1.12.0 (cp39-abi3 wheel), accessible-math-reader 0.4.1 (pure Python)<br>controls: x squared plus y squared equals z squared, a over b, the integral from 0 to 1 of x squared d x, the Euler identity, and prose with no math<br>harness: npm --prefix scratch and unzipped wheels on PYTHONPATH; text rewrite only, never audio<br>artefact: tmp/workflows/voice-onnx-integrate/voice-math-rewrite-libs.js; math/libs/probe.json and verify.json.
- **Result** - mathra 1.12.0 chosen (MIT OR Apache-2.0, OFL-1.1 fonts; 3,203,469 B wheel, 6.8 MB installed); 0.07 ms per expression and +16 MB RSS; all control strings as expected; speech-rule-engine speaks the dollar signs aloud and needs a 136 MB Node tree at 214 MB RSS and 3.1 ms warm; accessible-math-reader has the weakest phrasing; MathCAT is not installable.
- **Verdict** - Confirmed; 0.07 ms per expression and a 3,203,469 B wheel, with every control string as expected; the rewrite itself lands in follow-up ACC-VOICE-205/206.
- **Log**
  - log: 2026-12-08 @kj - registered
  - log: 2026-12-08 @kj - result recorded
  - log: 2026-12-08 @kj - verdict recorded: Confirmed

### E2 results

| Hypothesis               | Measured                                                               | Bar                                                                                   | Verdict   |
| ------------------------ | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------- |
| E2-H4 number-words       | 16/16 controls; 142/158/202 round trips correct; pytest 270 green      | 16/16 controls and the round trips                                                    | Confirmed |
| E2-H5 learned-normaliser | 59/200 held-out (29.5%); 3/16 controls; parity 29.6-33.8%; p95 1.049 s | at least 5 points above 54.0%, 16/16 controls, parity at least 99%, p95 at most 1.0 s | Refuted   |
| E2-H6 latex-words        | 0.07 ms per expression; 3,203,469 B wheel; controls exact              | under 1 ms, at most 5 MB, controls exact                                              | Confirmed |

## Lessons learned

- Pre-register the parity bar before building the quantised graph: the first pass failed the smoke at 39.4%/30.3%, and the one allowed adjustment still left agreement far under the 99% bar; nothing was assembled or uploaded, so the refutation cost no packaging work.
- Prove an artefact's provenance before trusting its behaviour: the VelvetVoice GGUF is a re-quantisation of the published base (norms bit-identical, embedding cosine 0.99998), not a fine-tune, so its weak output was the base model's ceiling, not a quantisation accident.
- At 0.3B parameters a learned normaliser loses to rule baselines on this corpus (29.5% held-out against 54.0% for WeTextProcessing), matching the upstream statement that the TTS side is too small.
- Rule expansion is adequate for the shipped path: inflect words 16/16 controls and closes the reported failure with a 37,777 B MIT wheel and no model download.
- Library probes decided the LaTeX route quickly: exact strings, licence, wheel size and RSS separated mathra (0.07 ms, 3.2 MB) from speech-rule-engine (3.1 ms, 136 MB tree, 214 MB RSS, dollar signs spoken).

## Conclusions

- Ships: the inflect number expansion in `split_text` (ACC-VOICE-203/204; DEF-VOICE-42 closed); the mathra rewrite is queued under ACC-VOICE-205 to 207 and its result joins this log when the batch closes.
- Does not ship: the learned normaliser. No bundle was assembled and nothing was uploaded; the GGUF route is refuted on the recorded bar.
- A future learned normaliser would need a fine-tune, not a re-quantisation, and a new hypothesis round.

## Next steps

- E2-H6 follow-up: record the silent round trip and the unit cases when ACC-VOICE-205/206 land, as a log-event on E2-H6.
- Open, not scheduled: evaluate WeTextProcessing as the built-in expander (53.7% against inflect 33.8% corpus exact); it adds pynini and OpenFst wheels.
- Refuted, do not revisit: the int8 MNN-Pocket 0.3B normaliser on this corpus and prompt.
