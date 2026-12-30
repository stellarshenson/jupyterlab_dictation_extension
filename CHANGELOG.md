# Changelog

<!-- <START NEW CHANGELOG ENTRY> -->

## [1.1.45] - 2026-12-30

### Changed

- The `jupyterlab-dictation` commands give a busy lab 30 seconds or more to answer instead of 10, and then say that the server did not answer in time; a lab that does not run is still reported at once

### Fixed

- The last word is no longer lost when it arrives while the user clicks the status bar button that stops dictation
- An extension reload frees the speech model and ends the voice process of the load before; a dictation or speech that runs during the reload still ends normally
- Reading a long voice clip no longer makes other requests to the server wait
- `jupyterlab-dictation init` ends with a message instead of a traceback when the lab does not answer or does not run

## [1.1.44] - 2026-12-26

### Changed

- The test suites run in parallel: `make test` takes about 80 seconds instead of 14 minutes and the browser suite about 1 minute instead of 16, with the same checks; the `test` extra now needs `pytest-xdist`

### Fixed

- A voice model download that has just finished no longer shows as incomplete in the settings card

## [1.1.43] - 2026-12-25

### Changed

- A speech model unused for more than an hour is loaded again on the next start, with the loading notification, instead of being read back from the swap disk while the panel already listens; the first words come after about 5 seconds instead of 11 to 20

### Fixed

- The first start after an extension reload no longer waits up to 36 seconds for the speech model: the server gives its free memory back to the system before it loads a model, so a load takes 2 to 5 seconds also when that memory was in swap

## [1.1.42] - 2026-12-24

### Added

- Dictation works in a text field of a page that is open in a lab tab and comes from the lab's own address, such as the message field of a chat page: the words go in at the cursor, the grey draft shows at the field, any key pressed there stops dictation, and Enter acts after the last words are written

### Fixed

- The floating panel no longer covers the text field of such a page; it moves to the opposite edge
- Editors that keep their own copy of the text, such as Slate, take the dictated words into it, so a sent message holds them
- The grey draft of a text field shows above the field when there is no room below it

## [1.1.41] - 2026-12-24

### Changed

- The extension needs JupyterLab 4.7.0 or newer; before it was 4.6
- The JupyterLab frontend packages it builds against are at their 4.7 versions, which brings xterm.js 6.1 for the terminal
- The Python packages `json5` and `av` are needed at 0.17 and 19.1 or newer

## [1.1.39] - 2026-12-24

### Changed

- The waveform of the floating panel shows the pitches of the present sound: 25 bars from 120 Hz at the left to 6000 Hz at the right, each following its own pitch band, instead of nine fixed bars rescaled together by one loudness value
- The waveform keeps moving while the speech model decodes: the server reads the sound levels apart from the decode, so level frames no longer wait for it
- The waveform is drawn as one SVG path and is not redrawn in settled silence

### Fixed

- Browser tests that failed on a loaded machine wait for the lab start, the terminal prompt and the file content they need; the terminal dictation test now fails when an Enter is sent with the dictated text

## [1.1.38] - 2026-12-17

### Fixed

- New profile on the Voice generation card starts a fresh editor on the saved defaults with the style hint cleared, instead of copying the selected profile's voice, style hint and other settings
- An open new-profile draft keeps its unsaved edits tracked and asks before they are dropped on a profile row switch or a second New profile click

## [1.1.37] - 2026-12-15

### Added

- Several terminal finishing phrases (`terminalFinishPhrases`): one input per phrase in the Transcription card, an Add phrase button and a delete button on each line; any listed phrase said last in a terminal sends the finishing key
- Record key: the terminal finishing key can be any recorded key combination besides Enter, Shift+Enter, Ctrl+Enter and Cmd+Enter; Escape cancels the recording
- The floating panel shows a voice waveform that follows the level the server hears while dictation runs

### Changed

- Ctrl+C is refused as the terminal finishing key in the Record key control, the settings schema and `jupyterlab-dictation config`, because it stops the running command instead of running it
- Each voice profile row shows its ready or unconfigured status chip first, left of the Default radio and the delete button
- Lint warnings fail the Build: `eslint:check` and `stylelint:check` run with `--max-warnings 0`

### Fixed

- The 18 px microphone in the floating panel that did not move with the voice is replaced by the waveform
- A finishing phrase line being typed keeps its text and focus when an earlier settings save finishes

## [1.1.36] - 2026-12-14

### Added

- Dictation pauses while audio plays through the audio extension's player (TTS speech from the voice generation models or `jupyterlab-dictation voice speak`) without stopping: the toggle stays on, the session stops and the audio played is not transcribed; dictation resumes automatically when playback ends
- The floating panel shows an amber Paused cue with a pause glyph, Paused text and a working stop button while paused, distinct from the running and stopped cues

