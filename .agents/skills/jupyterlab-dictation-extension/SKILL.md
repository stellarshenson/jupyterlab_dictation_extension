---
name: jupyterlab-dictation-extension
description: Start and stop dictation (speech to text in the user's JupyterLab browser tab), set up its speech model, reset it, change its settings, and transcribe an audio or video file to text, through the `jupyterlab-dictation` CLI of jupyterlab_dictation_extension. Use when the user asks to start or stop dictation, to dictate into JupyterLab, to download, initialise or reset the dictation model, to change the dictation settings, or to transcribe a recording or a video file.
---

# jupyterlab-dictation

Talks to the lab's own Jupyter server. The browser tab listens; the text lands where the user types. Commands, flags, output: `jupyterlab-dictation --help`, `jupyterlab-dictation <command> --help`. Read first.

## Common invocations
```bash
jupyterlab-dictation start
jupyterlab-dictation stop
jupyterlab-dictation init --model nemotron-streaming-en-0.6b --accept-licence  # only after the user accepts
jupyterlab-dictation config                     # every setting as KEY: VALUE
jupyterlab-dictation config punctuation false   # off: no model marks, no end mark
jupyterlab-dictation reset --model bark-3.0-clean  # deletes the files; ask first
rec -q -t wav - trim 0 10 | jupyterlab-dictation transcribe -   # microphone to the transcript on stdout
jupyterlab-dictation transcribe talk.mp4 --model nemotron-streaming-en-0.6b --output notes.txt --force
```

## Rules

- Licence belongs to the user: show what `init` prints, ask, pass `--accept-licence` only after a yes. Never accept for them
- `reset` deletes the model and its self-test; only a fresh `init` restores it. Ask first
- `start` writes where the focus is, in the tab that has it. Tell the user to click into the target first; typed in a JupyterLab terminal, it dictates into that terminal
- Text never comes back to the CLI; the microphone stays on until `stop`, a key press or the tab's stop button. Stop when done
- `transcribe FILE` needs no lab and writes a text file; `-` reads standard input and prints the transcript. The model must have passed its self-test, and `--force` overwrites an existing output
<!-- improved 2026-12-01 | body 242→295w / 17→29L | benchmark n/a (not-requested) | via improve-skill -->
