<!-- @import /home/lab/.claude/CLAUDE.md -->
<!-- @import /home/lab/workspace/.claude/CLAUDE.md -->

# Project-Specific Configuration

This file imports the user-level configuration from `/home/lab/.claude/CLAUDE.md` and the workspace-level configuration from `/home/lab/workspace/.claude/CLAUDE.md`. Both layers apply. The rules below strengthen or extend them.

The workspace path was absent when this file was written. The import resolves to nothing until that file exists. The user-level layer applies in full.

## Project Context

`jupyterlab_dictation_extension` is a JupyterLab 4 `frontend-and-server` extension that turns the user's speech into text and writes it where the user is typing. `INTENT.md` is the authority for what the extension must do.

- **Criteria** - `docs/acc-crit.md` holds the criteria and wins over `INTENT.md` where they differ
- **Audio source** - `/home/lab/workspace/private/jupyterlab/jupyterlab_audio_extension` captures the browser microphone and delivers it to the server, where it is the default PulseAudio source
- **Audio read** - while dictation runs, the server reads that source with `parec` as PCM s16le, 16 kHz, mono (`PAREC` in `transcriber.py`)
- **One microphone path** - this extension never captures the microphone a second way
- **Button** - the dictation button sits in the audio extension's status bar section, right of the microphone, and toggles dictation
- **Key** - Ctrl+Shift+Space toggles dictation; there is no push-to-transcribe mode
- **Any-key stop** - any other key press stops dictation; a modifier key pressed alone does not
- **No top-bar button** - the top bar holds no dictation button and the View menu holds no dictation item
- **Running cue** - a floating panel is the only on-screen cue while dictation runs, and its background is the theme's error red in both themes
- **Gear panel** - the gear of the audio status section opens the audio extension's settings panel, to which dictation adds the Transcription card
- **Transcription card** - holds the model list and the language
- **Download** - on the card, for a model whose files are not on disk; it opens the initialisation dialog for that model
- **Reset** - on the card, for a model whose files are on disk; it deletes the files and the self-test result
- **Model** - the entries of `models.py`: Underdog Bark 3.0 Clean by Conway Research, English, licence CC BY 4.0; and NVIDIA Nemotron Speech Streaming EN 0.6B, an int8 ONNX export by sherpa-onnx under the NVIDIA Open Model License, with its licence shown before download and one stream state for a whole dictation
- **Model files** - each model's ONNX export, downloaded at the revision pinned in `models.py`, never from a branch
- **Runtime** - onnxruntime on the CPU, without PyTorch
- **Initialisation dialog** - a start with a model that has not passed its self-test opens the dialog, which names the model, its author and its licence
- **Licence gate** - the model downloads only after the user clicks Accept licence and download; the package ships no weights
- **Self-test** - after the download the dialog loads the model and transcribes a shipped LibriSpeech sample; Start dictation shows once the transcript matches
- **Transcription** - `listen()` in `transcriber.py` decodes the running audio whole again as audio arrives, never as separately transcribed pieces
- **Grey draft** - words heard and not yet final show in grey at the text target and are never written into it
- **Final text** - only final text is written, and it is only appended
- **Constants** - the decode cadence, the context length and the times after which a word enters the draft or is final are the constants at the top of `transcriber.py`
- **Names** - PyPI `jupyterlab_dictation_extension`, npm `@stellarshenson/jupyterlab-dictation-extension`, settings plugin `@stellarshenson/jupyterlab-dictation-extension:plugin`
- **Stack** - TypeScript frontend, Python server extension on `jupyter_server`, Jest, pytest with `pytest-jupyter`, Playwright/Galata; generated from the `jupyterlab/extension-template` copier template; `.copier-answers.yml` is machine-managed and never edited by hand

## Mandatory Bans (Reinforced)

The following workspace rules are STRICTLY ENFORCED for this project:

- **No automatic git tags** - only create tags when user explicitly requests
- **No automatic version changes** - only modify version in package.json/pyproject.toml/etc. when user explicitly requests
- **No automatic publishing** - never run `make publish`, `npm publish`, `twine upload`, or similar without explicit user request
- **No manual package installs if Makefile exists** - use `make install` or equivalent Makefile targets, not direct `pip install`/`uv install`/`npm install`
- **No automatic git commits or pushes** - only when user explicitly requests

## Build Lifecycle

The Makefile owns the whole build lifecycle. Never run `pip`, `jlpm`, `yarn`, `npm`, build, publish or clean commands directly.

