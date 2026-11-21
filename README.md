# jupyterlab_dictation_extension

[![GitHub Actions](https://github.com/stellarshenson/jupyterlab_dictation_extension/actions/workflows/build.yml/badge.svg)](https://github.com/stellarshenson/jupyterlab_dictation_extension/actions/workflows/build.yml)
[![npm version](https://img.shields.io/npm/v/@stellarshenson/jupyterlab-dictation-extension.svg)](https://www.npmjs.com/package/@stellarshenson/jupyterlab-dictation-extension)
[![PyPI version](https://img.shields.io/pypi/v/jupyterlab-dictation-extension.svg)](https://pypi.org/project/jupyterlab-dictation-extension/)
[![Total PyPI downloads](https://static.pepy.tech/badge/jupyterlab-dictation-extension)](https://pepy.tech/project/jupyterlab-dictation-extension)
[![JupyterLab 4](https://img.shields.io/badge/JupyterLab-4-orange.svg)](https://jupyterlab.readthedocs.io/en/stable/)
[![Brought To You By KOLOMOLO](https://img.shields.io/badge/Brought%20To%20You%20By-KOLOMOLO-00ffff?style=flat)](https://kolomolo.com)
[![Donate PayPal](https://img.shields.io/badge/Donate-PayPal-blue?style=flat)](https://www.paypal.com/donate/?hosted_button_id=B4KPBJDLLXTSA)

Dictation for JupyterLab: speak, and the transcribed text appears where you are typing. The extension takes the microphone audio that [jupyterlab_audio_extension](https://github.com/stellarshenson/jupyterlab_audio_extension) delivers to the server and transcribes it with a speech-to-text model. The extension is in development; the features below are its planned scope.

## Features

- **Speech in, text out** - the transcribed text is written where the keyboard focus is
- **Dictation button** - one click starts dictation, a second click stops it
- **Toggle key binding** - press the key once to start dictation, press it again to stop
- **Push-to-transcribe key binding** - dictation runs while the key is held and stops when it is released
- **Configurable keys** - both bindings are JupyterLab shortcuts, changed in Settings → Keyboard Shortcuts; the default binding works out of the box
- **Screen cue** - a visible indicator shows for the whole time dictation runs
- **One microphone path** - audio comes from `jupyterlab_audio_extension`; this extension does not open the microphone a second way

## Requirements

- JupyterLab >= 4.6
- `jupyterlab_audio_extension`, which captures the browser microphone and delivers the audio to the server

## Install

To install the extension, execute:

```bash
pip install jupyterlab_dictation_extension
```

## Uninstall

To remove the extension, execute:

```bash
pip uninstall jupyterlab_dictation_extension
```
