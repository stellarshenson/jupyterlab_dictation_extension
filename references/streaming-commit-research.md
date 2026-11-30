# jupyterlab_dictation_extension - Streaming commit research

Status: DRAFT for internal review, 2026-11-29.

Working streaming systems run the text conversion over the whole open part of the transcript after every update, show that result as a replaceable partial, and make text final only by one rule over that single result: an endpoint, an agreement of hypotheses, or a delay at least as long as the right context the conversion needs; the finite-state literature names the exact form of the last rule, the longest common prefix of all outputs the input so far can still lead to.

## 1. Outcome

- **Cause of the routes** - `listen_stream` converts a suffix of the tokens alone (`pieces(tokens[k:])`) and finds that suffix by matching converted text back to tokens. A suffix converted alone loses its left context, and a token whose conversion is empty (the filler `▁em` of `email`) disappears from the input (route G). The keep tests read converted pieces, so a word glued to an opening mark is not recognised as the first word of a phrase (route A). No system below converts a part of the open transcript alone or maps text back to tokens
- **Common pattern** - one conversion of the whole open segment per update; the partial is replaced, never appended; the final part is a prefix of that one result, cut at a position in the input (a token, a frame, a timestamp)
- **What applies here** - the greedy RNNT never revises a token, so the recognizer is not a source of change. The only source is the right context of the conversion: the last word can grow by a token without `▁`, and a phrase of the table has at most 2 words (29 English phrases, measured with `spoken_punctuation.load("en")`). Such a conversion is a left-to-right longest-match replacement over a finite table, which has bounded delay (section 10)
- **Mechanisms that fit** - (a) a fixed delay of D words over one conversion of the open segment, D not less than the conversion's right context; (b) the exact longest common prefix of the conversion over every continuation, computed with one probe continuation per class of token the conversion tells apart; (c) an endpoint after a pause, which closes the open segment
- **Mechanisms that do not fit as a guarantee** - agreement of consecutive updates (LocalAgreement, the Azure threshold) and confidence-based stability (Amazon, Google): during a pause two consecutive conversions agree, yet the next token can still extend the last word, as in the round-13 stream `[▁say ▁full]`, 19 empty feeds, `[▁stop ▁world]`
- **Grey draft** - Amazon recommends showing unstable words in a different format, such as italics; the grey draft is the same pattern and stays as built

## 2. sherpa-onnx online recognizer

sherpa-onnx applies inverse text normalisation to the whole text of the current segment every time a result is read, and makes a segment final only at an endpoint, after which the stream is reset.

