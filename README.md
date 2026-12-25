# jupyterlab_dictation_extension

[![GitHub Actions](https://github.com/stellarshenson/jupyterlab_dictation_extension/actions/workflows/build.yml/badge.svg)](https://github.com/stellarshenson/jupyterlab_dictation_extension/actions/workflows/build.yml)
[![npm version](https://img.shields.io/npm/v/@stellarshenson/jupyterlab-dictation-extension.svg)](https://www.npmjs.com/package/@stellarshenson/jupyterlab-dictation-extension)
[![PyPI version](https://img.shields.io/pypi/v/jupyterlab-dictation-extension.svg)](https://pypi.org/project/jupyterlab-dictation-extension/)
[![Total PyPI downloads](https://static.pepy.tech/badge/jupyterlab-dictation-extension)](https://pepy.tech/project/jupyterlab-dictation-extension)
[![JupyterLab 4](https://img.shields.io/badge/JupyterLab-4-orange.svg)](https://jupyterlab.readthedocs.io/en/stable/)
[![Brought To You By KOLOMOLO](https://img.shields.io/badge/Brought%20To%20You%20By-KOLOMOLO-00ffff?style=flat)](https://kolomolo.com)
[![Donate PayPal](https://img.shields.io/badge/Donate-PayPal-blue?style=flat)](https://www.paypal.com/donate/?hosted_button_id=B4KPBJDLLXTSA)

Dictation for JupyterLab: speak, and the transcribed text appears where you are typing. The extension takes the microphone audio that [jupyterlab_audio_extension](https://github.com/stellarshenson/jupyterlab_audio_extension) delivers to the server and transcribes it with a speech-to-text model.

<p>
  <img src=".resources/screenshot-audio-panel.png" alt="Audio settings panel with the Transcription and Voice generation cards" width="32%">
  <img src=".resources/screenshot-settings.png" alt="Dictation Extension settings in the Settings Editor" width="32%">
  <img src=".resources/screenshot-recording.png" alt="Dictation running in a notebook cell with grey draft words and the red floating panel" width="32%">
</p>

## Features

- Speech to text: your words are written where you type - a notebook cell or code editor, the terminal, a text input or textarea, or an editable field such as a chat message box, also in a page of the lab's own address open in a lab tab - with no pause needed
- Grey draft: words not yet final show in grey; only final text is written
- Spoken punctuation: say comma, full stop or new line to write that mark
- Spoken numbers and letters: a count is written as digits and spoken letters join into an acronym; a price stays words
- Button and key: the audio status section button or Ctrl+Shift+Space toggles dictation
- Transcription card: the audio settings panel lists each model's name, licence and download size
- Download and Reset: Download opens the initialisation dialog; Reset deletes a model's files
- No top-bar button: the top bar and the View menu hold no dictation item
- Any-key stop: any key press stops dictation; Enter then reaches the place you type
- Terminal finishing phrases: in the Transcription card under Send transcription for execution, the phrases one per line with an Add phrase button and a delete button on each line, an enable switch, a key from Enter, Shift+Enter, Ctrl+Enter and Cmd+Enter or a key combination recorded with Record key (Escape cancels the recording; Ctrl+C is refused because it stops the running command), and a continue switch on by default; say any listed phrase as the last words in a terminal to send the key and run the command, and the phrase is not written; an empty line is ignored; each phrase matches with commas, other punctuation and any capitalisation; dictation continues after the phrase unless the continue switch is off; switching the Send transcription for execution switch off disables and dims the Phrase, Key to send and Continue controls below it
- Configurable keys: change the binding in Settings → Keyboard Shortcuts
- Floating panel: while dictation runs, a red panel shows a timer, a voice waveform and a stop button
- Pause during playback: while audio plays through the audio extension's player (TTS speech from the voice generation models or `jupyterlab-dictation voice speak`), dictation pauses without stopping and the floating panel shows Paused in amber; dictation resumes automatically when playback ends and the audio played is not transcribed; Stop playback on start still stops any playback present when dictation starts
- One microphone path: audio comes only from `jupyterlab_audio_extension`
- Voice generation: local text-to-speech with VelvetVoice small on the CPU, without PyTorch
- Voice profiles: named voice profiles, one marked default, chosen per chat; a profile can be renamed without losing its voice, clip or default
- Voice sources: clone a voice from a clip, pick one of 27 presets, or describe one
- Speed and pitch: per profile, 1.0 by default
- Enhancers: optional LavaSR enhancer and VoiceFixer reference cleaning, each downloaded after licence acceptance; the voice models download at the same time
- Voice commands: `jupyterlab-dictation voice` reports status, downloads models, speaks text and manages profiles
- Profile portability: `voice profile export` writes a profile and its clip to one zip; `voice profile import` creates it on another machine
- Style hint: a per-profile hint the assistant uses to phrase the speech; it never changes the literal text, and `voice speak` with a styled profile speaks only text declared rephrased with `--style` or kept with `--keep-text`

## Requirements

- JupyterLab >= 4.7.0
- `jupyterlab_audio_extension`, which captures the browser microphone and delivers the audio to the server
- `parec` (PulseAudio utilities) and `setpriv` (util-linux) on the server

## Speech models

The Transcription card and the settings offer two models; both transcribe English on the server's CPU.

The default model is [Underdog Bark 3.0 Clean](https://huggingface.co/ConwayResearch/Underdog-Bark-3.0-Clean/tree/6d34ed8639b2b9a33e764acf06748519bbb950cf) by Conway Research, in the ONNX conversion by codingSalafi ([codingSalafi/akoway-bark-3.0-clean-onnx](https://huggingface.co/codingSalafi/akoway-bark-3.0-clean-onnx/tree/4be3a531cc981843978fbb4ba20bf85de60091f3)), licensed under [CC BY 4.0](https://huggingface.co/codingSalafi/akoway-bark-3.0-clean-onnx/blob/4be3a531cc981843978fbb4ba20bf85de60091f3/LICENSE-NOTICE.txt). It runs through onnxruntime and leaves out filler words.

The second model is [NVIDIA Nemotron Speech Streaming EN 0.6B](https://huggingface.co/nvidia/nemotron-speech-streaming-en-0.6b), in the int8 ONNX export by Fangjun Kuang of sherpa-onnx ([csukuangfj2/sherpa-onnx-nemotron-speech-streaming-en-0.6b-560ms-int8-2026-04-25](https://huggingface.co/csukuangfj2/sherpa-onnx-nemotron-speech-streaming-en-0.6b-560ms-int8-2026-04-25/tree/52056fdc070914a48dcd68b31b44d6a6f5b85902)). It is licensed by NVIDIA Corporation under the [NVIDIA Open Model License](https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license/). It reads the audio as one continuous stream and keeps its state for the whole dictation, also through pauses.

- **Pinned revision** - each model's files download from one fixed revision, `4be3a531cc981843978fbb4ba20bf85de60091f3` for Bark and `52056fdc070914a48dcd68b31b44d6a6f5b85902` for Nemotron, never from a branch
- **First use** - the extension ships no weights; the first start of dictation with a model opens a dialog that names the model, its author, its licence and the download size, about 243 MB for Bark and 662 MB for Nemotron; the model downloads only after you click Accept licence and download
- **Self-test** - after the download the dialog loads the model and transcribes a LibriSpeech sample (CC BY 4.0); Start dictation shows once the transcript matches, and the dialog returns on every start until a self-test has passed
- **Loading** - a model loads on the first start of dictation, which takes a few seconds and shows a notification; a model unused for more than an hour loads again on the next start

## Settings

In Settings → Settings Editor → Dictation Extension:

- **Speech model** (`model`) - the model from the extension's list; a model that has not passed initialisation opens the initialisation dialog on the next start
- **Language** (`language`) - the language you speak, one the chosen model supports; both models support English (`en`) alone, and choosing a model without the saved language changes the language to one it supports
- **Dictation button in the audio status section** (`statusButton`) - on by default; off removes the status section button
- **Punctuation recognition** (`punctuation`) - on by default; off writes no marks the model recognises and no automatic full stop at the end of a dictation, while spoken punctuation words still write their marks
- **Stop playback on start** (`stopPlayback`) - on by default; a start of dictation stops every playing and paused file of the audio extension's player; off leaves playback running
- **Keep generated WAVs** (`retainWavs`) - off by default; on keeps generated speech WAVs under the lab contents root
- **Keep generated WAVs for (hours)** (`retainHours`) - the keep time in hours, 1 to 72 and 72 by default
- **Send transcription for execution** (`terminalFinishPhrases`) - a list of phrases, empty by default; the words of any listed phrase as the last words of terminal dictation send the finishing key and run the command, and the phrase itself is not written; `jupyterlab-dictation config terminalFinishPhrases '["please execute command", "run it"]'` sets the list; dictation continues unless the continue switch is off; with the enable switch off, the Phrase, Key to send and Continue controls below it are disabled and dimmed
- **Single finishing phrase (replaced)** (`terminalFinishPhrase`) - the one phrase of earlier releases; a phrase saved here is moved into `terminalFinishPhrases` once and this field is left empty
- **Terminal finishing key** (`terminalFinishKey`) - the key sent after the finishing phrase: `enter` by default, `shift+enter`, `ctrl+enter`, `cmd+enter`, or a recorded key combination such as `ctrl+j` (the modifiers `ctrl`, `alt`, `shift`, `cmd` in that order, then the key, joined by `+`), which sends what the terminal receives for that key press; `ctrl+c` is refused because it stops the running command
- **Enable terminal finishing phrase** (`terminalFinishEnabled`) - on by default; off keeps the phrase saved and types it as ordinary text without sending a key
- **Continue transcription after the finishing phrase** (`terminalFinishContinue`) - on by default; when on, dictation continues after the finishing phrase runs the command; off finishes dictation as before

### Voice output

A generated speech WAV is streamed to the audio extension's player from memory, so WAVs are not kept by default. If the installed player cannot play from memory, the extension writes a temporary WAV under the lab contents root, enqueues it and deletes it once the player has started it; a speech that never starts leaves the file to the next server start. With **Keep generated WAVs** (`retainWavs`) on, each WAV stays under `.jupyterlab-dictation-voice/outputs` in the lab contents root for the keep time: 72 hours by default and at most 72, and older WAVs are pruned when the server starts and after each kept speech.

## Command line

`jupyterlab-dictation` reaches the running lab's own server: `init` prints the model's licence and, with `--accept-licence`, downloads and self-tests the model; `config` prints or sets the settings above; `reset` deletes a model's files; `start` starts dictation in the JupyterLab tab that has the focus, and `stop` stops it. `transcribe FILE` runs locally, with no lab needed: it decodes any audio or video file ffmpeg reads - mp3, mp4, m4a, ogg and the rest - and writes the transcript to a text file with `.txt` in place of the input suffix, or to `--output`; an existing file is refused without `--force`. `FILE` `-` reads standard input and prints the transcript on standard output unless `--output` names a file, so a recording pipe works: `rec -q -t wav - trim 0 10 | jupyterlab-dictation transcribe -`. `--model` and `--language` override the dictation settings of a reachable lab, and the model must have passed its self-test. `jupyterlab-dictation --help` and `jupyterlab-dictation <command> --help` describe every flag, output and refusal.

## Agent Skill

`.agents/skills/jupyterlab-dictation-extension/SKILL.md` tells an AI assistant how to drive the `jupyterlab-dictation` CLI. It carries the rules `--help` cannot state; the command reference stays in `--help`.

The skill ships in the repository and in the wheel, at `<sys.prefix>/share/jupyter/agents/skills/jupyterlab-dictation-extension/SKILL.md`. One of the two links below makes it readable:

```bash
# After pip install, with the Python that runs the lab
mkdir -p ~/.agents/skills && ln -sfn "$(python -c 'import sys; print(sys.prefix)')/share/jupyter/agents/skills/jupyterlab-dictation-extension" ~/.agents/skills/jupyterlab-dictation-extension

# From a clone, into Claude Code
ln -sfn "$PWD/.agents/skills/jupyterlab-dictation-extension" ~/.claude/skills/jupyterlab-dictation-extension
```

## Install

To install the extension, execute:

```bash
pip install jupyterlab_dictation_extension
```

After installing or upgrading in a running lab, restart JupyterLab, then reload its browser page. After a first install, on a page loaded before the restart, the status section button and the Transcription card are absent and Ctrl+Shift+Space starts nothing.

## Uninstall

To remove the extension, execute:

```bash
pip uninstall jupyterlab_dictation_extension
```
