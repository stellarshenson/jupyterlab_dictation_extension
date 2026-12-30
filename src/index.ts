import { EditorView } from '@codemirror/view';

import {
  JupyterFrontEnd,
  JupyterFrontEndPlugin
} from '@jupyterlab/application';

import {
  IToolbarWidgetRegistry,
  MainAreaWidget,
  Notification
} from '@jupyterlab/apputils';

import { URLExt } from '@jupyterlab/coreutils';

import { IEditorTracker } from '@jupyterlab/fileeditor';

import { INotebookTracker } from '@jupyterlab/notebook';

import { ServerConnection } from '@jupyterlab/services';

import { ISettingRegistry } from '@jupyterlab/settingregistry';

import { IStatusBar } from '@jupyterlab/statusbar';

import { ITerminalTracker } from '@jupyterlab/terminal';

import { ITranslator, nullTranslator } from '@jupyterlab/translation';

import { IFormRendererRegistry, LabIcon } from '@jupyterlab/ui-components';

import { CommandRegistry } from '@lumino/commands';

// The listeners that remove the draft are added in activate() at once, so this import cannot be deferred.
// eslint-disable-next-line jupyter/prefer-lazy-imports
import { clearDraft, draftInEditor, draftLabel } from './draft';

import { languageField } from './field';

import type { IModel } from './init';

// The floating panel is created in activate() at once, so this import cannot be deferred.
// eslint-disable-next-line jupyter/prefer-lazy-imports
import { DictationPanel } from './panel';

import { finishPhrase, finishPhrases, spaced, targetKind } from './text';

/**
 * The command that starts and stops dictation, bound to Ctrl+Shift+Space in the schema.
 */
export const TOGGLE_COMMAND = 'dictation:toggle';

/**
 * The event of the server's event bus by which `jupyterlab-dictation start` and `stop` reach the
 * open tabs (routes.py EVENT).
 */
export const DICTATION_EVENT =
  'https://github.com/stellarshenson/jupyterlab_dictation_extension/events/dictation';

// Commands of jupyterlab_audio_extension (its src/index.ts): the toggle is toggled while
// capture is on, enable resolves once capture streams or rejects with the error message;
// the player with {action: 'stop'} ends every playing and paused file.
const AUDIO_TOGGLE = 'audio:toggle';
const AUDIO_ENABLE = 'audio:enable';
const AUDIO_DISABLE = 'audio:disable';
const AUDIO_PLAYER = 'audio:player';

// The interval in ms between checks of the audio extension's player while dictation runs.
const PLAYER_POLL = 200;

// The pause in ms that sends a phrase that may still grow (ACC-TEXT-248); changed here at development time, not a setting.
const PHRASE_PAUSE_MS = 1000;

// Server status states that show the progress notification.
const PROGRESS: Record<string, string> = {
  loading: 'Loading the speech model'
};

/**
 * Three-bar waveform (mockup V03-I); stroked, so `jp-icon3` themes the stroke.
 */
export const waveformIcon = new LabIcon({
  name: 'dictation:waveform',
  svgstr:
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24"><path class="jp-icon3" fill="none" stroke="#616161" stroke-width="2" stroke-linecap="round" d="M7 9v6M12 5v14M17 9v6"/></svg>'
});

/** A terminal widget whose input receives dictated text. */
type TerminalWidget = NonNullable<ReturnType<ITerminalTracker['find']>>;

/** One dictation, from its start until the server reports it stopped. */
interface ISession {
  socket: WebSocket | null;
  /** The id of the model of the settings at the start. */
  model: string;
  /** The last segment written; seeded from the previous dictation at the start of a session. */
  last: string;
  /** The id of the progress notification; empty when none shows. */
  progress: string;
  /** The text an editor has taken and does not show yet; the next segment is spaced after it. */
  unshown: string;
  /** The no-active-input notification has shown in this dictation. */
  noTarget: boolean;
  /** The server reported status listening; the floating panel shows from then. */
  listening: boolean;
  done: boolean;
  /** Stopped by a playback pause: final text follows and no finishing-phrase key is sent. */
  paused: boolean;
  /** The Enter that stopped this dictation, at the target it was pressed in; it runs once the
   * final text is written (ACC-KEYS-84-ENTER). */
  replay: (() => void) | null;
  /** The trailing terminal text held back as a possible finishing phrase (ACC-TEXT-234). */
  phrase: IPhraseHold | null;
  /** The PHRASE_PAUSE_MS timer of a held phrase that may still grow, 0 when none. */
  phraseTimer: number;
}

/** The trailing candidate text of a terminal finishing phrase. */
interface IPhraseHold {
  /** The candidate text, kept out of the terminal until the phrase is settled. */
  text: string;
  /** The candidate is the whole finishing phrase. */
  complete: boolean;
  /** The finishing key was sent for the candidate; the phrase is not typed. */
  sent: boolean;
  /** The finishing phrase the candidate was matched against, one of the listed phrases. */
  phrase: string;
  /** A complete listed phrase that ends the candidate text, empty when none; an incomplete
   * candidate sends its key after a pause or at the stop (ACC-TEXT-248). */
  ends: string;
  /** The terminal the candidate came from; Enter goes there. */
  terminal: TerminalWidget;
  /** Stopping dictation on the phrase was requested; status stopped confirms it. */
  stopped: boolean;
}