### Changed

- Stop playback on start still stops playback present when dictation starts before polling can pause; automatic resume does not re-issue the player stop

### Fixed

- Enter pressed to stop dictation while paused still reaches the focused target, and a terminal finishing phrase held when playback starts flushes as ordinary text without a finishing key

## [1.1.35] - 2026-12-14

### Added

- Continue switch (`terminalFinishContinue`, on by default) in the Transcription card and schema: when on, dictation keeps listening after the finishing phrase runs the command and the next command starts on a fresh line; off finishes dictation as before
- The terminal finishing phrase matches when spoken with commas, other punctuation or any capitalisation, and when the phrase setting itself carries punctuation or capitals
- Switching the Send transcription for execution switch off disables and dims the Phrase field, Key to send dropdown and Continue switch below it; switching it back on enables them

### Changed

- The Send transcription for execution section in the Transcription card shows the new switch after the Key to send row; `jupyterlab-dictation config --help` names every finishing phrase setting and says the phrase sends the finishing key rather than pressing Enter

### Fixed

- A finishing phrase sent with the continue switch on no longer sends a second key when Enter stops dictation while the phrase is held, and the server's standalone end-mark full stop is not typed into the terminal after a continue-on phrase

## [1.1.34] - 2026-12-14

### Fixed

- The terminal finishing phrase setting is shown and edited in the Transcription card of the audio settings panel, after Language; it was previously visible only in the Settings Editor and `jupyterlab-dictation config`

## [1.1.33] - 2026-12-14

### Added

- Terminal finishing phrase setting (`terminalFinishPhrase`, empty by default): spoken as the last words of terminal dictation, the text before it is sent to the terminal, the phrase itself is not written, Enter is pressed and dictation finishes; an empty setting presses no Enter and text after the phrase cancels the trigger

## [1.1.32] - 2026-12-13

### Changed

- No functional change; rebuilt and republished from the same sources as 1.1.31

## [1.1.31] - 2026-12-13

### Added

- WAV retention settings: keep generated speech WAVs under the lab contents root, off by default, for 1 to 72 hours (72 by default)

### Changed

- A speech is streamed to the audio extension's player from memory by default, so no generated WAV is kept; a player without in-memory playback gets a temporary WAV under the contents root, deleted once the player has started it
- Retained WAVs are pruned by age at the keep time; the previous 20-file rotation is removed
- The shipped agent skill also triggers on "tell", "tell me", "say" and "speak" when the words are to be spoken aloud

## [1.1.30] - 2026-12-11

### Changed

- No functional change; rebuilt and republished from the same sources as 1.1.29

## [1.1.29] - 2026-12-11

### Changed

- The defect register and the journal record the owner's acceptance of the audio extension's first-word fix after a live playback test; no code change

## [1.1.28] - 2026-12-11

### Added

- Dictation writes into a focused contenteditable field, such as a chat message box, at the caret, with the grey draft; a field with contenteditable false takes no text
- `voice speak` with a profile that carries a style speaks only text declared rephrased with `--style` or kept unchanged with `--keep-text`; the shipped skill tells the agent to rephrase in the stored style

### Changed

- Every generated speech starts with 0.4 s of quiet noise, so a start loss in playback removes no word
- Clone clip copies, candidates and cleaned copies are stored as mono AAC m4a at 96 kbit/s instead of WAV; folders saved as WAV still speak
- The skill's setup example initialises Bark, the default model
- `make install` reinstalls only the built wheel with `--no-deps` and then installs only missing dependencies (Makefile 1.50), so a local build of the audio extension is no longer replaced by its PyPI wheel

### Fixed

- A spoken new line in a contenteditable field breaks the line, and Ctrl+Z after dictation keeps the user's own earlier typing

## [1.1.26] - 2026-12-10

### Added

- The selected profile row shows Unsaved changes while the editor differs from the saved profile, cleared on save or discard
- The profile row shows a spinner while its save or voice preparation runs
- A profile can be renamed in the editor; the rename keeps the voice source, clip, candidates, speed, pitch, enhancer, normalisation and the default

### Fixed

- A rename during a clip upload keeps the in-flight answer with the renamed profile, and a Save during the split no longer discards an answer that lands while the save request runs
- Cancel or Escape during a rename request leaves the row open until the request settles
- The rename field has its own class, so it no longer collides with the style hint field

## [1.1.25] - 2026-12-09

### Added

- The Style section says the hint only instructs the agent; the speech generation does not use it

## [1.1.24] - 2026-12-09

### Added

