---
name: jupyterlab-dictation-extension
description: Start and stop dictation (speech to text in the user's JupyterLab browser tab), set up its speech model, reset it and change its settings, through the `jupyterlab-dictation` CLI of jupyterlab_dictation_extension. Use when the user asks to start or stop dictation, to dictate into JupyterLab, to download, initialise or reset the dictation model, or to change the dictation settings.
---

# jupyterlab-dictation

Runs beside the JupyterLab server and talks to the lab's own server. The user's browser tab listens and writes the text. Commands, flags, output, errors: `jupyterlab-dictation --help`, `jupyterlab-dictation <command> --help`. Read first.

## Rules

- Licence belongs to the user. Show what `init` prints, ask, pass `--accept-licence` only after a yes. Never accept for them
- `reset` deletes the model. Only `init` brings it back, a new 243 MB download. Ask first
- `start` writes where the focus is, in the tab that has it. Tell user to click into the target first. Typed in a JupyterLab terminal, it dictates into that terminal
- Text never comes back to the CLI. It lands in the tab
- Microphone stays on until `stop`, a key press in the tab or its stop button. Stop when done
