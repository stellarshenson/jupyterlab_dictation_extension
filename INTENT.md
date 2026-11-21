# jupyterlab_dictation_extension

This extension turns the user's speech into text in JupyterLab (dictation). It takes the microphone audio from `jupyterlab_audio_extension` and transcribes it with a speech recognition model. The Star Colonel ordered it on 2026-11-21.

## Requirements

- Audio comes from `private/jupyterlab/jupyterlab_audio_extension`, which already captures the browser microphone and delivers it to the server. This extension uses that extension and does not capture the microphone a second way. How it reaches that audio (the server-side source, a shared API, a dependency) is for this project to find out
- The operation is simple: speech in, text out, written where the user is typing
- A button starts and stops dictation
- A key or key combination starts dictation, in two modes:
  - toggle: press once to start, press again to stop
  - push-to-transcribe: dictation runs while the key is held and stops when it is released
- The keys are JupyterLab key bindings, so the user can change them in the Keyboard Shortcuts settings. The extension ships a default binding that works out of the box
- A visible cue on the screen shows that dictation is running, for the whole time it runs

## Model

- The Star Colonel asked for "the best Bark model". Bark (Suno) is a text-to-speech model: it produces speech from text and cannot transcribe speech. Before choosing a model, ask the Star Colonel which speech-to-text model to use, and bring a short comparison of the strongest open-weight candidates that run on this workstation's GPUs (the `my-gpu` skill lists them)
- The mockup below does not depend on the model; do it first

## Mockup

- After the init tasks, build a mockup with the `artefact` skill (page type: mockup) and hand it over through the platform notification, as that skill does
- 10 to 20 different variants, covering together: where the dictation button sits and how it looks, how the toggle and push-to-transcribe modes are shown, the default key binding, and the screen cue that dictation is running (and how it differs between the two modes)
- Each variant is labelled so the Star Colonel can name his choice or combine parts of several in his comments on the page
- Write no extension code for the feature until the Star Colonel has chosen from the mockup and answered the model question

## Figure out in this project

- Where the transcribed text goes: the focused editor, notebook cell, terminal or input field, and what happens when nothing that takes text has focus
- Whether transcription runs on the server (a model loaded by the server extension) or in another process, and how it starts and stops with dictation
- Which default key binding does not collide with JupyterLab, the browser or the terminal