- Dictation writes a spoken number as digits and joins spoken letters into an acronym; a price stays as words
- Voice speech reads a digit run as its cardinal words, and a LaTeX equation as natural-language words
- `voice profile export` writes a profile with its clip to one zip, and `voice profile import` creates it on another machine unchanged
- A Style hint on the profile, with `--style` on `voice speak`, `voice profile add` and `voice profile set`; the hint guides the agent that speaks and never changes the literal text
- The shipped skill rephrases the speech in the recommended style, writes mathematics in LaTeX delimiters, and documents profile export and import
- The voice card after its UX review: Play speaks the editor's voice, one Play starts the downloads it needs, a disabled Play says why, the status chip is subtle at the row's right end, and profile names stay readable at 320 px
- The model rows state licence, size and what needs them; the licence gate is a JupyterLab dialog; download bars, candidate squares with their time range on hover, and dividers show in both themes
- Save prepares the voice with a spinner, and an uploaded clip shows a spinner while it is split; the row summary shows the pitch and Delete is a trash icon
- Preset descriptions describe the voice, the standard speech line is neutral, and the first-run caption reads "Editing new voice"

### Changed

- Speech playback hands the WAV to the audio extension player's default queue; a WAV still in that queue is not pruned
- Dictation shows one "No active input" notification per session, and no notification carries dictated text

### Fixed

- Clip save finds parts in a loud clip where the silence split found none; a long clip gives parts cut between words, and a 60 s Full clip plays without overflowing the flow KV capacity
- A currency pair is no longer rewritten as mathematics, and a very large number falls back instead of failing
- The number hold starts on a convertible number word; the TTS text passes accept a closing dollar, comma-grouped decimals and large integers
- Voice card failures show on the card, not only in the notification centre
- The second test server keeps PYTHONPATH, so its CLI tests run

## [1.1.21] - 2026-12-07

### Added

- Per-profile pitch factor beside the speed, 1.0 by default; at 1.0 no pitch processing runs
- `--pitch` on `voice profile add`, `voice profile set` and `voice speak`
- All 27 preset voices are selectable, shown by name, such as Caro Davy
- Each profile row shows a status chip, ready or unconfigured; speech with an unconfigured profile is refused with what it lacks
- The whole profile flow from the command line: `voice profile add`, `set` and `default`, clip upload with its candidates, and `--full-ref`
- The clip block shows the server path of the clip file
- There is always a default profile

### Changed

- The voice model groups download at the same time; each row shows its own progress and its own failure
- The Play button reads Play, and the card shows the selected profile by name
- The clip block follows one form layout, and its Reference dropdown has the same frame as Upload clip
- The preset picker has no frame

### Fixed

- A selected profile row no longer shows a focus ring after Edit or Save
- Switching a profile to Cloned clip with no clip no longer draws a red frame and a Candidate square

## [1.1.20] - 2026-12-07

### Added

- Voice generation: local text-to-speech with VelvetVoice small, converted to ONNX and run on the CPU without PyTorch
- Voice generation card in the audio settings panel, with a text field and a Play button that names the profile it speaks
- Named voice profiles, one marked default; each profile is a preset voice, a described voice, or a voice cloned from an uploaded clip
- Clone from a clip: the card offers numbered candidate parts cut at silences, or the full clip
- Per-profile speed, the LavaSR enhancer, normalisation and VoiceFixer reference cleaning of a cloned clip
- Each voice model group downloads only after licence acceptance; a downloaded group shows Downloaded with a Reset button
- Playback of generated speech through the audio extension's player
- Server routes for voice status, model download and reset, profiles, clips and speech
- `jupyterlab-dictation voice` commands: status, model download, speak and profile management; the shipped agent skill covers them
- Setting `stopPlayback`, on by default: a start of dictation stops all audio playback
- Discarded and replaced voice clips go to the trash; an upload younger than one hour is kept

### Changed

- The Transcription card shows Downloaded for a model on disk, and the language select only for a model that offers languages
- Every Settings Editor description is one short line; the initialisation dialog keeps each model's licence and credits

### Fixed

- The settings panel no longer scrolls, and the open Language list no longer covers the Transcription card
- `jupyterlab-dictation config --help` lists the punctuation key

## [0.8.71] - 2026-12-04

### Changed

- No change since 0.8.70 except the version number

## [0.8.70] - 2026-12-04

### Changed

- The Settings Editor lists the extension as Dictation Extension instead of Dictation

## [0.8.69] - 2026-12-04

### Changed

- No change since 0.8.68 except the version number

## [0.8.68] - 2026-12-04

### Fixed

- The Settings Editor lists the extension as Dictation with its waveform icon, instead of the npm package id with the default gear
- The README names the Settings Editor entry Dictation, the name the editor shows

## [0.8.67] - 2026-12-02

### Fixed