- **Build and install** - `make install`
- **Release** - `make publish`
- **Clean build artefacts** - `make clean`
- **Remove every build and venv artefact** - `make mrproper`
- **Lockfiles** - `package.json`, `package-lock.json` and `yarn.lock` are always committed together
- **Makefile version** - check the local version against `/home/lab/workspace/private/jupyterlab/@utils/jupyterlab-extensions/Makefile`; update the local Makefile as soon as the reference is newer
- **Repository** - the project root is its own git repository on `main`, initialised with `git init -b main`; the initial import carries every artefact, `INTENT.md` included; never commit this project's files into the workspace superproject

`make install` raises the patch version by design. Treat that as part of the build, not as a release.

## Acceptance Criteria and Defects

Trackers live in `docs/acc-crit*.md` and `docs/defects*.md`. Every read and write goes through the project-management plugin and the `pm-tools` CLI. A hand edit of either file is forbidden.

- **Add, close, reject or relate a criterion** - `/project-management:acc-crit`
- **File, triage, log or close a defect** - `/project-management:defect`
- **Status and coverage** - `/project-management:report`
- **Before the code** - every feature gets its acceptance criteria before its implementation
- **Named test** - every criterion names the test that proves it in its `test:` hint
- **Functional tests** - the Galata tests under `ui-tests/` are part of every feature, not an afterthought; the suite runs green before a release

## Testing

Three tiers, as the `jupyterlab-extension` skill's testing strategy defines.

- **pytest** - server code, under `jupyterlab_dictation_extension/tests/`
- **Jest** - frontend logic, under `src/__tests__/`
- **Playwright/Galata** - everything visible in the browser, under `ui-tests/`, written to the recipes in the skill's `references/galata-testing.md`: the port through one variable, no snapshot-only assertion, a suite that can fail

## Agent Skill for a Shipped CLI

If the extension ships a command-line tool, the entry point under `[project.scripts]` in `pyproject.toml` gets the `--help` text and the agent skill that the `jupyterlab-extension` skill's section "Agent Skill for a Shipped CLI" prescribes.

- **Name** - the extension name in kebab-case, `jupyterlab-dictation-extension`
- **Location** - `.agents/skills/jupyterlab-dictation-extension/SKILL.md` at the repository root
- **Wheel** - the same skill ships through `[tool.hatch.build.targets.wheel.shared-data]`
- **Same commit** - the skill and the `--help` text change in the commit that changes the CLI
- **Reference** - `/home/lab/workspace/private/jupyterlab/jupyterlab_notifications_extension`

## Scope Control

The `graphify` skill bounds every change.

- **Build the graph** - run `/graphify` once the first source is in place; the output lands in `tmp/graphify-out/`
- **Before editing** - run `graphify affected` to learn the callers and dependents
- **Change budget** - treat the affected set as the budget; an edit outside it needs the Star Colonel's word
- **After every edit** - run `graphify update`
- **Never ships** - `tmp/` is gitignored

## Required Skills

| Skill                                            | Use                                                                                   |
| ------------------------------------------------ | ------------------------------------------------------------------------------------- |
| `jupyterlab-extension`                           | extension development guidelines, testing strategy, CI/CD, caveats                    |
| `my-browser`                                     | browser automation for screenshots and UI verification against the running JupyterLab |
| `project-management:project-management` (plugin) | acceptance criteria and defects through the pm-tools CLI                              |
| `graphify`                                       | the codebase graph and the impact analysis that bounds every change                   |
| `journal:journal` (plugin)                       | the project journal through the journal-tools CLI                                     |

## Journal Rules (Project-Specific)

- **APPEND ONLY**: New journal entries MUST be appended at the end of the file, never inserted between existing entries
- Entries maintain strict chronological order by position - the last entry in the file is always the most recent work
- Never reorder, move, or insert entries out of sequence
- The Stellars **journal plugin** is the canonical tool for this file: create via `/journal:create`, append via `/journal:update`, archive via `/journal:archive`. The `journal:journal` skill auto-triggers on any mention of "journal" and runs `journal-tools check` after every write
- Direct edits to `JOURNAL.md` are a last resort - prefer the plugin so modus secundis format, continuous numbering and append-only order are enforced automatically

## Acceptance Criteria, Defects and Edge Cases (Project-Specific)

- **Record before working** - when the user states a new acceptance criterion or a new defect, or a change to one, record it through `/project-management:project-management` in the same turn, before working on it
- **Trackers through `pm-tools` only** - every write to `docs/acc-crit*.md` and `docs/defects*.md` goes through `pm-tools`, never a hand edit
- **Real edge cases** - handle the edge cases a real user or a real input reaches; the ones that are cheap to resolve are handled together, in the smallest change, without debating each one
- **No extreme edge cases** - do not chase extreme or contrived edge cases in code, tests or reviews; each one costs tokens and review rounds and changes nothing a user gets