/** A frame from the server websocket. */
interface IFrame {
  type: 'status' | 'text' | 'draft' | 'level' | 'error';
  state?: string;
  text?: string;
  bands?: number[][];
  message?: string;
}

/**
 * Initialization data for the @stellarshenson/jupyterlab-dictation-extension extension.
 */
const plugin: JupyterFrontEndPlugin<void> = {
  id: '@stellarshenson/jupyterlab-dictation-extension:plugin',
  description:
    "Dictation for JupyterLab: speech to text from the audio extension's microphone, with a button in its status bar section, a toggle key binding and an on-screen cue",
  autoStart: true,
  requires: [ISettingRegistry],
  optional: [
    INotebookTracker,
    IEditorTracker,
    ITerminalTracker,
    IStatusBar,
    IToolbarWidgetRegistry,
    IFormRendererRegistry,
    ITranslator
  ],
  activate: (
    app: JupyterFrontEnd,
    settingRegistry: ISettingRegistry,
    notebooks: INotebookTracker | null,
    editors: IEditorTracker | null,
    terminals: ITerminalTracker | null,
    statusBar: IStatusBar | null,
    toolbarRegistry: IToolbarWidgetRegistry | null,
    formRenderers: IFormRendererRegistry | null,
    translator: ITranslator | null
  ) => {
    console.log(
      'JupyterLab extension @stellarshenson/jupyterlab-dictation-extension is activated!'
    );
    const trans = (translator ?? nullTranslator).load(plugin.id);

    let running = false;
    let statusButton = true;
    // The server part answered the model list at activation (ACC-STATUS-87, ACC-STATUS-88).
    let served = false;
    // The model and language of the settings, sent with every start; the model's punctuation too.
    let model = '';
    let language = '';
    let punctuation = true;
    // Stop playback on start (ACC-AUDIO-144-STOP-PLAYBACK).
    let stopPlayback = true;
    // The phrases that finish terminal input, whether they are on, and the key sent after them.
    let terminalPhrases: string[] = [];
    let terminalKey = 'enter';
    let terminalEnabled = true;
    let terminalContinue = true;
    // The model list of the check at activation, empty without one.
    let listed: IModel[] = [];
    // The languages of the model `id`; undefined when the list lacks it.
    const languages = (id: unknown) =>
      listed.find(entry => entry.id === id)?.languages;
    formRenderers?.addRenderer(
      `${plugin.id}.language`,
      languageField(languages)
    );
    // The initialisation dialog is open, or hidden to the status bar; the toggle command does
    // nothing meanwhile, and a second start opens no second dialog.
    let initialising = false;
    // The running dictation; a stopped one finishes on its own socket.
    let session: ISession | null = null;
    // The replay of the Enter that stopped dictation, or a recorded finishing key, is being
    // pressed; its keydown is no stopping key.
    let replaying = false;
    // The last two characters written, across dictations: a terminal decides the space before a
    // new dictation's first segment from them, so a closing quote carried over still takes its
    // space.
    let lastWritten = '';
    // Dictation turned microphone capture on and has not turned it off.
    let ownsCapture = false;
    // Dictation is paused for audio playback; running stays true (ACC-PAUSE-245).
    let paused = false;
    // Ends the listeners on the pages in lab tabs at the stop (focused()).
    let pages = new AbortController();
    // The session detached by a pause, kept for the Enter replay until it finishes.
    let pausedSession: ISession | null = null;
    // The player state poll timer, 0 while not polling, and whether a poll waits for its answer.
    let pollTimer = 0;
    let pollBusy = false;

    // The floating panel over the main area, the only on-screen cue (ACC-CUE-82-NOLINE):
    // from status listening, then Stopped for 2 s.
    const panel = new DictationPanel(
      () => stop(),
      () => focused(),
      () => {
        // A main-area widget's content, under its toolbar.
        const widget = app.shell.currentWidget as MainAreaWidget | null;
        return (
          widget?.content?.node ??
          widget?.node ??
          document.getElementById('jp-main-dock-panel')
        );
      }
    );

    const update = () => {
      if (paused) {
        panel.update('paused');
      } else if (session?.listening) {
        panel.update(true);
      } else if (!running) {
        panel.update(false);
      }
      app.commands.notifyCommandChanged(TOGGLE_COMMAND);
    };

    const setRunning = (value: boolean) => {
      running = value;
      if (value) {
        focused(); // listens on the page that has the focus
      } else {
        stopPolling();
        pages.abort();
        pages = new AbortController();
      }
      update();
    };

    // Returns the UI to idle when `current` is the running dictation; the draft goes with it.
    const idle = (current: ISession) => {
      if (session === current) {
        session = null;
        setRunning(false);
        clearDraft();
      }
    };

    // Leaves capture as dictation found it, once no dictation runs.
    const release = () => {
      if (ownsCapture && !session) {
        ownsCapture = false;
        void app.commands.execute(AUDIO_DISABLE);
      }
    };

    // Sends the configured finishing key: Shift+Enter is a line feed; Enter, Ctrl+Enter
    // and Cmd+Enter send carriage return. A recorded combination is pressed on the
    // terminal's xterm.js textarea, and xterm.js turns it into what the terminal receives,
    // as for a real key press (ACC-TEXT-251).
    const sendPhraseKey = (terminal: TerminalWidget) => {
      if (
        ['enter', 'shift+enter', 'ctrl+enter', 'cmd+enter'].includes(
          terminalKey
        )
      ) {
        terminal.content.session.send({
          type: 'stdin',
          content: [terminalKey === 'shift+enter' ? '\n' : '\r']
        });
        return;
      }
      const parts = terminalKey.split('+');
      const key = parts.pop()!;
      // xterm.js reads keyCode: the one the keyboard layout names this key for.
      // shortcut: a key the layout names at two codes (; = - . /) takes the first, which
      // xterm.js does not map with Alt; take the last code when Alt with those is needed.
      const keyCode = [...Array(256).keys()].find(
        code =>
          CommandRegistry.keystrokeForKeydownEvent(
            new KeyboardEvent('keydown', { keyCode: code })
          ).toLowerCase() === key
      );
      // The pressed key is no stopping key.
      replaying = true;
      try {
        terminal.node.querySelector('.xterm-helper-textarea')?.dispatchEvent(
          new KeyboardEvent('keydown', {
            key,
            keyCode,
            ctrlKey: parts.includes('ctrl'),
            altKey: parts.includes('alt'),
            shiftKey: parts.includes('shift'),
            metaKey: parts.includes('cmd'),
            bubbles: true,
            cancelable: true
          })
        );
      } finally {
        replaying = false;
      }
    };

    const finish = (current: ISession) => {
      if (current.done) {
        return;
      }
      current.done = true;
      clearPhraseTimer(current);
      const phrase = current.phrase;
      current.phrase = null;
      let enter = false;
      if (phrase?.text && !phrase.sent) {
        const ends = phrase.complete ? phrase.phrase : phrase.ends;
        if (
          terminalPhrases.includes(ends) &&
          terminalEnabled &&
          phrase.terminal.node.isConnected &&
          phrase.terminal.node.contains(focused()) &&
          !current.paused
        ) {
          if (!phrase.complete) {
            // The held words before the shorter listed phrase that ends them are written
            // (ACC-TEXT-248).
            flushPhrase(current, {
              ...phrase,
              text: finishPhrase(phrase.text, ends).safe
            });
          }
          // The finishing phrase is not written; its key joins the replay rule: a stopping
          // Enter the user pressed already sends its own (ACC-KEYS-84-ENTER).
          enter = !current.replay;
        } else {
          flushPhrase(current, phrase);
        }
      }
      if (pausedSession === current) {
        pausedSession = null;
      }
      if (current.progress) {
        Notification.dismiss(current.progress);
      }
      current.socket?.close();
      idle(current);
      release();
      if (enter) {
        sendPhraseKey(phrase!.terminal);
      }
      // The final text has been written; the Enter that stopped this dictation reaches its
      // target, and its keydown is not taken for a stopping key.
      replaying = true;
      try {
        current.replay?.();
      } finally {
        replaying = false;
      }
      current.replay = null;
    };

    // The focused element. A toolkit field such as the file browser filter (jp-search) keeps its
    // input in a shadow root, and a page in a lab tab keeps its fields in the document of an
    // iframe, null for a page of another origin. While dictation runs, each such page gets the
    // listeners, since its events do not reach the lab's document; adding them again does nothing.
    const focused = () => {
      let active = document.activeElement;
      for (;;) {
        const page = (active as HTMLIFrameElement | null)?.contentDocument;
        if (page && running) {
          listen(page, pages.signal);
        }
        const inner = (page ?? active?.shadowRoot)?.activeElement;
        if (!inner) {
          return active;
        }
        active = inner;
      }
    };

    // The notebook cell or file editor that holds the focus.
    const focusedEditor = () =>
      [
        notebooks?.activeCell?.editor,
        editors?.currentWidget?.content.editor
      ].find(candidate => candidate?.hasFocus());

    // The terminal that holds the focused element.
    const focusedTerminal = (active: Element | null) =>
      terminals?.find(widget => widget.node.contains(active));

    // Writes a segment where the focus is: an editor, a terminal, a text or contenteditable field; nowhere else,
    // where one no-active-input message per dictation shows instead (ACC-TEXT-31-NOTARGET).
    const write = (current: ISession, text: string) => {
      const active = focused();
      // One space before a segment, unless the text before the caret ends in whitespace or an opener (text.ts).
      const next = (before: string) => spaced(before, text);
      const kind = targetKind(active);
      let written = false;
      if (kind === 'editor') {
        const editor = focusedEditor();
        if (editor?.replaceSelection) {
          const caret = editor.getOffsetAt(editor.getSelection().start);
          const source = editor.model.sharedModel.getSource();
          editor.replaceSelection(next(source.slice(0, caret)));
          // replaceSelection does not scroll; as with typing, the caret row comes back into view
          // once it leaves it, and with no margin nothing scrolls while it is visible.
          const view = EditorView.findFromDOM(editor.host);
          view?.dispatch({
            effects: EditorView.scrollIntoView(view.state.selection.main, {
              xMargin: 0,
              yMargin: 0
            })
          });
          written = true;
        }
      } else if (kind === 'terminal') {
        const terminal = focusedTerminal(active);
        if (terminal) {
          terminal.content.session.send({
            type: 'stdin',
            content: [next(current.last)]
          });
          written = true;
        }
      } else if (kind === 'input') {
        const input = active as HTMLInputElement | HTMLTextAreaElement;
        const start = input.selectionStart ?? input.value.length;
        input.setRangeText(
          next(input.value.slice(0, start)),
          start,
          input.selectionEnd ?? start,
          'end'
        );
        // composed: a shadow-root input's host listens for the event outside the shadow root.
        input.dispatchEvent(
          new Event('input', { bubbles: true, composed: true })
        );
        written = true;
      } else if (kind === 'editable') {
        const page = active!.ownerDocument;
        const selection = page.getSelection();
        if (selection?.rangeCount) {
          const caret = selection.getRangeAt(0).cloneRange();
          // The field's text before the caret, for the space before the segment: the selection's text
          // holds the line breaks that a range's text drops, so the selection spans that text and goes back.
          selection.setBaseAndExtent(
            active!,
            0,
            caret.startContainer,
            caret.startOffset
          );
          const before = selection.toString() + current.unshown;
          selection.removeAllRanges();
          selection.addRange(caret);
          const data = next(before);
          new MutationObserver((_, observer) => {
            observer.disconnect();
            current.unshown = '';
          }).observe(active!, {
            characterData: true,
            childList: true,
            subtree: true
          });
          // An editor that keeps its own copy of the text, such as Slate, takes it from beforeinput
          // and prevents the browser's insertion; execCommand fires no beforeinput in Chromium.
          if (
            active!.dispatchEvent(
              new page.defaultView!.InputEvent('beforeinput', {
                inputType: 'insertText',
                data,
                bubbles: true,
                cancelable: true,
                composed: true
              })
            )
          ) {
            // The browser's own insertion shows a newline, keeps the undo history and fires the input event.
            written = page.execCommand('insertText', false, data);
          } else {
            current.unshown += data;
            written = true;
          }
        }
      }
      if (written) {
        current.last = text;
        lastWritten = (lastWritten + text).slice(-2);
      } else if (!current.noTarget) {
        // One message per dictation, and no dictated text in it (ACC-TEXT-31-NOTARGET).
        current.noTarget = true;
        Notification.info('No active input');
      }
    };

    // Writes a held terminal phrase as ordinary text to the terminal it came from, or to the
    // focus when that terminal left the page; drops the phrase candidate.
    const flushPhrase = (current: ISession, phrase: IPhraseHold) => {
      current.phrase = null;
      if (phrase.terminal.node.isConnected) {
        phrase.terminal.content.session.send({
          type: 'stdin',
          content: [spaced(current.last, phrase.text)]
        });
        current.last = phrase.text;
        lastWritten = (lastWritten + phrase.text).slice(-2);
      } else {
        write(current, phrase.text);
      }
    };

    // Writes held terminal text as ordinary text and drops the phrase candidate.
    const clearPhrase = (current: ISession) => {
      if (current.phrase) {
        flushPhrase(current, current.phrase);
      }
    };

    // Holds trailing terminal text that may be the finishing phrase; true when the frame was
    // handled here. The phrase words are kept out of the terminal until the phrase is settled
    // (ACC-TEXT-234, ACC-TEXT-235, ACC-TEXT-236).
    const phraseText = (current: ISession, text: string): boolean => {
      const active = focused();
      if (current.phrase?.sent) {
        current.phrase = null;
        // The server's standalone end mark after a stopped continue-on phrase stays untyped.
        if (session !== current && !/[A-Za-z0-9']/.test(text)) {
          return true;
        }
      }
      const terminal =
        targetKind(active) === 'terminal' ? focusedTerminal(active) : null;
      if (current.phrase && !current.phrase.terminal.node.contains(active)) {
        flushPhrase(current, current.phrase);
      }
      if (!terminalEnabled || !terminal || !terminalPhrases.length) {
        clearPhrase(current);
        return false;
      }
      // Join the segment as write would space it after the segment before it.
      const combined = current.phrase
        ? current.phrase.text + spaced(current.phrase.text, text)
        : text;
      const split = finishPhrases(combined, terminalPhrases);
      if (split.safe) {
        write(current, split.safe);
      }
      current.phrase = split.held
        ? {
            text: split.held,
            complete: split.complete,
            sent: false,
            phrase: split.phrase,
            ends:
              terminalPhrases.find(
                entry => finishPhrase(split.held, entry).complete
              ) ?? '',
            terminal,
            stopped: current.phrase?.stopped ?? false
          }
        : null;
      return true;
    };

    // Starts the PHRASE_PAUSE_MS timer of a held phrase that may still grow, unless it runs;
    // when no new word ends it first, the pause settles the phrase (ACC-TEXT-248).
    const startPhraseTimer = (current: ISession) => {
      if (!current.phraseTimer) {
        current.phraseTimer = window.setTimeout(() => {
          current.phraseTimer = 0;
          if (session === current) {
            phraseDraft(current, '', true);
          }
        }, PHRASE_PAUSE_MS);
      }
    };

    const clearPhraseTimer = (current: ISession) => {
      window.clearTimeout(current.phraseTimer);
      current.phraseTimer = 0;
    };

    // The held words begin a longer listed phrase.
    const grows = (phrase: IPhraseHold) =>
      terminalPhrases.some(entry => {
        const split = finishPhrase(phrase.text, entry);
        return split.held === phrase.text && !split.complete;
      });

    // Settles a held phrase on a draft frame: a word-bearing draft means more text follows
    // the phrase, which then is not the finishing phrase; a punctuation-only draft leaves the
    // phrase held; an empty draft after a complete phrase sends the key and, with the continue
    // switch on, keeps dictating from a fresh line, else stops dictation and finish() sends
    // the key once status stopped confirms that nothing else followed. Held words that may
    // still grow into a longer listed phrase wait until PHRASE_PAUSE_MS with no new word has
    // `elapsed`.
    const phraseDraft = (
      current: ISession,
      text: string,
      elapsed = false
    ): boolean => {
      let phrase = current.phrase;
      if (phrase?.sent) {
        return false;
      }
      if (phrase && !phrase.terminal.node.contains(focused())) {
        flushPhrase(current, phrase);
        return false;
      }
      if (!terminalEnabled || !phrase || !terminalPhrases.length) {
        if (phrase) {
          clearPhrase(current);
        }
        return false;
      }
      if (!phrase.complete) {
        // After a pause, held words that end with a shorter listed phrase send its key: the
        // words before it are written and it is held alone (ACC-TEXT-248).
        if (text || !terminalPhrases.includes(phrase.ends)) {
          return false;
        }
        if (!elapsed) {
          startPhraseTimer(current);
          return false;
        }
        const split = finishPhrase(phrase.text, phrase.ends);
        flushPhrase(current, { ...phrase, text: split.safe });
        phrase = current.phrase = {
          ...phrase,
          text: split.held,
          complete: true,
          phrase: phrase.ends
        };
      }
      // A word in the draft ends the phrase, unless the phrase and the draft begin a longer
      // listed phrase (ACC-TEXT-248).
      const joined = phrase.text + spaced(phrase.text, text);
      if (
        !terminalPhrases.includes(phrase.phrase) ||
        (/[A-Za-z0-9']/.test(text) &&
          finishPhrases(joined, terminalPhrases).held !== joined) ||
        !phrase.terminal.node.isConnected
      ) {
        clearPhrase(current);
        return false;
      }
      if (!text && !phrase.stopped && !current.done) {
        if (!elapsed && session === current && grows(phrase)) {
          startPhraseTimer(current);
        } else if (terminalContinue) {
          // The command runs and dictation keeps listening: the next text starts a new line.
          if (session === current) {
            sendPhraseKey(phrase.terminal);
            phrase.sent = true;
          }
          current.last = '';
          lastWritten = '';
        } else {
          phrase.stopped = true;
          stop();
        }
      }
      return false;
    };

    // What the Enter that stopped dictation does once the final text is written: the newline,
    // line submit or field action it would have had, with its modifiers, so Ctrl+Enter and
    // Shift+Enter reach JupyterLab's own bindings (ACC-KEYS-84-ENTER). A target that left the
    // page while dictation stopped takes nothing.
    const enterReplay = (event: KeyboardEvent): (() => void) | null => {
      const active = focused();
      const kind = targetKind(active);
      const modified =
        event.ctrlKey || event.shiftKey || event.altKey || event.metaKey;
      // The original keydown at the element it was pressed on: an untrusted keydown has no
      // default action; the shortcuts and the target's own listeners act on it instead.
      const keydown = (target: Element) =>
        target.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: event.key,
            keyCode: event.keyCode,
            ctrlKey: event.ctrlKey,
            shiftKey: event.shiftKey,
            altKey: event.altKey,
            metaKey: event.metaKey,
            bubbles: true,
            cancelable: true,
            composed: true
          })
        );
      if (kind === 'editor') {
        const editor = focusedEditor();
        if (!editor?.replaceSelection) {
          return null;
        }
        if (modified) {
          return () => {
            if (editor.host.isConnected) {
              keydown(active!);
            }
          };
        }
        const replace = editor.replaceSelection.bind(editor);
        return () => {
          if (editor.host.isConnected) {
            replace('\n');
            const view = EditorView.findFromDOM(editor.host);
            view?.dispatch({
              effects: EditorView.scrollIntoView(view.state.selection.main, {
                xMargin: 0,
                yMargin: 0
              })
            });
          }
        };
      }
      if (kind === 'terminal') {
        const terminal = focusedTerminal(active);
        if (!terminal) {
          return null;
        }
        if (modified) {
          return () => {
            if (terminal.node.isConnected) {
              keydown(active!);
            }
          };
        }
        return () => {
          if (terminal.node.isConnected) {
            terminal.content.session.send({ type: 'stdin', content: ['\r'] });
          }
        };
      }
      if (kind === 'input' || kind === 'editable') {
        const input = active!;
        return () => {
          if (input.isConnected) {
            keydown(input);
          }
        };
      }
      return null;
    };

    // Shows the words that are not final yet where write would put them, in place of the
    // draft shown; nothing is written, and an empty text shows nothing.
    const draft = (text: string) => {
      clearDraft();
      if (!text) {
        return;
      }
      const active = focused();
      const kind = targetKind(active);
      if (kind === 'editor') {
        const host = focusedEditor()?.host;
        const view = host && EditorView.findFromDOM(host);
        if (view) {
          draftInEditor(view, text);
        }
      } else if (kind === 'terminal') {
        const terminal = focusedTerminal(active);
        if (terminal) {
          draftLabel(terminal.content.node, text, true);
        }
      } else if (kind === 'input' || kind === 'editable') {
        draftLabel(active!, text, false);
      }
    };

    const receive = (current: ISession, frame: IFrame) => {
      // A new word, in the draft or the final text, ends the pause of a held phrase.
      if (/[A-Za-z0-9']/.test(frame.text ?? '')) {
        clearPhraseTimer(current);
      }
      if (frame.type === 'text') {
        clearDraft(); // the final text takes the place of its draft
        const text = frame.text ?? '';
        if (!phraseText(current, text)) {
          write(current, text);
        }
      } else if (frame.type === 'draft') {
        // A stopped dictation shows no draft; its final text still follows.
        if (session === current) {
          const text = frame.text ?? '';
          phraseDraft(current, text);
          draft(text);
        } else if (current.phrase?.complete && !current.paused) {
          // A draft after a phrase-triggered stop still settles the phrase.
          phraseDraft(current, frame.text ?? '');
        }
      } else if (frame.type === 'level') {
        if (!paused && frame.bands) {
          panel.level(frame.bands);
        }
      } else if (frame.type === 'error') {
        Notification.error(frame.message ?? '');
        idle(current); // the server sends status stopped next
      } else if (frame.state === 'stopped') {
        finish(current);
      } else if (frame.state && PROGRESS[frame.state]) {
        const message = PROGRESS[frame.state];
        if (current.progress) {
          Notification.update({ id: current.progress, message });
        } else {
          current.progress = Notification.emit(message, 'in-progress', {
            autoClose: false
          });
        }
      } else {
        current.listening = true; // status listening, the only other state
        update();
        if (current.progress) {
          Notification.dismiss(current.progress);
          current.progress = '';
        }
      }
    };

    const server = app.serviceManager.serverSettings;
    const connect = () => {
      let url = URLExt.join(
        server.wsUrl,
        'jupyterlab-dictation-extension',
        'stream'
      );
      if (server.token) {
        url += `?token=${encodeURIComponent(server.token)}`;
      }
      return new WebSocket(url);
    };

    // The server's model list.
    const modelsUrl = URLExt.join(
      server.baseUrl,
      'jupyterlab-dictation-extension',
      'models'
    );
    const models = async (): Promise<IModel[]> => {
      const response = await ServerConnection.makeRequest(
        modelsUrl,
        {},
        server
      );
      if (!response.ok) {
        throw new Error(
          `The speech model list failed: HTTP ${response.status}`
        );
      }
      return response.json();
    };

    // Deletes the downloaded files and the self-test pass of a model on the server.
    const reset = async (entry: IModel) => {
      const response = await ServerConnection.makeRequest(
        URLExt.join(
          server.baseUrl,
          'jupyterlab-dictation-extension',
          'models',
          entry.id
        ),
        { method: 'DELETE' },
        server
      );
      if (!response.ok) {
        throw new Error(
          `The reset of ${entry.name} failed: HTTP ${response.status}`
        );
      }
    };

    // Opens the initialisation dialog for `entry`, unless one is open or hidden. With `begin`
    // the dialog offers Start dictation; resolves true when the user chose it.
    // shortcut: the one dialog also stops the toggle command while a download the card
    // started runs for a model other than the chosen one; lift it when the list holds two.
    const init = async (entry: IModel, begin: boolean) => {
      if (initialising) {
        return false;
      }
      initialising = true;
      try {
        const { initialise } = await import('./init');
        return await initialise(entry, connect, trans, statusBar, begin);
      } finally {
        initialising = false;
      }
    };

    const start = async (resume = false) => {
      const current: ISession = {
        socket: null,
        model,
        last: lastWritten,
        progress: '',
        unshown: '',
        noTarget: false,
        listening: false,
        done: false,
        paused: false,
        replay: null,
        phrase: null,
        phraseTimer: 0
      };
      session = current;
      setRunning(true);
      if (stopPlayback && !resume) {
        // Without the audio extension's player the command rejects, and dictation starts as before.
        try {
          await app.commands.execute(AUDIO_PLAYER, { action: 'stop' });
        } catch {
          // The player is optional.
        }
      }
      if (session !== current) {
        return; // stopped while the player stopped
      }
      startPolling();
      let entry: IModel | undefined;
      try {
        // The chosen model's entry; undefined when the list lacks it.
        entry = (await models()).find(listed => listed.id === model);
      } catch (reason) {
        idle(current);
        Notification.error(
          reason instanceof Error ? reason.message : String(reason)
        );
        return;
      }
      if (session !== current) {
        return; // stopped while the list loaded
      }
      if (entry?.initialised === false) {
        idle(current);
        if (await init(entry, true)) {
          void start();
        }
        return;
      }
      if (!app.commands.isToggled(AUDIO_TOGGLE)) {
        try {
          await app.commands.execute(AUDIO_ENABLE);
        } catch (reason) {
          idle(current);
          Notification.error(
            reason instanceof Error ? reason.message : String(reason)
          );
          return;
        }
        ownsCapture = true;
      }
      if (session !== current) {
        release(); // stopped while capture turned on
        return;
      }
      const socket = connect();
      current.socket = socket;
      socket.onopen = () =>
        socket.send(
          JSON.stringify({ type: 'start', model, language, punctuation })
        );
      socket.onmessage = event => receive(current, JSON.parse(event.data));
      socket.onclose = () => {
        if (session === current) {
          Notification.error('The dictation server closed the connection.');
        }
        finish(current);
      };
    };

    // The server sends the remaining text and status stopped after a stop.
    const stop = () => {
      const current = session;
      paused = false;
      if (!current) {
        if (running) {
          setRunning(false);
          clearDraft();
        }
        return;
      }
      clearPhraseTimer(current);
      idle(current);
      if (current.socket?.readyState === WebSocket.OPEN) {
        current.socket.send(JSON.stringify({ type: 'stop' }));
      } else {
        finish(current); // no socket, or not open: nothing runs on the server
      }
    };

    // Pauses dictation while audio plays through the audio extension's player: the toggle
    // stays on, capture stops, the server session ends and the panel shows Paused
    // (ACC-PAUSE-245, ACC-PAUSE-247).
    const pause = () => {
      if (!running || paused) {
        return;
      }
      paused = true;
      const current = session;
      pausedSession = current;
      clearDraft();
      if (current) {
        current.paused = true;
        session = null;
        if (current.socket?.readyState === WebSocket.OPEN) {
          current.socket.send(JSON.stringify({ type: 'stop' }));
        } else {
          finish(current);
        }
      }
      release();
      update();
    };

    // Resumes dictation when the playback that paused it ends (ACC-PAUSE-246).
    const resume = () => {
      if (!running || !paused) {
        return;
      }
      paused = false;
      panel.update(true);
      void start(true);
    };

    // Checks the player state: active playback pauses dictation and its end resumes it; errors
    // are ignored and polling continues (ACC-PAUSE-245).
    const pollPlayer = async () => {
      if (pollBusy || !running) {
        return;
      }
      pollBusy = true;
      let state: unknown;
      try {
        state = await app.commands.execute(AUDIO_PLAYER, { action: 'status' });
      } catch {
        return;
      } finally {
        pollBusy = false;
      }
      if (!running) {
        return;
      }
      const { stopped, playing, queue } = (state ?? {}) as {
        stopped?: boolean;
        playing?: unknown[];
        queue?: unknown[];
      };
      const active =
        !stopped && ((playing?.length ?? 0) > 0 || (queue?.length ?? 0) > 0);
      if (active && !paused) {
        pause();
      } else if (!active && paused) {
        resume();
      }
    };

    const startPolling = () => {
      if (pollTimer) {
        return;
      }
      void pollPlayer();
      pollTimer = window.setInterval(() => void pollPlayer(), PLAYER_POLL);
    };

    const stopPolling = () => {
      if (pollTimer) {
        window.clearInterval(pollTimer);
        pollTimer = 0;
      }
    };

    // The audio status section's button is this command's toolbar item ("jupyter.lab.toolbars"
    // AudioStatus in the schema). It shows, and the command runs, once the server part has
    // answered the check at activation below.
    app.commands.addCommand(TOGGLE_COMMAND, {
      label: trans.__('Toggle Dictation'),
      caption: () =>
        running ? trans.__('Stop dictation') : trans.__('Start dictation'),
      describedBy: {
        args: {
          type: 'object',
          properties: {
            toolbar: {
              type: 'boolean',
              description: 'The command ran from the toolbar button'
            }
          }
        }
      },
      // jp-Audio-mic: the audio extension's microphone rule sets the button's colour, which
      // the waveform takes while dictation runs (style/base.css).
      className: 'jp-Dictation-button jp-Audio-mic',
      icon: waveformIcon,
      isToggled: () => running,
      isEnabled: () => served,
      isVisible: () => served && statusButton,
      execute: args => {
        // The key neither starts nor stops dictation while the initialisation dialog is open;
        // the dialog's own Start dictation calls start() directly.
        if (initialising) {
          return;
        }
        // The toolbar button focuses itself after its click; the focus goes back to where the user types
        // as the click ends, before a text frame that waits: with a timer that frame came first and was lost.
        if (args.toolbar) {
          const typing = focused() as HTMLElement | null;
          queueMicrotask(() => typing?.focus());
        }
        return running ? stop() : void start();
      }
    });

    // jupyterlab-dictation start and stop (cli.py) reach every open tab through the server's event
    // bus: the tab whose document has the focus starts dictation as the status section button
    // does, and the tab that runs dictation stops it.
    app.serviceManager.events.stream.connect((_, event) => {
      if (event.schema_id !== DICTATION_EVENT) {
        return;
      }
      if (event.action === 'stop') {
        stop();
      } else if (!running && document.hasFocus()) {
        void app.commands.execute(TOGGLE_COMMAND);
      }
    });

    // A press on the status section button, on the status bar item of a hidden download, or
    // on the floating panel's stop button leaves the focus where the user types, so the text
    // goes there.
    document.addEventListener(
      'mousedown',
      event => {
        if (
          (event.target as Element).closest?.(
            '.jp-Dictation-button, .jp-Dictation-status, .jp-Dictation-panel'
          )
        ) {
          event.preventDefault();
        }
      },
      true
    );

    // Any key press stops dictation. A modifier alone is the start of a chord, and the
    // dictation key and Enter or Space on the focused button stop it through the command -
    // stopping here too would start it again. Every stopping key is consumed; an Enter is
    // recorded and replayed at its target once the final text is written (ACC-KEYS-84-ENTER),
    // and the replay's own keydown is not a stopping key. In a page the dictation key stops here
    // too, since the command does not get it.
    const stopOnKey = (event: KeyboardEvent) => {
      if (
        !running ||
        replaying ||
        CommandRegistry.isModifierKeyPressed(event) ||
        ((event.key === 'Enter' || event.key === ' ') &&
          (event.target as Element).closest?.('.jp-Dictation-button'))
      ) {
        return;
      }
      const keystroke = CommandRegistry.keystrokeForKeydownEvent(event);
      const ownKey =
        event.currentTarget === document &&
        app.commands.keyBindings.some(
          binding =>
            binding.command === TOGGLE_COMMAND &&
            binding.keys.includes(keystroke)
        );
      if (!ownKey) {
        // The stopping key reaches neither Lumino's shortcuts nor the editor or terminal.
        event.preventDefault();
        event.stopPropagation();
        const replay = event.key === 'Enter' ? enterReplay(event) : null;
        if (event.key !== 'Enter') {
          stop();
        } else if (session) {
          session.replay = replay;
          stop();
        } else if (paused && pausedSession && !pausedSession.done) {
          pausedSession.replay = replay;
          stop();
        } else {
          stop();
          replaying = true;
          try {
            replay?.();
          } finally {
            replaying = false;
          }
        }
      }
    };

    // The draft goes when its text target loses the focus, and at a pointer press, which
    // moves the caret or the focus; the next draft frame shows it at the caret of that time.
    const listen = (page: Document, signal?: AbortSignal) => {
      const options = { capture: true, signal };
      page.addEventListener('focusout', clearDraft, options);
      page.addEventListener('pointerdown', clearDraft, options);
      page.addEventListener('keydown', stopOnKey, options);
    };
    listen(document);
    // The focus can go into a page before the panel shows, which asks for it on every frame.
    window.addEventListener('blur', focused);

    const settings = settingRegistry.load(plugin.id);

    // A language the chosen model does not have becomes the first one it has
    // (ACC-MODEL-91-LANGSWITCH). A start sends it at once, also before it is saved.
    const fit = (loaded: ISettingRegistry.ISettings) => {
      const offered = languages(model);
      if (offered && !offered.includes(language)) {
        language = offered[0];
        loaded
          .set('language', language)
          .catch((reason: Error) => Notification.error(reason.message));
      }
    };

    // The check at activation: the card and the status section button are added only once the
    // server part answers the model list. Without it - a 404 from this route when the lab
    // started before this package was installed, or no answer at all - neither is added and
    // the key starts nothing (ACC-STATUS-87, ACC-STATUS-88). Any other answer, a 500 or a 403
    // too, adds both, and the card then shows why its list failed.
    ServerConnection.makeRequest(modelsUrl, {}, server).then(
      async response => {
        if (response.status === 404) {
          return;
        }
        served = true;
        update();
        // The Transcription card of the audio extension's settings panel ("jupyter.lab.toolbars"
        // AudioSettings in the schema); the panel asks for a new card each time it opens. Its
        // Download opens the initialisation dialog without Start dictation, and update() tells
        // it through the command registry when dictation starts or stops.
        if (toolbarRegistry) {
          const { TranscriptionCard } = await import('./card');
          const { VoiceCard, voiceApi } = await import('./voice');
          toolbarRegistry.addFactory(
            'AudioSettings',
            'dictation-transcription',
            () =>
              new TranscriptionCard(
                settings,
                models,
                {
                  download: entry => init(entry, false),
                  reset,
                  running: () => session?.model,
                  changed: app.commands.commandChanged
                },
                trans
              )
          );
          toolbarRegistry.addFactory(
            'AudioSettings',
            'dictation-voice',
            () => new VoiceCard(voiceApi(server), trans)
          );
        }
        if (response.ok) {
          listed = await response.json();
          settings.then(fit, () => undefined);
        }
      },
      () => undefined
    );

    settings
      .then(loaded => {
        // load: the first read, when the page loads; only it moves a single phrase into the list.
        const read = (load = false) => {
          statusButton = loaded.composite.statusButton as boolean;
          model = loaded.composite.model as string;
          language = loaded.composite.language as string;
          punctuation = loaded.composite.punctuation as boolean;
          stopPlayback = loaded.composite.stopPlayback as boolean;
          const saved =
            (loaded.composite.terminalFinishPhrases as string[]) ?? [];
          const single = (
            (loaded.composite.terminalFinishPhrase as string) ?? ''
          ).trim();
          // The single phrase of a release before the list counts until it is moved (ACC-TEXT-248).
          terminalPhrases = [
            ...new Set([...saved, single].map(entry => entry.trim()))
          ].filter(Boolean);
          terminalKey =
            (loaded.composite.terminalFinishKey as string) ?? 'enter';
          terminalEnabled = loaded.composite.terminalFinishEnabled !== false;
          terminalContinue = loaded.composite.terminalFinishContinue !== false;
          update();
          fit(loaded);
          if (single && load) {
            loaded
              .set(
                'terminalFinishPhrases',
                saved.some(entry => entry.trim() === single)
                  ? saved
                  : [...saved, single]
              )
              .then(() => loaded.set('terminalFinishPhrase', ''))
              .catch(reason =>
                console.error(
                  'Failed to move terminalFinishPhrase into terminalFinishPhrases.',
                  reason
                )
              );
          }
        };
        read(true);
        loaded.changed.connect(() => read());
      })
      .catch(reason => {
        console.error(
          'Failed to load settings for @stellarshenson/jupyterlab-dictation-extension.',
          reason
        );
      });
  }
};

export default plugin;
