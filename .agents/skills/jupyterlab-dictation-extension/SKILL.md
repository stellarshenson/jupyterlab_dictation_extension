---
name: jupyterlab-dictation-extension
description: Start and stop dictation (speech to text in the user's JupyterLab browser tab), set up its speech model, reset it, change its settings, transcribe an audio or video file to text, and speak text in per-chat voice profiles (cloned, preset or described VelvetVoice voices, the LavaSR enhancer, VoiceFixer reference cleaning), through the `jupyterlab-dictation` CLI of jupyterlab_dictation_extension. Use when the user asks to start or stop dictation, to dictate into JupyterLab, to download, initialise or reset the dictation model, to change the dictation settings, to transcribe a recording or a video file, to speak text aloud or clone a voice from a clip, or to check, configure or use the voice models.
---

# jupyterlab-dictation
Talks to the lab's own Jupyter server. The browser tab listens; the text lands where the user types. Commands, flags, output: `jupyterlab-dictation --help`, `jupyterlab-dictation <command> --help`. Read first.

## Common invocations
```bash
jupyterlab-dictation start                      # then stop; the text goes where the focus is
jupyterlab-dictation init --model nemotron-streaming-en-0.6b --accept-licence  # only after the user accepts
jupyterlab-dictation config punctuation false   # off: no model marks, no end mark
jupyterlab-dictation reset --model bark-3.0-clean  # deletes the files; ask first
rec -q -t wav - trim 0 10 | jupyterlab-dictation transcribe -   # microphone to the transcript on stdout
jupyterlab-dictation voice configure --model core --accept-licence  # only after the user accepts; also enhancer, refenhancer
jupyterlab-dictation voice profile add chat-42 --voice anna   # ready; with no voice option: unconfigured
jupyterlab-dictation voice speak --profile chat-42 --text "Hello"   # no --profile: the default profile, else the saved defaults
```

## Rules
- Licence belongs to the user: `init` prints the transcription model's licence, `voice configure` the VelvetVoice licence - Apache-2.0 code, CC-BY-4.0 weights; the VoiceFixer `refenhancer` has its own, MIT code, CC-BY-4.0 weights, accepted apart; ask, and pass `--accept-licence` only after a yes. Never accept for them. `reset` deletes the model and its self-test; only a fresh `init` restores it - ask first
- `start` writes where the focus is, in the tab that has it. Tell the user to click into the target first; typed in a JupyterLab terminal, it dictates into that terminal. The microphone stays on until `stop`, a key press or the tab's stop button; stop when done
- `jupyterlab-dictation models` and `GET <base>/jupyterlab-dictation-extension/voice/status` report both sides: each transcription model with downloaded, initialised and usable, and the voice core, enhancer and refenhancer groups with files, state, size and usable, each with its own download's bytes or error - the groups download at the same time - plus onnxruntime, licence acceptance per licensor and the enhancer flag; `jupyterlab-dictation voice status` prints the voice section alone. `--json` prints JSON
- `transcribe FILE` needs no lab and writes a text file; `-` reads standard input and prints the transcript. The model must have passed its self-test, and `--force` overwrites an existing output
- Speak in a per-chat profile, ready when its voice is complete: `voice profile add NAME` with `--voice PRESET` (the 27 names `voice speak --help` lists) or `--describe TEXT`; for a clip, `voice clip upload PATH` prints the clip id and its numbered candidates with their seconds, then `voice profile set NAME --clip-id ID --candidate N`, or `--full-ref` for the whole clip. A profile with no voice, or a clip with no part, is unconfigured: it cannot speak or be the default. `set` changes only the options given - `voice profile set NAME --pitch 0.85` lowers the voice by that frequency ratio, the length kept, where a new profile takes 1.0, no change; `voice profile default NAME` moves the default, `voice profile list` shows each status and the default, `voice profile delete NAME` passes a deleted default to the next profile. Then `voice speak --profile NAME --text "REPHRASED" --style "STYLE"`: rephrase the text in the style that applies - the user's hint, else the profile's stored style (`voice profile list` shows it), else neutral - and keep the hint at most 100 words. Different chats may use different voices; `--voice`, `--describe`, `--clip`, `--speed`, `--pitch`, `--enhancer/--no-enhancer`, `--normalise/--no-normalise` and `--ref-enhance/--no-ref-enhance` (VoiceFixer cleans a clip reference first) override a profile for that call only. The WAV is enqueued on the audio extension player's queue, so speech never mixes with audio already playing. Write mathematics in LaTeX inside dollar delimiters, `$x^2 + y^2 = z^2$`, so it is rewritten to words; math outside the delimiters is spoken as written
- The server keeps a clip upload as received, beside its decoded copy, while a profile or the saved defaults reference it; once none does - its profile deleted or its clip replaced - it goes to the trash, or is deleted when the server's delete-to-trash setting is off. Re-adding a deleted profile's name does not restore its clip: upload it again. `voice profile export NAME --output FILE.zip` writes a profile and its clip to one zip to back it up or move it to another machine; `voice profile import FILE.zip` creates it there, and `--force` replaces a name the server already holds
<!-- improved 2026-12-01 | body 242→295w / 17→29L | benchmark n/a (not-requested) | via improve-skill -->
<!-- improved 2026-12-07 | body 381→457w / 29→29L | benchmark n/a (not-requested) | via improve-skill -->
