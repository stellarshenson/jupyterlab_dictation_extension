# Changelog

<!-- <START NEW CHANGELOG ENTRY> -->

## [0.8.61] - 2026-11-30

First release.

### Added

- Dictation into the focused notebook cell, file editor, terminal or text field: the words show first in a grey draft and are then written with their punctuation, with no pause or stop needed
- Two speech models that run on the server's CPU: Underdog Bark 3.0 Clean, the default, and NVIDIA Nemotron Speech Streaming EN 0.6B; each downloads from a pinned revision only after its licence is accepted, and passes a self-test before its first use
- Spoken punctuation: comma, full stop, question mark, exclamation mark, colon, semicolon, dash, brackets, quotes and new line are written as their marks; in a terminal a spoken new line presses Enter
- A dictation button in the status bar section of `jupyterlab_audio_extension`, and the Ctrl+Shift+Space shortcut, which start and stop dictation; any other key stops it, and Enter also reaches the place you type
- A floating panel while dictation runs, with bars that follow the voice, the elapsed time and a stop button
- A Transcription card in the audio settings panel, to choose, download or reset a model and to set the language
- The `jupyterlab-dictation` command line, which sets up and resets the model, changes the settings, and starts and stops dictation, with an agent skill
- When the dictation server part does not answer, the page shows no dictation button and no Transcription card, and the shortcut starts nothing

<!-- <END NEW CHANGELOG ENTRY> -->