- **Conversion** - `GetResult()` in the transducer recognizer sets `r.text = ApplyInverseTextNormalization(std::move(r.text))`; `ApplyInverseTextNormalization` runs each normaliser loaded from `rule_fsts` and `rule_fars` over the full string in list order. So the partial and the final text of a segment are both converted whole
- **Display** - the Python helper `Display.update_text` sets `self.currentText = text` (the partial is replaced); `finalize_current_sentence` appends the segment to the list of final sentences
- **Endpoint** - `rule1` 2.4 s of trailing silence even if nothing was decoded, `rule2` 1.2 s of trailing silence after something was decoded, `rule3` an utterance of 20 s (defaults in `endpoint.h`); trailing silence is `num_trailing_blanks * 4` frames of 10 ms, that is, encoder frames that emitted only blank
- **Reset** - after an endpoint the new result keeps only the last `context_size` tokens as decoder context; the text starts empty, so the conversion of the next segment never sees the previous one
- **Guarantee** - final text is the conversion of a whole segment and is never changed; a phrase never spans an endpoint
- **Latency** - a segment is final 1.2 s after the speech stops, or after 20 s of continuous speech, which can cut inside a phrase
- **Sources** - [online-recognizer-impl.cc](https://github.com/k2-fsa/sherpa-onnx/blob/master/sherpa-onnx/csrc/online-recognizer-impl.cc), [online-recognizer-transducer-impl.h](https://github.com/k2-fsa/sherpa-onnx/blob/master/sherpa-onnx/csrc/online-recognizer-transducer-impl.h), [endpoint.h](https://github.com/k2-fsa/sherpa-onnx/blob/master/sherpa-onnx/csrc/endpoint.h), [endpoint.cc](https://github.com/k2-fsa/sherpa-onnx/blob/master/sherpa-onnx/csrc/endpoint.cc), [display.py](https://github.com/k2-fsa/sherpa-onnx/blob/master/sherpa-onnx/python/sherpa_onnx/display.py), [microphone example](https://github.com/k2-fsa/sherpa-onnx/blob/master/python-api-examples/speech-recognition-from-microphone-with-endpoint-detection.py)

## 3. Kaldi and Vosk

Kaldi gives two mechanisms: endpoint rules that end an utterance, and the immortal token, the last token that is an ancestor of every active hypothesis, before which the best path can no longer change.

- **Endpoint rules** - an OR of five rules over the best-path traceback: 5 s of silence even if nothing was decoded; 0.5 s after speech if a final state has relative cost below 2.0; 1.0 s below 8.0; 2.0 s after speech in any case; an utterance of 20 s (`online2/online-endpoint.h`)
- **Immortal token** - `UpdateImmortalToken` walks every active token back until one emitting token remains, the common ancestor of all hypotheses; `PartialTraceback` outputs only the path between the previous and the current immortal token, and `FinishTraceBack` outputs the rest at the end of the utterance
- **Vosk** - `AcceptWaveform` returns true when `decoder_->EndpointDetected(endpoint_config_)`; `PartialResult` reads the current best path, which later audio can change; `Result` finalises the utterance, and the next call starts a new one
- **Guarantee** - output before the immortal token is the same in every surviving hypothesis, so it is never revised; this is the longest common prefix of all outputs still possible, taken over the search space
- **Latency** - the immortal token: as soon as the hypotheses meet, with no fixed bound; the endpoint: 0.5-5 s of silence
- **Sources** - [online-endpoint.h](https://github.com/kaldi-asr/kaldi/blob/master/src/online2/online-endpoint.h), [online-faster-decoder.cc](https://github.com/kaldi-asr/kaldi/blob/master/src/online/online-faster-decoder.cc), [Vosk recognizer.cc](https://github.com/alphacep/vosk-api/blob/master/src/recognizer.cc)

## 4. NVIDIA NeMo cache-aware streaming and Riva

The cache-aware encoder makes the tokens of each chunk final, and NVIDIA's serving stack applies inverse text normalisation and punctuation to final transcripts only, unless partial conversion is switched on.

- **Encoder** - with chunk-aware lookahead "the output predictions of the encoder for all the tokens in each chunk will be valid" and nothing is recomputed; with caching the RNNT prediction is "exactly the same as when the entire audio is processed in a single step"
- **Lookahead** - the evaluated latencies are 0, 40, 240, 520, 680 and 1360 ms; this is the model's own right context, which is why a greedy decode of Nemotron never revises a token
- **Conversion** - NeMo text processing is a WFST package for the ASR post-processing pipeline, run over a whole text (`inverse_normalize.py --text`)
- **Riva and NIM** - "`--no-verbatim-transcripts` applies ITN only to the final transcripts"; "If ITN is needed for partial transcripts, pass `--custom-configuration="apply_partial_itn:true"`"; automatic punctuation is likewise final only, with `apply_partial_pnc:true` for partials
- **Guarantee** - the converted text is final at the end of an utterance; partials, when converted, are replaced
- **Latency** - the end of the utterance
- **Sources** - [Noroozi et al. 2024, arXiv 2312.17279](https://arxiv.org/abs/2312.17279), [NeMo text normalisation](https://docs.nvidia.com/nemo-framework/user-guide/25.11/nemotoolkit/nlp/text_normalization/intro.html), [NIM speech ASR customisation](https://docs.nvidia.com/nim/speech/26.02.0/asr/customization/customization.html)

## 5. Amazon Transcribe partial-result stabilisation

Amazon Transcribe marks each word and each punctuation mark of a partial result as stable or not; a stable item does not change, and only the last few words of a partial can change.

- **Segments** - partial results grow until the segment, ended by a pause or a change of speaker, is complete (`IsPartial` false)
- **Stable flag** - "items flagged as `true` (stable) won't change"; an item is a word or a punctuation mark
- **Levels** - low, medium or high stability; low gives the highest accuracy, high returns text faster with slightly lower accuracy
- **Display** - the guide suggests rendering non-stable words in a different format, such as italics
- **Guarantee** - stated by the service; the rule that decides stability is not published
- **Latency** - not given as a number; in the documented example the last two words and the full stop are not stable
- **Source** - [Streaming and partial results](https://docs.aws.amazon.com/transcribe/latest/dg/streaming-partial-results.html)

## 6. Google Speech-to-Text

Google returns interim results with an estimated stability and a final result per portion of audio.

- **isFinal** - when true, "the recognizer will not return any further hypotheses for this portion of the transcript"; the final result is only guaranteed after the client half-closes the stream
- **stability** - "an estimate of the likelihood that the recognizer will not change its guess about this interim result", only on interim results
- **Guarantee** - none for interim text; finals are not revised
- **Latency** - the end of a portion of audio
- **Sources** - [StreamingRecognitionResult](https://docs.cloud.google.com/speech-to-text/docs/reference/rest/v2/StreamingRecognitionResult), [Speech-to-Text requests](https://docs.cloud.google.com/speech-to-text/docs/speech-to-text-requests)

## 7. Azure Speech stable partial results

Azure returns a word in a partial result only after it has been recognised a set number of times, and the final text of an utterance in the `Recognized` event.

- **Threshold** - `SpeechServiceResponse_StablePartialResultThreshold` is "the number of times a word has to be recognized before the Speech service returns a `Recognizing` event"; with 5 the documented example shows no word altered or taken back
- **Formatting** - "Punctuation of partial results isn't available"; the final, formatted text arrives with `Recognized`
- **Guarantee** - fewer changes of the partial; no guarantee
- **Latency** - N more updates per word; the documentation says the threshold can increase latency
- **Source** - [Captioning with speech to text](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/captioning-concepts)

## 8. whisper_streaming LocalAgreement

whisper_streaming decodes a growing audio buffer again with each new chunk and confirms the longest common prefix of the last two decodes.

- **Policy** - LocalAgreement-n "outputs the longest common prefix of the model on n consecutive source chunks"; n = 2 is used, on the unconfirmed part of two consecutive updates
- **Buffer** - the timestamp of the last confirmed word bounds later updates; the audio buffer is trimmed at the timestamp of a confirmed sentence end and kept near 30 s; the last 200 confirmed words go in as the prompt, the left context
- **Earlier evaluation** - Liu, Spanakis and Niehues compared hold-n (withhold the last n tokens), wait-k and local agreement for chunked sequence-to-sequence ASR: local agreement cut latency by 3.8 s against offline decoding at a cost of 0.9 % WER, the best trade-off of the three
- **Guarantee** - none in principle: two decodes can agree and the third differ; it fits a model that can revise its output, which a greedy RNNT does not
- **Latency** - 3.3 s on average for English on the ESIC test set with Whisper
- **Sources** - [Macháček, Dabre and Bojar 2023, arXiv 2307.14743](https://arxiv.org/abs/2307.14743), [ufal/whisper_streaming](https://github.com/ufal/whisper_streaming), [Liu, Spanakis and Niehues 2020, arXiv 2005.11185](https://arxiv.org/abs/2005.11185)

## 9. Streaming inverse text normalisation

Published streaming ITN delays the conversion by a fixed right context, or until the span being converted is closed by a token after it.

- **Gaur et al. 2022 (Microsoft)** - a chunked streaming tagger marks spans and a category-specific WFST converts only a tagged span, which "never exceeds more than 10 tokens"; "output is not available until all the tokens in a chunk are available". F1 by average latency in tokens: 5 → 0.82, 2.5 → 0.81, 1.5 → 0.78, 0.5 → 0.74, 0 → 0.65
- **Luong et al. 2025** - a right context of 1 or 2 words; the last word of each chunk is held in a buffer and converted again when the next chunk arrives; without right context F1 is about 0.68, with it 0.73, with dynamic context masking 0.78, offline 0.86; the authors write that "the integration of streaming ITN within streaming ASR remains largely unexplored"
- **Read-Tag-Write, 2026** - a span counts as complete only when the tagger meets a tag that does not continue it (B or O) or a sentence boundary; tokens tagged O are written at once and the converter runs only on a closed span; it beats wait-k (k = 9), which writes on a fixed lag
- **Guarantee** - written text is the conversion of a closed span; a span is closed by the token after it, never by time
- **Latency** - the right context, 0.5-5 tokens or 1-2 words in these papers
- **Sources** - [Gaur et al. 2022, arXiv 2211.03721](https://arxiv.org/abs/2211.03721), [Luong et al. 2025, arXiv 2505.24229](https://arxiv.org/abs/2505.24229), [Read-Tag-Write 2026, arXiv 2610.19492](https://arxiv.org/abs/2610.19492)

## 10. Streaming of finite-state transducers

The theory of sequential and subsequential transducers states which output a left-to-right transducer can emit after a prefix of its input: the longest common prefix of the outputs of every continuation of that input.

- **Sequential functions** - a rational function is sequential if and only if there is a K with f(ua) = f(u)w and |w| ≤ K (Ginsburg and Rose 1966); "this implies that f(u) is always a prefix of f(ua)". Output that is only appended is exactly this property (Mohri 1997, section 2.3)
- **Bounded variation** - Choffrut's theorem: a function is subsequential if and only if it has bounded variation in the metric d(u, v) = |u| + |v| - 2 |u ∧ v|, where u ∧ v is the longest common prefix; such a function can delay its output only by a bounded amount (Mohri 1997)
- **Earliest output** - the canonical subsequential transducer for f emits, after input x, lcp(f(xΣ*)), the longest common prefix of f over every continuation; a transducer in this form is onward, "output is advanced as close to the root as possible" (Chandlee, Eyraud and Heinz 2014, after Oncina and García 1991). Mohri's union construction labels a shared transition with the longest common prefix of the two outputs; his determinisation writes only the minimum of the outputs on a shared input and keeps the residual with the subset state, and he notes that it applies to string-to-string transducers too, where that minimum is the longest common prefix
- **Local rewriting** - Karttunen's left-to-right longest-match replacement `UPPER @-> LOWER` "transduces the input string from left to right, making only the longest possible replacement at each point", gives a unique factorisation, and "can be turned into an equivalent sequential transducer"; it "may well be unsequentiable if UPPER is an infinite language", because no finite-state device can accumulate an unbounded amount of delayed output. Roche and Schabes encoded Brill's contextual tagging rules as one transducer and converted it into a deterministic one
- **Strict locality** - an Input Strictly Local function's state is the last k-1 input symbols, and the authors give evidence that local phonological and morphological processes belong to this class (Chandlee, Eyraud and Heinz 2014); so a rule with a right context is written as soon as that context has been read, and not before
- **Guarantee** - lcp(f(xΣ*)) is final for every continuation by definition, and no longer prefix is; this is the least delay any append-only output can have
- **Latency** - the right context of the function; for a finite table of phrases of at most m words, a bounded number of words
- **Sources** - [Mohri 1997, Computational Linguistics 23(2)](https://aclanthology.org/J97-2003/) ([PDF](https://cs.nyu.edu/~mohri/pub/cl1.pdf)), [Karttunen 1996, arXiv cmp-lg/9606029](https://arxiv.org/abs/cmp-lg/9606029), [Chandlee, Eyraud and Heinz 2014, TACL 2](https://aclanthology.org/Q14-1038/), [Roche and Schabes 1995, Computational Linguistics 21(2)](https://aclanthology.org/J95-2004/)

## 11. Fit to this extension

The target is append-only with a grey draft, the input to the conversion is append-only, and the conversion has a bounded right context, so the theory of section 10 applies directly and the working systems supply the way to run it.

- **One conversion** - convert the whole open token list on every feed, as sherpa-onnx converts `r.text` of the whole segment; the draft is that result after the final text, replaced every feed, as every system replaces its partial
- **Cut in the input** - the final part ends at a token position (Kaldi's immortal token, the whisper_streaming timestamp, the Amazon item times); tokens leave the conversion input only before a position whose output is already final, never by matching text back to tokens
- **Fixed delay** - final is the conversion's text before the D-th last word start, with D not less than the right context of `pieces()`: the growing last word, the second word of a two-word phrase, the word an opening mark joins, a mark the model wrote before a spoken one. The design stage fixes D from `pieces()` and the class test confirms it. Simple; costs D words of grey text during continuous speech
- **Exact prefix** - final is lcp of the conversion of the tokens followed by each probe continuation: a token without `▁`, a new plain word, each mark token, the second word of each phrase whose first word is at the end. It is correct if the probes cover every class of token `pieces()` tells apart; it commits a plain word as soon as the next word starts, the least delay possible
- **Endpoint** - after `HOLD` chunks without a token, close the open segment as sherpa-onnx rule2 does (1.2 s there, 1.8 s here). Whether a two-word phrase may still span such a pause is a product decision: in sherpa-onnx and Kaldi it may not
- **Word boundary** - the existing rule that final text ends at a word and the marks after it go with the next word is a cut back to the last word end inside the final prefix; it needs no further condition
- **Not taken over** - agreement over time and confidence estimates; the instability here is a deterministic right context, so a guarantee comes from the conversion's right context, not from waiting

## 12. Comparison

| Mechanism                               | What makes text final                                   | Guarantee                                 | Latency cost                                     | Applies here                                                      | Source                                                                                                             |
| --------------------------------------- | ------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| sherpa-onnx endpoint, whole-segment ITN | trailing blanks 1.2 s after speech, or a 20 s utterance | final text is a whole converted segment   | a pause; continuous speech stays partial to 20 s | yes: one conversion per feed, endpoint for the pause rule         | [endpoint.h](https://github.com/k2-fsa/sherpa-onnx/blob/master/sherpa-onnx/csrc/endpoint.h)                        |
| Kaldi immortal token                    | common ancestor of all active hypotheses                | never revised                             | until hypotheses meet                            | principle yes (lcp of what is still possible); search part no     | [online-faster-decoder.cc](https://github.com/kaldi-asr/kaldi/blob/master/src/online/online-faster-decoder.cc)     |
| Kaldi and Vosk endpoint                 | five silence and length rules                           | utterance final                           | 0.5-5 s of silence                               | yes, for the pause rule only                                      | [online-endpoint.h](https://github.com/kaldi-asr/kaldi/blob/master/src/online2/online-endpoint.h)                  |
| NeMo cache-aware, Riva ITN              | end of utterance; ITN on finals only by default         | final transcript converted whole          | end of utterance; model lookahead 0-1360 ms      | encoder already gives append-only tokens; ITN pattern as endpoint | [NIM customisation](https://docs.nvidia.com/nim/speech/26.02.0/asr/customization/customization.html)               |
| Amazon stabilisation                    | per-item `Stable` flag, rule not published              | stable items do not change                | about the last few words                         | draft display only                                                | [AWS guide](https://docs.aws.amazon.com/transcribe/latest/dg/streaming-partial-results.html)                       |
| Google stability                        | `isFinal` per portion of audio                          | finals only; stability is an estimate     | end of a portion                                 | no                                                                | [Google reference](https://docs.cloud.google.com/speech-to-text/docs/reference/rest/v2/StreamingRecognitionResult) |
| Azure stable partials                   | a word recognised N times (example 5)                   | none; fewer changes                       | N updates per word                               | no                                                                | [Azure captioning](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/captioning-concepts)         |
| LocalAgreement-2                        | lcp of two consecutive decodes                          | none in principle                         | 3.3 s average with Whisper                       | no: a pause makes two conversions agree                           | [arXiv 2307.14743](https://arxiv.org/abs/2307.14743)                                                               |
| Streaming ITN, fixed right context      | a chunk or 1-2 words of right context                   | span converted once its context is read   | 0.5-5 tokens                                     | yes: fixed delay of D words                                       | [arXiv 2211.03721](https://arxiv.org/abs/2211.03721), [arXiv 2505.24229](https://arxiv.org/abs/2505.24229)         |
| Read-Tag-Write                          | span closed by the next token that does not continue it | span written once closed                  | one token after the span                         | yes: matches the word-join rule                                   | [arXiv 2610.19492](https://arxiv.org/abs/2610.19492)                                                               |
| Subsequential transducer, lcp           | lcp of f over every continuation of the input           | final for every continuation, least delay | the right context of f                           | yes: exact prefix with probe continuations                        | [Q14-1038](https://aclanthology.org/Q14-1038/), [J97-2003](https://aclanthology.org/J97-2003/)                     |
| Longest-match replacement               | compiled to a sequential transducer with bounded delay  | unique factorisation                      | the longest phrase                               | yes: the spoken-mark table is such a replacement                  | [cmp-lg/9606029](https://arxiv.org/abs/cmp-lg/9606029)                                                             |

## 13. Method and limits

- **Read** - the C++ sources of sherpa-onnx, Kaldi and Vosk at `master`; the vendor guides of Amazon, Google, Azure and NVIDIA; the papers through arXiv HTML pages or their PDFs, whose text was extracted locally
- **Not verified** - the rule Amazon uses to set `Stable`; whether the Riva partial ITN reuses its final rule; the Hugging Face model card's mapping of `att_context_size` to milliseconds, which disagrees with itself
- **Not measured** - the right context D of `pieces()` and the probe set of the exact prefix; both belong to the design stage and the class test

## 14. Chosen mechanism

The stream cuts its token list only at a synchronisation point, a token position at which `pieces()` is back in its start state: the conversion of the tokens before the cut is final, the tokens after it stay, and their conversion is the draft. This is the closed span of Read-Tag-Write and the return of a sequential transducer to its initial state with no pending output (sections 9 and 10), cut at a token position as Kaldi's immortal token and the whisper_streaming timestamp are (sections 3 and 8). `HOLD` only closes the trailing group, as an endpoint closes a segment (section 2).

- **Rule** - after each feed, `b = settled(tokens, quiet >= HOLD)`, the largest b at which (1) token b starts a new group of `pieces()`, or b is the end of the list and `HOLD` chunks passed with no token, and (2) the last piece of `pieces(tokens[:b])` is the group before b, kept as a word (an opening mark glued before it counts), and that word is not in `PREFIXES`; 0 when there is none. The stream sends `pieces(tokens[:b])`, keeps `tokens[b:]` and shows `pieces(tokens[b:])` as the draft. At the stream end b is the end of the list
- **Why it holds** - `pieces()` reads past a position in five places only: the grouping (a token without `▁` goes on with the group), the filler comma (looks back one group), the phrases (a phrase of at most 2 words starts at a word of `PREFIXES`), the collapse (two equal marks, one spoken and one written) and the opening mark (reads the next piece). At b the group before b is closed by (1); by (2) it survived the filler step, the phrase step and the collapse as a word, it begins no phrase, and it is neither a mark, an opening mark nor a new line. So no decision before b reads a token after b, and the only decision after b that reads the word before b is the leading space of an opening mark, which every frame strips. Hence `pieces(T + C)` equals `pieces(T[:b]) + pieces(T[b:] + C)` for every continuation C, up to that one leading space, and by induction over the feeds the frames are the conversion of all tokens in one call
- **The one exception** - a cut at the end of the list after `HOLD` assumes the next token starts a group; a token that goes on with the word after such a pause starts a new word, the documented shortcut
- **Premise** - the proof reads one word past a cut because the longest English phrase has 2 words (22 of the 29 phrases); a test asserts `max(len(phrase) for phrase in PUNCTUATION) == 2`, so a longer phrase fails the test before it can break the rule
- **Check of the claim** - on every token sequence over 21 class tokens, exhaustive to length 4 and 300,000 random sequences of length 5 to 8, every cut the rule admits splits `pieces()` as stated: 504,204 sequences, 716,826 cuts, 0 failures (`tmp/workflows/stream-commit/scratch/design/lemma.py`, `lemma.log`)
- **Draft** - every token is in the sent text or in `pieces(tokens[b:])` on the feed it arrives, so a word shows as the grey draft on the feed of its token; a filler and a new line alone show nothing, as before
- **Latency** - a plain word is final on the feed that brings the first token of the next group, as in the tree; a word of `PREFIXES` is final with the plain word after it or at the end; a plain word before a pause is final `HOLD` chunks (1.8 s) after its last token

### Conditions it deletes

Each line below is in `listen_stream` of the tree as attempt 2 left it (`jupyterlab_dictation_extension/transcriber.py`).

- **`held` (592)** - the unsent pieces kept beside the tokens; the draft is now the conversion of the kept tokens
- **`begins()` (597-599)** - `spoken()` of a converted piece with marks stripped, the route A fix of attempt 2
- **The trailing-word hold (621)** - `word_piece(found[-1][0]) and (quiet < HOLD or begins(found[-1]))`: the round-12 hold, its `HOLD` release and the round-13 exemption of a word of `PREFIXES`
- **The two-piece tail (622)** - `final -= 2 if found[1:] and begins(found[-2]) else 1`, the round-14 rule for the word before the trailing word
- **The back-off over marks (623-624)** - `while final and not word_piece(found[final - 1][0])`, the round-14 rule for an opening quote alone and the rule for a model mark before the same spoken mark (F1, F2)
- **The token trim (632-636)** - the search for the token suffix whose conversion equals the held pieces with leading spaces removed, the round-12 normalisation and the route G fix (`range(len(tokens) + 1)` with no default)
- **The prose of the cases** - the inner comment (610-618), the trim comment (629-631), the case list of the docstring (572-588) and the case list of the `HOLD` comment (41-49), which become one statement of the rule and the shortcut line

Size: `settled()` plus `listen_stream` are 39 code lines against 42 for `listen_stream` in the tree and 45 in before-1 (`count.py`, no docstring, comment or blank line), and about 60 physical lines against 78.

### Routes and failures without a case of their own

- **Round 12** - the trim matched converted text back to tokens and failed on the leading space that `pieces()` gives the word after a new line or an opening mark; tokens now leave only at a cut index, so no text is matched to tokens
- **Round 13** - `[▁say ▁full]`, 19 empty feeds, `[▁stop ▁world]`: `full` is in `PREFIXES`, so no cut follows it, also when `HOLD` closes its group
- **Round 14** - `[▁say ▁f ull] [▁st] [op ▁world]`: the test reads the group `full`, the raw text of its tokens, so no cut falls between `▁f` and `ull` or after `full`; `[▁say] [▁open] [▁quote] [▁hello]`: the last piece ` "` is not the group `quote`, so no cut falls after it
- **Route A** - `open paren close paren`: the conversion glues `(close`, but the test reads the group `close`, which is in `PREFIXES`
- **Route G** - `[▁em]` then `[ail ▁world]`: `pieces()` drops `em`, so the last piece is not the group `em` and no cut follows it; its token stays until `ail` arrives
- **Measured** - the 5 round streams above, the dash stream and the 11 named verify-1 streams (A1-A5, G1-G4, F1, F2) give the one-feed text (`rounds-design.log`, `demo-design.log`)

### Criteria

No criterion changes. Every clause that states when stream text is final holds: final text is only appended; a word shows as the draft on the feed of its token; a word that begins no spoken phrase is final within 3 s of a pause; a word of `PREFIXES` waits for its deciding word or the end; everything is written at the stop.

- **One behaviour change** - a spoken dash before a pause stays in the draft until the next word or the stop, where the tree sent it after `HOLD`; the conversion makes the dash a mark like a spoken comma, which the tree already kept for the next word, and a written mark after it would collapse with it. No criterion states when a dash is final; the bar clause "a held word that does not begin a spoken phrase becomes final within 3 s" names words, and the tree's `HOLD` comment had counted a dash as one, so the owner may want that clause to say so

### Outside the mechanism

The server strips each frame and the client's `spaced()` (`src/text.ts`) gives it its leading space again; it reads a frame that starts with `"` as a closing quote. With random token streams that put a quote at a frame start, 375 to 495 of 4,500 streams per mode differ from the one-call text in spaces only, in the tree (420 to 585) and with this rule alike, and the class test of every spoken mark gives 0. This is the frame join, not the time a word becomes final, and a frame that kept its leading space would break ACC-TEXT-48-OPENER when the caret moves next to an opener between frames, so it is a separate decision for the owner.

### Rejected

- **Fixed delay of D words** - the right context of `pieces()` is 1 to 4 groups and unbounded in fillers, and a delay keeps the last D words grey in a pause, against the 3 s final
- **Exact longest common prefix over probe continuations** - correct only if the probes cover every token class, which is a per-class list again, and it gives text, not the token index at which tokens may leave the conversion
- **Endpoint only (sherpa-onnx, Kaldi, Riva)** - continuous speech stays draft until a pause, against test 964 and ACC-MODEL-67, and a phrase may not span the pause
- **Agreement of consecutive conversions (LocalAgreement-2, Azure)** - in a pause two conversions agree while the next token can still extend the last word (round 13)
- **Confidence stability (Amazon, Google)** - the instability here is a fixed right context of the conversion, not uncertainty of the recognizer
- **Per-case conditions on the converted pieces (rounds 12 to 14)** - each restated one lookahead of `pieces()` by hand and left the next one out

### Build

- **`settled(tokens, closed)`** - a module-level function beside `pieces()`, as in `tmp/workflows/stream-commit/scratch/design/splice.py`; `listen_stream` calls it once per feed and loses `held`, `begins()` and the trim
- **Group rule** - `settled()` states `pieces()`'s grouping test once more (token i starts a group when it starts with `▁`, is marks only, or follows a marks-only token); `pieces()` and the Bark path stay byte-identical
- **One new test** - a property test of `settled()`: for every token sequence over the class tokens to length 3, `pieces()` of all tokens equals the conversion of the two sides of the cut, with the phrase-length premise asserted (`property.py` takes 14 s at length 4)
- **Kept tests** - the 4 scripted stream tests and the class test pass unchanged on the scratch copy; the 3 real-model stream tests passed on the research prototype, which cuts at the same points and gave the same 503 real-model frames as the tree
- **Trackers** - DEF-TEXT-9-SPLIT-1 and DEF-TEXT-10-FILLERTOKEN take this mechanism as their root cause fix through `pm-tools`
