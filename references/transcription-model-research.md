# jupyterlab_dictation_extension - Transcription model research v2

Status: DRAFT for internal review, 2026-11-22.

The extension transcribes dictation on the server CPU with Underdog Bark 3.0 Clean by Conway Research, an English fine-tune of `nvidia/parakeet-tdt-0.6b-v3` that removes filler words. `suno/bark` has the same name and is a text-to-speech model, so it cannot transcribe.

## 1. Outcome

- **Default model** - `ConwayResearch/Underdog-Bark-3.0-Clean` at revision `6d34ed8639b2b9a33e764acf06748519bbb950cf` (2026-10-15T07:16:00Z), the last revision under CC BY 4.0
- **Default download** - `codingSalafi/akoway-bark-3.0-clean-onnx`, `fast/` set, at revision `4be3a531cc981843978fbb4ba20bf85de60091f3`, the default entry in `jupyterlab_dictation_extension/models.py`
- **Model list** - the dictation settings offer a list of models, and the project keeps the list updated
- **Runtime** - onnxruntime on the CPU, without PyTorch
- **Conversion** - the project converts a listed model to ONNX when its free revision has no ONNX export
- **Language** - English only
- **Fillers** - removed from the text
- **Weights** - the extension ships no model weights; the chosen model downloads from its source repository on first use, at its pinned revision
- **Attribution** - CC BY 4.0 requires the model name, author, licence and link; the model list in the settings carries them
- **Hosted conversion** - an ONNX copy that the project converts and hosts is a redistribution and carries the same attribution

## 2. Candidate models