- Pressing Enter while dictation runs consumes the key, writes the final transcription, then delivers the Enter: a notebook cell gains its newline after the final words, and a terminal runs the line with them
- A stopping Enter with Ctrl, Shift or Alt keeps its modifier and reaches its JupyterLab binding after the final text, such as Shift+Enter running the cell
- An Enter pressed while dictation is still starting is replayed at its target instead of being lost
- A replayed Enter from an earlier dictation no longer stops a new dictation

## [0.8.66] - 2026-12-02

### Added

- `jupyterlab-dictation transcribe -` reads the audio or video from standard input and prints the transcript on standard output; `--output` writes it to that file instead, and a recording pipe works: `rec -q -t wav - trim 0 10 | jupyterlab-dictation transcribe -`

### Changed

- The shipped agent skill shows the recording pipe among its common invocations

### Fixed

- A piped transcription is read only after the output-file, model and self-test checks, so a refusal no longer discards the recording just made
- A piped input that holds no audio or cannot be decoded is refused with the recording recipe, while a file input keeps the file advice

## [0.8.65] - 2026-12-02

### Changed

- The Settings Editor names each model and language by its display title instead of its id, and the extension's strings go through JupyterLab's translation machinery

### Fixed

- A question that ends a Nemotron dictation ends with the model's own question mark, or a full stop for a statement, because the final chunk now passes its valid length to the encoder instead of the padded window, so the closing mark is not lost
- `jupyterlab-dictation` declares PyAV, so a clean install runs every command
- The extension's lint gate reports no problems

## [0.8.64] - 2026-12-01

### Added

- `jupyterlab-dictation transcribe FILE` writes the transcript of any audio or video file PyAV reads - mp3, mp4, m4a, ogg and the rest - with either installed model, to a text file; `--model`, `--language` and `--output`, and an existing output file is refused without `--force`

### Changed

- The JupyterLab settings hold a punctuation recognition switch, on by default; off writes no marks the model recognises and no automatic end mark, and keeps spoken punctuation words

### Fixed

- A spoken punctuation word is written once its own word is stable, before the next word or the stop, and never on a partial word
- A model-written mark beside a spoken mark at the same boundary is dropped whatever its kind, so the marks do not double
- A dictation ends with a terminal mark: the model's own, or a full stop when the model gives none
- The streaming path no longer raises StopIteration on the model's standalone boundary token
- The init refusal names in its retry the model it was asked about

## [0.8.63] - 2026-12-01

### Changed

- No change since 0.8.62 except the version number

## [0.8.62] - 2026-11-30

### Changed

- The floating panel shows its microphone, bars, time and stop button in one colour directly on the red, white in a light theme and almost black in a dark theme, with no boxes behind them
- The floating panel goes to the top edge of the work area when the place you type is in the lower half, and to the bottom edge otherwise, unless it would cover the line you write, the draft or the focused field there
- The Language setting offers only the languages of the chosen model, and auto only for a model that has several languages and detects the one you speak; both models still have English alone

### Fixed

- With Underdog Bark 3.0 Clean, a mark could be written several times when a word that can begin a spoken mark, such as open or new, followed it and a pause of about 2 s came after that word; in a terminal, one spoken new line could press Enter several times
- With Underdog Bark 3.0 Clean, the word after a spoken opening bracket or quote could be cut short, for example "(hel)" for "(hello)"

<!-- <END NEW CHANGELOG ENTRY> -->

## [0.8.61] - 2026-11-30

First release.

### Added

- Dictation into the focused notebook cell, file editor, terminal or text field: the words show first in a grey draft and are then written with their punctuation, with no pause or stop needed; the mark after the last word comes with the next words or at stop
- Two speech models that run on the server's CPU: Underdog Bark 3.0 Clean, the default, and NVIDIA Nemotron Speech Streaming EN 0.6B; each downloads from a pinned revision only after its licence is accepted, and passes a self-test before its first use
- Spoken punctuation: comma, full stop, question mark, exclamation mark, colon, semicolon, dash, brackets, quotes and new line are written as their marks; in a terminal a spoken new line presses Enter, which comes with the next words or at stop
- A dictation button in the status bar section of `jupyterlab_audio_extension`, and the Ctrl+Shift+Space shortcut, which start and stop dictation; any other key stops it, and Enter also reaches the place you type
- A floating panel while dictation runs, with bars that follow the voice, the elapsed time and a stop button
- A Transcription card in the audio settings panel, to choose, download or reset a model and to set the language
- The `jupyterlab-dictation` command line, which sets up and resets the model, changes the settings, and starts and stops dictation, with an agent skill
- When the dictation server part does not answer, the page shows no dictation button and no Transcription card, and the shortcut starts nothing