| Model id                                                                                                   | Task                                         | Licence, pinned revision   | Size                                         | ONNX export, revision                                                                                              | CPU runtime                                                             | Fillers                                                                   |
| ---------------------------------------------------------------------------------------------------------- | -------------------------------------------- | -------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| [ConwayResearch/Underdog-Bark-3.0-Clean](https://huggingface.co/ConwayResearch/Underdog-Bark-3.0-Clean)    | speech-to-text, English                      | CC BY 4.0 at `6d34ed8639`  | `model.bark` 179,458,613 bytes               | `codingSalafi/akoway-bark-3.0-clean-onnx` `4be3a531cc`; `velddev/Underdog-Bark-3.0-Clean-sherpa-onnx` `bdcbdca055` | onnxruntime; sherpa-onnx; Conway: PyTorch `bark_loader.py`              | removes "um", "uh", "you know", "I mean", false starts and repeated words |
| [ConwayResearch/Underdog-Bark-3.0](https://huggingface.co/ConwayResearch/Underdog-Bark-3.0)                | speech-to-text, English                      | CC BY 4.0 at `85db2ad18a`  | `model.bark` 163,398,645 bytes               | `ai-ecoverse/Underdog-Bark-3.0-ONNX` `31f3aba9dd`; `velddev/Underdog-Bark-3.0-sherpa-onnx` `3ae3af1a7a`            | onnxruntime; sherpa-onnx; Conway: PyTorch `bark_loader.py`              | keeps                                                                     |
| [ConwayResearch/Underdog-Bark-3.0-Plus](https://huggingface.co/ConwayResearch/Underdog-Bark-3.0-Plus)      | speech-to-text, English                      | CC BY 4.0 at `d4fab2f8b9`  | `model.bark` 179,524,845 bytes               | `velddev/Underdog-Bark-3.0-Plus-sherpa-onnx` `5f95a80a9d`                                                          | sherpa-onnx                                                             | keeps                                                                     |
| [ConwayResearch/Underdog-Bark-3.0-Pro](https://huggingface.co/ConwayResearch/Underdog-Bark-3.0-Pro)        | speech-to-text, English                      | CC BY 4.0 at `4b5c51e04a`  | `model.safetensors` bf16 1,254,196,636 bytes | `codingSalafi/akoway-bark-3.0-pro-onnx` `941ff2f4b3`                                                               | onnxruntime; Conway: transformers `ParakeetForTDT`                      | keeps                                                                     |
| [ConwayResearch/bark-0.6B-4bit-v2.0](https://huggingface.co/ConwayResearch/bark-0.6B-4bit-v2.0) (Bark 2.0) | speech-to-text, English                      | CC BY 4.0 at `0d5f814105`  | `onnx/` about 487 MB                         | Conway, in the same repository                                                                                     | onnx-asr on onnxruntime                                                 | removes                                                                   |
| [ConwayResearch/Underdog-Bark-0.8B-1.0](https://huggingface.co/ConwayResearch/Underdog-Bark-0.8B-1.0)      | speech-to-text, language not stated          | Apache-2.0 at `70c321fcd8` | `model.safetensors` 708,236,945 bytes        | none                                                                                                               | MLX 4-bit, Apple Silicon only                                           | unknown                                                                   |
| [nvidia/parakeet-tdt-0.6b-v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)                          | speech-to-text, 25 European languages        | CC BY 4.0                  | `model.safetensors` 2,508.3 MB               | `istupakov/parakeet-tdt-0.6b-v3-onnx` `8f23f0c03c`, int8 encoder 652 MB                                            | onnx-asr on onnxruntime                                                 | keeps                                                                     |
| [openai/whisper-large-v3-turbo](https://huggingface.co/openai/whisper-large-v3-turbo)                      | speech-to-text and translation, multilingual | MIT                        | `model.safetensors` 1,617.8 MB               | not checked                                                                                                        | faster-whisper, CTranslate2 int8 (the current runtime of the extension) | drops some                                                                |

- **Licence switch** - each Conway Bark repository changed to CC BY-NC 4.0 in one commit on 2026-11-05; the Conway revisions in the table are the commits right before it
- **Weights unchanged** - the switch commits changed only README, NOTICE and LICENSE files; every weight file has the same LFS sha256 before and after
- **Irrevocable grant** - CC BY 4.0 section 2(a)(1) grants an "irrevocable license"
- **Export licences** - every community ONNX export in the table is CC BY 4.0

## 3. ONNX copies of Clean

- **akoway export** - `codingSalafi/akoway-bark-3.0-clean-onnx`, first commit 2026-10-30, before the switch; `LICENSE-NOTICE.txt` reproduces the Clean NOTICE
- **akoway source revision** - the card names none; `model.bark` is byte-identical in every Clean revision (sha256 `b67ca90d94b79a36af4616f1cb3f241884925de7aa9f3e673a8d5c6c4cfd3436`)
- **akoway files** - `preprocessor.onnx`, `encoder.int8.onnx`, `decoder.onnx`, `joiner.onnx` and `tokens.txt`, Brotli-compressed; `fast/` holds an accuracy_level-4 variant
- **akoway size** - the root set is a 243 MB download and unpacks to 705 MB, per its card
- **akoway runtime** - onnxruntime 1.32.0, numpy 2.5.5 and brotli 1.2.1, all installed in `/opt/conda`, plus a greedy TDT loop of about 30 lines from Akoway `tools/bark-onnx/compare_onnx.py` (MIT)
- **akoway accuracy** - the root set gives 74/74 transcripts identical to `bark_loader.py`, per its card
- **akoway load** - loading `fast/` straight from the `.br` files took 10.7 s wall, 7.2 s of it decompressing the encoder, with a peak RSS of 2.0 GB
- **velddev export** - `velddev/Underdog-Bark-3.0-Clean-sherpa-onnx`, converted from Clean `6d34ed8639`, unofficial, 685 MB download
- **velddev accuracy** - 184 of 210 clips with the same text as PyTorch, per its card

## 4. ONNX conversion

- **No official path** - transformers 5.19.0 has no `transformers.onnx` module, optimum-onnx has no Parakeet config, and the onnx-asr guide exports Parakeet only through NeMo `model.export()`
- **Missing packages** - `onnx`, `onnxscript` and `constriction` are missing here; both exporters of torch 2.14.1 need `onnx`, and unpacking the entropy-coded `model.bark` needs `constriction`
- **Community scripts** - velddev `convert-bark.py` (CC BY 4.0) and Akoway `tools/bark-onnx/export_bark_onnx.py` (MIT) export with `torch.onnx.export(dynamo=False)` at opset 17

## 5. CPU timings

- **Fixture** - `jupyterlab_dictation_extension/tests/data/librispeech-1272-128104-0000.wav`, 5.86 s of English read speech, 16 kHz mono
- **Host** - Threadripper PRO 7975WX, 64 logical CPUs, `CUDA_VISIBLE_DEVICES=''`, three runs per row
- **Load** - the load average in the table makes the absolute times higher than on an idle host

| Build, revision                                         | Runtime                                    | Threads |       Wall time |        CPU time | Model load | Load average |
| ------------------------------------------------------- | ------------------------------------------ | ------: | --------------: | --------------: | ---------: | -----------: |
| akoway Clean `fast/`, `4be3a531cc`                      | onnxruntime 1.32.0                         |       4 |   0.620-0.893 s |   2.354-2.625 s |     2.68 s |      134-156 |
| akoway Clean `fast/`, `4be3a531cc`                      | onnxruntime 1.32.0                         |       1 |   0.957-1.172 s |   0.766-0.859 s |     2.68 s |      134-156 |
| akoway Clean root set, `4be3a531cc`                     | onnxruntime 1.32.0                         |       4 |   2.163-2.388 s |   6.601-7.211 s |     2.37 s |      134-156 |
| velddev Clean int8, `bdcbdca055`                        | sherpa-onnx 1.13.8                         |       4 |   0.594-0.808 s |   1.749-2.387 s |     3.40 s |      134-156 |
| Bark 2.0 ONNX, `0d5f814105`                             | onnx-asr 0.12.0, onnxruntime 1.32.0        |       4 |   0.914-1.142 s |   3.818-4.250 s |     1.93 s |      134-156 |
| Bark 3.0 Pro, `d87f288a9a`                              | torch 2.14.1, transformers 5.19.0, float32 |       4 |   1.714-2.092 s |   4.767-5.523 s |     8.11 s |      133-162 |
| Whisper large-v3-turbo, mobiuslabsgmbh conversion, int8 | faster-whisper 1.2.1, CTranslate2 4.9.1    |       4 | 11.795-13.119 s | 27.177-29.034 s |     5.06 s |      133-162 |

- **Default thread count** - the ONNX runtimes at all cores gave no lower latency and used 21-81 CPU s per clip; PyTorch at its default 32 threads ran 2.5-3.5x slower than at 4 threads

## 6. Error rates

| Model                             | Benchmark                                                                                      | Reference | WER %                                                        | Source                  |
| --------------------------------- | ---------------------------------------------------------------------------------------------- | --------- | ------------------------------------------------------------ | ----------------------- |
| Bark 3.0 Clean                    | DisfluencySpeech test, 250 clips                                                               | cleaned   | 4.08                                                         | [Clean card][clean]     |
| Bark 3.0 Clean                    | DisfluencySpeech test, 250 clips                                                               | verbatim  | 13.85                                                        | [Clean card][clean]     |
| Bark 3.0 Clean                    | Open ASR, 7 English sets, scored by Conway                                                     | standard  | test-clean 1.71, test-other 3.78, average 5.83               | [Clean card][clean]     |
| akoway Clean, root set            | 74 LibriSpeech clean clips and 1 noisy dictation recording                                     | standard  | 4.43; `bark_loader.py` 4.43                                  | [akoway card][akoway]   |
| akoway Clean, `fast/` set         | 74 LibriSpeech clean clips                                                                     | standard  | not reported; 70 of 74 transcripts identical to the root set | [akoway card][akoway]   |
| velddev Clean, sherpa-onnx int8   | 210 clips: 108 assistant commands, 14 assistant clips, 15 hard names, 73 LibriSpeech dev-clean | standard  | 6.16; `bark_loader.py` 6.21                                  | [velddev card][velddev] |
| Bark 3.0                          | DisfluencySpeech test, 250 clips                                                               | verbatim  | 3.15                                                         | [Bark 3.0 card][b30]    |
| Bark 3.0                          | DisfluencySpeech test, 250 clips                                                               | cleaned   | 16.53                                                        | [Clean card][clean]     |
| Bark 3.0                          | Open ASR, 7 English sets, scored by Conway                                                     | standard  | test-clean 1.89, test-other 4.08, average 4.94               | [Bark 3.0 card][b30]    |
| Bark 3.0 Plus                     | DisfluencySpeech test, 250 clips                                                               | verbatim  | 3.21                                                         | [Plus card][plus]       |
| Bark 3.0 Plus                     | Open ASR, 7 English sets, scored by Conway                                                     | standard  | test-clean 1.71, test-other 3.82, average 4.76               | [Plus card][plus]       |
| Bark 3.0 Pro                      | DisfluencySpeech test, 250 clips                                                               | verbatim  | 2.95                                                         | [Pro card][pro]         |
| Bark 3.0 Pro                      | Open ASR, 7 English sets, scored by Conway                                                     | standard  | test-clean 1.38, test-other 3.11, average 4.29               | [Pro card][pro]         |
| Bark 2.0, MLX 4-bit               | DisfluencySpeech test, 250 clips                                                               | cleaned   | 3.79                                                         | [Bark 2.0 card][b20]    |
| Bark 2.0                          | DisfluencySpeech test, 250 clips                                                               | cleaned   | 3.83                                                         | [Clean card][clean]     |
| Bark 2.0                          | DisfluencySpeech test, 250 clips                                                               | verbatim  | 13.01                                                        | [Clean card][clean]     |
| Bark 2.0                          | Open ASR, 7 English sets, scored by Conway                                                     | standard  | test-clean 2.94, test-other 5.21, average 7.48               | [Clean card][clean]     |
| Bark 0.8B 1.0                     | none                                                                                           | -         | not reported                                                 | [0.8B card][b08]        |
| Parakeet TDT 0.6B v3, NeMo FP32   | DisfluencySpeech test, 250 clips                                                               | cleaned   | 16.57                                                        | [Bark 2.0 card][b20]    |
| Parakeet TDT 0.6B v3              | Open ASR, 8 English sets with TED-LIUM v3                                                      | standard  | test-clean 1.93, test-other 3.59, average 6.34               | [NVIDIA card][parakeet] |
| Parakeet TDT 0.6B v3              | Open ASR, 7 English sets, leaderboard row of 2026-10-09                                        | standard  | test-clean 1.52, test-other 3.13, average 4.94               | [Clean card][clean]     |
| Whisper large-v3-turbo, CUDA BF16 | DisfluencySpeech test, 250 clips                                                               | cleaned   | 10.21                                                        | [Bark 2.0 card][b20]    |
| Whisper large-v3-turbo            | Open ASR, 7 English sets, leaderboard row of 2026-10-09                                        | standard  | test-clean 2.13, test-other 3.71, average 6.58               | [Clean card][clean]     |
| Whisper large-v3-turbo            | none                                                                                           | -         | not reported                                                 | [Whisper card][whisper] |

[clean]: https://huggingface.co/ConwayResearch/Underdog-Bark-3.0-Clean/blob/6d34ed8639b2b9a33e764acf06748519bbb950cf/README.md
[akoway]: https://huggingface.co/codingSalafi/akoway-bark-3.0-clean-onnx/blob/4be3a531cc981843978fbb4ba20bf85de60091f3/README.md
[velddev]: https://huggingface.co/velddev/Underdog-Bark-3.0-Clean-sherpa-onnx/blob/bdcbdca05592e01e075a7a0179fe57ef0ccb50d5/README.md
[b30]: https://huggingface.co/ConwayResearch/Underdog-Bark-3.0/blob/85db2ad18ab41e534a222ee253c29191d77ed919/README.md
[plus]: https://huggingface.co/ConwayResearch/Underdog-Bark-3.0-Plus/blob/d4fab2f8b95681e5ad3cfb4e8c5f4e0c009b3deb/README.md
[pro]: https://huggingface.co/ConwayResearch/Underdog-Bark-3.0-Pro/blob/4b5c51e04aa8d16dda9ecdff71bc29f7360149e4/README.md
[b20]: https://huggingface.co/ConwayResearch/bark-0.6B-4bit-v2.0/blob/0d5f814105042fe801bb019dbf34b4e6f7d3eae6/README.md
[b08]: https://huggingface.co/ConwayResearch/Underdog-Bark-0.8B-1.0/blob/70c321fcd8df1afbc7d632e63d6af508e3fa38f4/README.md
[parakeet]: https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3/blob/541d1f99c6b0c3cd0b11a95167540bb8edefd82b/README.md
[whisper]: https://huggingface.co/openai/whisper-large-v3-turbo/blob/41f01f3fe87f28c78e2fbf8b568835947dd65ed9/README.md

- **Cleaned reference** - the DisfluencySpeech cleaned transcripts leave out fillers and abandoned starts, so a filler-removing model scores low against them and a verbatim model scores low against the verbatim ones
- **Comparability** - only figures from the same benchmark and the same source are comparable
- **Project fixture** - on the section 5 fixture every build returned every word of the reference text; the only differences were "Mr." for "Mister", punctuation and capitals

## 7. Open items

- **Hosting** - the location of a project-hosted conversion is open
- **Revision availability** - a pinned revision stays downloadable only while its publisher keeps the git history
- **"em"** - the Clean card does not name "em", so its removal is not documented
- **Filler test** - filler removal is untested here, because the only fixture is fluent read speech without fillers

## 8. Sources

- <https://huggingface.co/ConwayResearch/Underdog-Bark-3.0-Clean/blob/6d34ed8639b2b9a33e764acf06748519bbb950cf/NOTICE>
- <https://huggingface.co/codingSalafi/akoway-bark-3.0-clean-onnx/blob/4be3a531cc981843978fbb4ba20bf85de60091f3/LICENSE-NOTICE.txt>
- <https://huggingface.co/velddev/Underdog-Bark-3.0-Clean-sherpa-onnx/blob/bdcbdca05592e01e075a7a0179fe57ef0ccb50d5/README.md>
- <https://huggingface.co/ConwayResearch/bark-0.6B-4bit-v2.0/blob/0d5f814105042fe801bb019dbf34b4e6f7d3eae6/onnx/LICENSE>
- <https://huggingface.co/api/models/ConwayResearch/Underdog-Bark-3.0/commits/main>
- <https://creativecommons.org/licenses/by/4.0/legalcode.txt>
