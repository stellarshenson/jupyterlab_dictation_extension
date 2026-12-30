/**
 * Dictation state: the toggle command, the floating panel's states, the button visibility,
 * the any-key stop and the microphone and server socket around a dictation, driven through
 * the plugin's own activate with a real command registry.
 */

import { EditorView } from '@codemirror/view';
import { Notification } from '@jupyterlab/apputils';
import { ServerConnection } from '@jupyterlab/services';
import { CommandRegistry } from '@lumino/commands';
import { Stream } from '@lumino/signaling';
import { Widget } from '@lumino/widgets';

import schema from '../../schema/plugin.json';

import plugin, {
  DICTATION_EVENT,
  TOGGLE_COMMAND,
  waveformIcon
} from '../index';
import { initialise } from '../init';

jest.mock('@jupyterlab/application', () => ({}));
jest.mock('@jupyterlab/settingregistry', () => ({ ISettingRegistry: {} }));
jest.mock('@jupyterlab/ui-components', () => ({
  LabIcon: class {},
  // The caret of the card's Language select and its phrase delete glyph (card.ts).
  caretDownEmptyIcon: { element: () => document.createElement('span') },
  deleteIcon: { element: () => document.createElement('span') }
}));
jest.mock('@jupyterlab/apputils', () => ({
  Notification: {
    emit: jest.fn(() => 'progress'),
    update: jest.fn(),
    dismiss: jest.fn(),
    error: jest.fn(),
    info: jest.fn()
  }
}));
jest.mock('@jupyterlab/fileeditor', () => ({ IEditorTracker: {} }));
jest.mock('@jupyterlab/notebook', () => ({ INotebookTracker: {} }));
jest.mock('@jupyterlab/terminal', () => ({ ITerminalTracker: {} }));
jest.mock('@jupyterlab/statusbar', () => ({ IStatusBar: {} }));
jest.mock('@jupyterlab/services', () => ({
  ServerConnection: { makeRequest: jest.fn() }
}));
// The dialog itself is init.spec.ts's; here it resolves as the user answers it.
jest.mock('../init', () => ({
  ...jest.requireActual('../init'),
  initialise: jest.fn()
}));

const START = {
  type: 'start',
  model: 'bark-3.0-clean',
  language: 'en',
  punctuation: true
};

/** The server's model list (GET models), each entry with its initialisation and whether it is on disk. */
let models: Array<{
  id: string;
  name: string;
  initialised: boolean;
  downloaded?: boolean;
  languages?: string[];
}>;

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

/** The dictation server socket: opened, fed frames and read by hand. */
class FakeSocket {
  static readonly OPEN = 1;
  static last: FakeSocket | null = null;
  readyState = 0;
  sent: unknown[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.last = this;
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = 3;
  }
  open() {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }
  receive(frame: object) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
}
(window as any).WebSocket = FakeSocket;

beforeEach(() => {
  jest.clearAllMocks();
  FakeSocket.last = null;
  models = [
    { id: 'bark-3.0-clean', name: 'Underdog Bark 3.0 Clean', initialised: true }
  ];
  (ServerConnection.makeRequest as jest.Mock).mockImplementation(async () => ({
    ok: true,
    status: 200,
    json: async () => models
  }));
});

async function activate(
  toolbar?: { addFactory: jest.Mock },
  // The notebook and terminal trackers; null when the test needs neither.
  trackers: { notebooks?: object; terminals?: object } = {},
  saved: Record<string, unknown> = {},
  // A settings key whose save fails, also during activation.
  failing = ''
) {
  const commands = new CommandRegistry();
  // The commands of jupyterlab_audio_extension, as its src/index.ts defines them.
  const audio = {
    on: false,
    error: '',
    calls: [] as string[],
    player: [] as unknown[],
    playerState: {
      paused: false,
      stopped: false,
      playing: [] as string[],
      queue: [] as string[]
    },
    playerError: ''
  };
  commands.addCommand('audio:toggle', {
    isToggled: () => audio.on,
    execute: () => undefined
  });
  commands.addCommand('audio:enable', {
    execute: async () => {
      audio.calls.push('audio:enable');
      if (audio.error) {
        throw new Error(audio.error);
      }
      audio.on = true;
    }
  });
  commands.addCommand('audio:disable', {
    execute: () => {
      audio.calls.push('audio:disable');
      audio.on = false;
    }
  });
  commands.addCommand('audio:player', {
    execute: async (args: unknown) => {
      const action = (args as { action?: string } | null)?.action;
      if (action === 'status') {
        if (audio.playerError) {
          throw new Error(audio.playerError);
        }
        return audio.playerState;
      }
      audio.player.push(args);
      if (action === 'stop') {
        audio.playerState = {
          paused: false,
          stopped: true,
          playing: [],
          queue: audio.playerState.queue
        };
      }
    }
  });
  // The shortcuts plugin registers the schema binding; here it is registered by hand.
  commands.addKeyBinding({
    command: TOGGLE_COMMAND,
    keys: ['Ctrl Shift Space'],
    selector: 'body'
  });
  const listeners: Array<() => void> = [];
  const composite: Record<string, unknown> = {
    statusButton: true,
    model: 'bark-3.0-clean',
    language: 'en',
    punctuation: true,
    stopPlayback: true,
    terminalFinishPhrases: [],
    terminalFinishPhrase: '',
    terminalFinishKey: 'enter',
    terminalFinishEnabled: true,
    terminalFinishContinue: true,
    ...saved
  };
  const settings = {
    composite,
    schema,
    changed: { connect: (listener: () => void) => listeners.push(listener) },
    set: async (key: string, value: unknown) => {
      if (key === failing) {
        throw new Error('The settings save failed');
      }
      composite[key] = value;
      listeners.forEach(listener => listener());
    }
  };
  // The server's event bus, which carries jupyterlab-dictation start and stop.
  const events = new Stream<object, { schema_id: string; action?: string }>({});
  const app = {
    commands,
    shell: {},
    serviceManager: {
      serverSettings: {
        baseUrl: 'http://localhost:8888/',
        wsUrl: 'ws://localhost:8888/',
        token: ''
      },
      events: { stream: events }
    }
  };
  plugin.activate(
    app as any,
    { load: async () => settings } as any,
    (trackers.notebooks ?? null) as any,
    null,
    (trackers.terminals ?? null) as any,
    null,
    toolbar as any
  );
  await flush();
  // The model list request of the check at activation (ACC-STATUS-87) is no request a test counts.
  (ServerConnection.makeRequest as jest.Mock).mockClear();
  return { commands, audio, settings, events };
}

function press(init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    ...init
  });
  document.body.dispatchEvent(event);
  return event;
}

describe('dictation state', () => {
  it('ACC-KEYS-15-TOGGLE ACC-STATUS-64-GLYPH ACC-CUE-82-NOLINE ACC-TOPBAR-63-NONE: the command starts then stops dictation; the icon stays the waveform and the floating panel follows; it is the only dictation command', async () => {
    const { commands } = await activate();
    const panel = () => document.querySelector('.jp-Dictation-panel');
    expect(
      commands.listCommands().filter(id => id.startsWith('dictation:'))
    ).toEqual([TOGGLE_COMMAND]);
    expect(panel()).toBeNull();
    expect(commands.icon(TOGGLE_COMMAND)).toBe(waveformIcon);

    await commands.execute(TOGGLE_COMMAND);
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
    expect(commands.icon(TOGGLE_COMMAND)).toBe(waveformIcon);
    await flush();
    const socket = FakeSocket.last!;
    socket.open();
    // The panel shows once the server listens, not while the model downloads or loads.
    expect(panel()).toBeNull();
    socket.receive({ type: 'status', state: 'listening' });
    expect(panel()?.classList.contains('jp-mod-stopped')).toBe(false);

    await commands.execute(TOGGLE_COMMAND);
    socket.receive({ type: 'status', state: 'stopped' });
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
    expect(commands.icon(TOGGLE_COMMAND)).toBe(waveformIcon);
    expect(panel()?.classList.contains('jp-mod-stopped')).toBe(true);
  });

  it('ACC-KEYS-16-ANYKEY: a letter stops dictation; a modifier alone and the dictation key leave it to the command', async () => {
    const { commands } = await activate();
    await commands.execute(TOGGLE_COMMAND);

    press({ keyCode: 16, shiftKey: true });
    press({ keyCode: 32, ctrlKey: true, shiftKey: true });
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);

    // The stopping letter is consumed, so it reaches neither the shortcuts nor the editor.
    expect(press({ keyCode: 65 }).defaultPrevented).toBe(true);
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);

    // A click leaves focus on the status section button; a letter there still stops dictation.
    const button = document.createElement('button');
    button.className = 'jp-Dictation-button';
    document.body.appendChild(button);
    await commands.execute(TOGGLE_COMMAND);
    button.focus();
    button.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, key: 'a', keyCode: 65 })
    );
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
  });

  it('ACC-KEYS-84-ENTER: Enter stops dictation, is consumed, and is replayed at the focused target only after the final text is written; a letter stays consumed and a modifier key does not stop', async () => {
    const { commands } = await activate();
    const input = document.createElement('input');
    input.type = 'text';
    document.body.appendChild(input);
    input.focus();
    // A bubble listener: only a key left unconsumed reaches it. It records the field's text,
    // so its one entry proves the replay came after the final text.
    const reached: string[] = [];
    const listener = (event: Event) => {
      if ((event as KeyboardEvent).key === 'Enter') {
        reached.push(input.value);
      }
    };
    document.addEventListener('keydown', listener);
    await commands.execute(TOGGLE_COMMAND);
    await flush();
    let socket = FakeSocket.last!;
    socket.open();
    socket.receive({ type: 'status', state: 'listening' });

    const enter = new KeyboardEvent('keydown', {
      key: 'Enter',
      keyCode: 13,
      bubbles: true,
      cancelable: true
    });
    input.dispatchEvent(enter);
    // Consumed, and not replayed before the stop: nothing reaches the field yet.
    expect(enter.defaultPrevented).toBe(true);
    expect(reached).toEqual([]);
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
    expect(socket.sent).toEqual([START, { type: 'stop' }]);

    // The final text is written first; the one replay follows status stopped.
    socket.receive({ type: 'text', text: 'last words' });
    expect(input.value).toBe('last words');
    expect(reached).toEqual([]);
    socket.receive({ type: 'status', state: 'stopped' });
    expect(reached).toEqual(['last words']);
    expect(input.value).toBe('last words');
    document.removeEventListener('keydown', listener);

    // A letter is still consumed, and a modifier alone does not stop dictation.
    await commands.execute(TOGGLE_COMMAND);
    await flush();
    socket = FakeSocket.last!;
    socket.open();
    socket.receive({ type: 'status', state: 'listening' });
    input.focus();
    press({ keyCode: 16, shiftKey: true });
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
    const letter = press({ key: 'a', keyCode: 65 });
    expect(letter.defaultPrevented).toBe(true);
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
    socket.receive({ type: 'status', state: 'stopped' });
    input.remove();
  });

  it('ACC-KEYS-84-ENTER: Enter pressed while the start waits for the model list is consumed, stops dictation, and is replayed although no server socket exists', async () => {
    const { commands } = await activate();
    const input = document.createElement('input');
    input.type = 'text';
    document.body.appendChild(input);
    input.focus();
    // A bubble listener: only a key left unconsumed reaches it, and it records the field's text.
    const reached: string[] = [];
    const listener = (event: Event) => {
      if ((event as KeyboardEvent).key === 'Enter') {
        reached.push(input.value);
      }
    };
    document.addEventListener('keydown', listener);

    // The model list stays open, so start() waits on it with no socket yet.
    let answer: (response: unknown) => void = () => undefined;
    (ServerConnection.makeRequest as jest.Mock).mockImplementation(
      () => new Promise(resolve => (answer = resolve))
    );
    void commands.execute(TOGGLE_COMMAND);
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
    expect(FakeSocket.last).toBeNull();

    const enter = new KeyboardEvent('keydown', {
      key: 'Enter',
      keyCode: 13,
      bubbles: true,
      cancelable: true
    });
    input.dispatchEvent(enter);
    // Consumed, stopped, and replayed at once: the stop has no server session to wait for.
    expect(enter.defaultPrevented).toBe(true);
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
    expect(reached).toEqual(['']);

    // The list answers; the stopped start creates no socket and sends no frame.
    answer({ ok: true, status: 200, json: async () => models });
    await flush();
    expect(FakeSocket.last).toBeNull();
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
    expect(reached).toEqual(['']);
    document.removeEventListener('keydown', listener);
    input.remove();
  });

  it('ACC-KEYS-84-ENTER: a replay of an earlier stopping Enter does not stop a dictation started before it', async () => {
    const { commands } = await activate();
    const input = document.createElement('input');
    input.type = 'text';
    document.body.appendChild(input);
    input.focus();
    const reached: string[] = [];
    const listener = (event: Event) => {
      if ((event as KeyboardEvent).key === 'Enter') {
        reached.push(input.value);
      }
    };
    document.addEventListener('keydown', listener);

    // The first dictation stops on Enter; its status stopped is still pending.
    await commands.execute(TOGGLE_COMMAND);
    await flush();
    const first = FakeSocket.last!;
    first.open();
    first.receive({ type: 'status', state: 'listening' });
    const enter = new KeyboardEvent('keydown', {
      key: 'Enter',
      keyCode: 13,
      bubbles: true,
      cancelable: true
    });
    input.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(first.sent).toEqual([START, { type: 'stop' }]);

    // A second dictation starts before the first one reports stopped.
    await commands.execute(TOGGLE_COMMAND);
    await flush();
    const second = FakeSocket.last!;
    expect(second).not.toBe(first);
    second.open();
    second.receive({ type: 'status', state: 'listening' });
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);

    // The first dictation's final text and stopped frame arrive now.
    first.receive({ type: 'text', text: 'last words' });
    first.receive({ type: 'status', state: 'stopped' });

    // The first Enter reaches the field, and the second dictation keeps running.
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
    expect(reached).toEqual(['last words']);

    // The second dictation's own stop then finishes; nothing else is delivered.
    second.receive({ type: 'status', state: 'stopped' });
    expect(input.value).toBe('last words');
    document.removeEventListener('keydown', listener);
    input.remove();
  });

  it('ACC-KEYS-84-ENTER: the replayed Enter keeps the modifiers it was pressed with, so a modified Enter reaches its shortcut', async () => {
    const { commands } = await activate();
    const input = document.createElement('input');
    input.type = 'text';
    document.body.appendChild(input);
    input.focus();
    const reached: KeyboardEvent[] = [];
    const listener = (event: Event) => {
      if ((event as KeyboardEvent).key === 'Enter') {
        reached.push(event as KeyboardEvent);
      }
    };
    document.addEventListener('keydown', listener);

    await commands.execute(TOGGLE_COMMAND);
    await flush();
    const socket = FakeSocket.last!;
    socket.open();
    socket.receive({ type: 'status', state: 'listening' });

    // Ctrl+Enter stops dictation and is consumed, as Enter is.
    const enter = new KeyboardEvent('keydown', {
      key: 'Enter',
      keyCode: 13,
      ctrlKey: true,
      bubbles: true,
      cancelable: true
    });
    input.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);

    // The replay reaches the field as the Enter would without dictation: with Ctrl still held.
    socket.receive({ type: 'status', state: 'stopped' });
    expect(reached.length).toBe(1);
    expect(reached[0].ctrlKey).toBe(true);
    document.removeEventListener('keydown', listener);
    input.remove();
  });

  it('ACC-AUDIO-24-ENABLE ACC-AUDIO-25-RESTORE ACC-INIT-44-LOADING: start turns capture on and sends start; loading shows until listening; stop sends stop, and capture goes off after status stopped', async () => {
    const { commands, audio } = await activate();
    await commands.execute(TOGGLE_COMMAND);
    await flush();
    expect(audio.calls).toEqual(['audio:enable']);

    const socket = FakeSocket.last!;
    expect(socket.url).toBe(
      'ws://localhost:8888/jupyterlab-dictation-extension/stream'
    );
    socket.open();
    expect(socket.sent).toEqual([START]);

    socket.receive({ type: 'status', state: 'loading' });
    expect(Notification.emit).toHaveBeenCalledWith(
      'Loading the speech model',
      'in-progress',
      { autoClose: false }
    );
    socket.receive({ type: 'status', state: 'listening' });
    expect(Notification.dismiss).toHaveBeenCalledWith('progress');

    await commands.execute(TOGGLE_COMMAND);
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
    expect(socket.sent).toEqual([START, { type: 'stop' }]);
    // The remaining text comes first, so capture stays on until status stopped.
    expect(audio.calls).toEqual(['audio:enable']);
    socket.receive({ type: 'status', state: 'stopped' });
    expect(audio.calls).toEqual(['audio:enable', 'audio:disable']);
    expect(audio.on).toBe(false);
  });

  it('ACC-AUDIO-144-STOP-PLAYBACK: a start with the setting on stops the player once; with it off the player is not stopped', async () => {
    const { commands, audio, settings } = await activate();
    await commands.execute(TOGGLE_COMMAND);
    await flush();
    FakeSocket.last!.open();
    expect(audio.player).toEqual([{ action: 'stop' }]);
    await commands.execute(TOGGLE_COMMAND);
    FakeSocket.last!.receive({ type: 'status', state: 'stopped' });

    await settings.set('stopPlayback', false);
    await commands.execute(TOGGLE_COMMAND);
    await flush();
    FakeSocket.last!.open();
    expect(FakeSocket.last!.sent).toEqual([START]);
    expect(audio.player).toEqual([{ action: 'stop' }]);
    await commands.execute(TOGGLE_COMMAND);
    FakeSocket.last!.receive({ type: 'status', state: 'stopped' });
  });

  it('ACC-AUDIO-25-RESTORE: capture that was on before the start is neither enabled nor disabled', async () => {
    const { commands, audio } = await activate();
    audio.on = true;
    await commands.execute(TOGGLE_COMMAND);
    await flush();
    const socket = FakeSocket.last!;
    socket.open();
    await commands.execute(TOGGLE_COMMAND);
    socket.receive({ type: 'status', state: 'stopped' });
    expect(audio.calls).toEqual([]);
    expect(audio.on).toBe(true);
  });

  it('ACC-AUDIO-26-MICERR: a failing audio:enable returns dictation to idle and shows its message', async () => {
    const { commands, audio } = await activate();
    audio.error = 'Microphone permission denied.';
    await commands.execute(TOGGLE_COMMAND);
    await flush();
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
    expect(Notification.error).toHaveBeenCalledWith(
      'Microphone permission denied.'
    );
    expect(FakeSocket.last).toBeNull();
  });

  it('ACC-AUDIO-25-RESTORE: a server error frame stops dictation and shows its message; capture goes off after status stopped', async () => {
    const { commands, audio } = await activate();
    await commands.execute(TOGGLE_COMMAND);
    await flush();
    const socket = FakeSocket.last!;
    socket.open();
    socket.receive({ type: 'error', message: 'parec ended with code 1' });
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
    expect(Notification.error).toHaveBeenCalledWith('parec ended with code 1');
    socket.receive({ type: 'status', state: 'stopped' });
    expect(audio.calls).toEqual(['audio:enable', 'audio:disable']);
  });

  it('ACC-MODEL-49-LANGUAGE ACC-MODEL-52-CHOICE: the start names the model and language of the settings', async () => {
    const { commands, settings } = await activate();
    models.push({ id: 'second', name: 'Second', initialised: true });
    await settings.set('model', 'second');
    await commands.execute(TOGGLE_COMMAND);
    await flush();
    FakeSocket.last!.open();
    expect(FakeSocket.last!.sent).toEqual([
      { type: 'start', model: 'second', language: 'en', punctuation: true }
    ]);
    await commands.execute(TOGGLE_COMMAND);
    FakeSocket.last!.receive({ type: 'status', state: 'stopped' });
  });

  it('ACC-TEXT-96-PUNCTSET: a start carries the punctuation setting, on by default', async () => {
    const { commands, settings } = await activate();
    await commands.execute(TOGGLE_COMMAND);
    await flush();
    FakeSocket.last!.open();
    expect(FakeSocket.last!.sent).toEqual([
      {
        type: 'start',
        model: 'bark-3.0-clean',
        language: 'en',
        punctuation: true
      }
    ]);
    await commands.execute(TOGGLE_COMMAND);
    FakeSocket.last!.receive({ type: 'status', state: 'stopped' });

    await settings.set('punctuation', false);
    await commands.execute(TOGGLE_COMMAND);
    await flush();
    FakeSocket.last!.open();
    expect(FakeSocket.last!.sent).toEqual([
      {
        type: 'start',
        model: 'bark-3.0-clean',
        language: 'en',
        punctuation: false
      }
    ]);
    await commands.execute(TOGGLE_COMMAND);
    FakeSocket.last!.receive({ type: 'status', state: 'stopped' });
  });

  it('ACC-STATUS-68-CARD ACC-MODEL-52-CHOICE: dictation adds the Transcription card under the name in its schema, a new card for each opening of the panel; the next start uses the model chosen in the card', async () => {
    const toolbar = { addFactory: jest.fn() };
    models.push({ id: 'second', name: 'Second', initialised: true });
    const { commands } = await activate(toolbar);
    expect(toolbar.addFactory).toHaveBeenCalledWith(
      'AudioSettings',
      schema['jupyter.lab.toolbars'].AudioSettings[0].name,
      expect.any(Function)
    );
    const factory: () => Widget = toolbar.addFactory.mock.calls[0][2];
    const card = factory();
    expect(factory()).not.toBe(card);
    Widget.attach(card, document.body);
    await flush();

    card.node.querySelector<HTMLInputElement>('input[value="second"]')!.click();
    await flush();
    await commands.execute(TOGGLE_COMMAND);
    await flush();
    FakeSocket.last!.open();
    expect(FakeSocket.last!.sent).toEqual([
      { type: 'start', model: 'second', language: 'en', punctuation: true }
    ]);
    await commands.execute(TOGGLE_COMMAND);
    FakeSocket.last!.receive({ type: 'status', state: 'stopped' });
  });

  /** The Transcription card of the audio settings panel, as the open panel holds it. */
  async function openCard(toolbar: { addFactory: jest.Mock }) {
    const factory: () => Widget = toolbar.addFactory.mock.calls[0][2];
    const card = factory();
    Widget.attach(card, document.body);
    await flush();
    /** The Download or Reset button of the model `id`. */
    const action = (id: string) =>
      card.node
        .querySelector(`input[value="${id}"]`)!
        .closest('.jp-Dictation-model')!
        .querySelector('button')!;
    return { card, action };
  }

  it('ACC-STATUS-71-DOWNLOAD: Download in the card opens the initialisation dialog for that model without Start dictation; the chosen model stays and no dictation starts', async () => {
    const toolbar = { addFactory: jest.fn() };
    models[0].downloaded = true;
    models.push({ id: 'second', name: 'Second', initialised: false });
    const { commands, audio, settings } = await activate(toolbar);
    const { action } = await openCard(toolbar);
    expect(action('second').textContent).toBe('Download');
    let end: (start: boolean) => void = () => undefined;
    (initialise as jest.Mock).mockImplementation(
      () => new Promise(resolve => (end = resolve))
    );

    action('second').click();
    // A second click while the dialog is open, or hidden, opens no second dialog.
    action('second').click();
    await flush();
    expect(initialise).toHaveBeenCalledTimes(1);
    expect((initialise as jest.Mock).mock.calls[0]).toEqual([
      models[1],
      expect.any(Function),
      expect.anything(),
      null,
      false
    ]);

    // The self-test passed and the dialog closed; the card asks the server and shows it.
    models[1].initialised = models[1].downloaded = true;
    end(false);
    await flush();
    expect(action('second').textContent).toBe('Reset');
    expect(settings.composite.model).toBe('bark-3.0-clean');
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
    expect(audio.calls).toEqual([]);
    expect(FakeSocket.last).toBeNull();
  });

  it('ACC-STATUS-72-RESET: Reset in the card sends DELETE for that model, and the card shows it as not on disk; a refused reset shows why', async () => {
    const toolbar = { addFactory: jest.fn() };
    models[0].downloaded = true;
    await activate(toolbar);
    const { action } = await openCard(toolbar);
    const request = ServerConnection.makeRequest as jest.Mock;
    let status = 500;
    request.mockImplementation(async (url: string, init: RequestInit) => {
      if (init.method === 'DELETE' && status === 204) {
        models[0].initialised = models[0].downloaded = false;
      }
      return { ok: status < 400, status, json: async () => models };
    });

    action('bark-3.0-clean').click();
    await flush();
    expect(request.mock.calls[1].slice(0, 2)).toEqual([
      'http://localhost:8888/jupyterlab-dictation-extension/models/bark-3.0-clean',
      { method: 'DELETE' }
    ]);
    expect(Notification.error).toHaveBeenCalledWith(
      'The reset of Underdog Bark 3.0 Clean failed: HTTP 500'
    );
    expect(action('bark-3.0-clean').textContent).toBe('Reset');

    status = 204;
    action('bark-3.0-clean').click();
    await flush();
    expect(action('bark-3.0-clean').textContent).toBe('Download');
    expect(Notification.error).toHaveBeenCalledTimes(1);
  });

  it('ACC-STATUS-72-RESET: Reset is disabled for the model dictation is running with, also after another model is chosen, until dictation stops', async () => {
    const toolbar = { addFactory: jest.fn() };
    models[0].downloaded = true;
    models.push({
      id: 'second',
      name: 'Second',
      initialised: true,
      downloaded: true
    });
    const { commands, settings } = await activate(toolbar);
    const { action } = await openCard(toolbar);
    const disabled = () => [
      action('bark-3.0-clean').disabled,
      action('second').disabled
    ];
    expect(disabled()).toEqual([false, false]);

    await commands.execute(TOGGLE_COMMAND);
    expect(disabled()).toEqual([true, false]);
    await flush();
    FakeSocket.last!.open();
    // Dictation still runs with the model of its start.
    await settings.set('model', 'second');
    expect(disabled()).toEqual([true, false]);

    await commands.execute(TOGGLE_COMMAND);
    expect(disabled()).toEqual([false, false]);
    FakeSocket.last!.receive({ type: 'status', state: 'stopped' });
  });

  it('ACC-INIT-39-DIALOG ACC-MODEL-53-NEWMODEL ACC-INIT-43-UNTILPASS: a start for a model without a pass opens the dialog for it, sends no start and leaves the microphone off', async () => {
    const { commands, audio, settings } = await activate();
    models.push({ id: 'second', name: 'Second', initialised: false });
    (initialise as jest.Mock).mockResolvedValue(false);

    await commands.execute(TOGGLE_COMMAND);
    await flush();
    expect(initialise).not.toHaveBeenCalled();
    FakeSocket.last!.open();
    await commands.execute(TOGGLE_COMMAND);
    FakeSocket.last!.receive({ type: 'status', state: 'stopped' });
    FakeSocket.last = null;
    audio.calls.length = 0;

    await settings.set('model', 'second');
    await commands.execute(TOGGLE_COMMAND);
    await flush();
    expect(initialise).toHaveBeenCalledTimes(1);
    expect((initialise as jest.Mock).mock.calls[0].slice(0, 1)).toEqual([
      models[1]
    ]);
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
    expect(audio.calls).toEqual([]);
    expect(FakeSocket.last).toBeNull();

    // Closed or failed: the next start opens it again.
    await commands.execute(TOGGLE_COMMAND);
    await flush();
    expect(initialise).toHaveBeenCalledTimes(2);
    expect(FakeSocket.last).toBeNull();
  });

  it('ACC-INIT-46-READY: Start dictation after a passed self-test starts dictation', async () => {
    const { commands, audio } = await activate();
    models[0].initialised = false;
    (initialise as jest.Mock).mockImplementation(async () => {
      models[0].initialised = true;
      return true;
    });
    await commands.execute(TOGGLE_COMMAND);
    await flush();
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
    expect(audio.calls).toEqual(['audio:enable']);
    FakeSocket.last!.open();
    expect(FakeSocket.last!.sent).toEqual([START]);
    await commands.execute(TOGGLE_COMMAND);
    FakeSocket.last!.receive({ type: 'status', state: 'stopped' });
  });

  it('ACC-INIT-39-DIALOG: a start while the dialog is open opens no second dialog', async () => {
    const { commands } = await activate();
    models[0].initialised = false;
    (initialise as jest.Mock).mockReturnValue(new Promise(() => undefined));
    await commands.execute(TOGGLE_COMMAND);
    await flush();
    await commands.execute(TOGGLE_COMMAND);
    await flush();
    expect(initialise).toHaveBeenCalledTimes(1);
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
  });

  it('ACC-KEYS-60-INWINDOW: while the dialog is open the dictation key neither starts dictation nor opens a second dialog; its Start dictation still starts', async () => {
    const { commands } = await activate();
    models[0].initialised = false;
    let answer: (start: boolean) => void = () => undefined;
    (initialise as jest.Mock).mockImplementation(
      () => new Promise(resolve => (answer = resolve))
    );
    await commands.execute(TOGGLE_COMMAND);
    await flush();
    expect(initialise).toHaveBeenCalledTimes(1);

    // The self-test has passed and Ready shows, so a start would now run.
    models[0].initialised = true;
    const keys = (event: KeyboardEvent) => commands.processKeydownEvent(event);
    document.body.addEventListener('keydown', keys);
    press({ keyCode: 32, ctrlKey: true, shiftKey: true });
    document.body.removeEventListener('keydown', keys);
    await flush();
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
    expect(FakeSocket.last).toBeNull();
    expect(ServerConnection.makeRequest).toHaveBeenCalledTimes(1);
    expect(initialise).toHaveBeenCalledTimes(1);

    answer(true);
    await flush();
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
    FakeSocket.last!.open();
    expect(FakeSocket.last!.sent).toEqual([START]);
    await commands.execute(TOGGLE_COMMAND);
    FakeSocket.last!.receive({ type: 'status', state: 'stopped' });
  });

  it('ACC-INIT-39-DIALOG: a failing model list returns dictation to idle and says why', async () => {
    const { commands, audio } = await activate();
    (ServerConnection.makeRequest as jest.Mock).mockResolvedValue({
      ok: false,
      status: 404
    });
    await commands.execute(TOGGLE_COMMAND);
    await flush();
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
    expect(Notification.error).toHaveBeenCalledWith(
      'The speech model list failed: HTTP 404'
    );
    expect(audio.calls).toEqual([]);
    expect(FakeSocket.last).toBeNull();
  });

  it('ACC-STATUS-35-VISIBLE ACC-STATUS-38-SETTING: the status section button shows idle and running, unless its setting is off', async () => {
    const { commands, settings } = await activate();
    expect(commands.isVisible(TOGGLE_COMMAND)).toBe(true);
    await commands.execute(TOGGLE_COMMAND);
    expect(commands.isVisible(TOGGLE_COMMAND)).toBe(true);
    await commands.execute(TOGGLE_COMMAND);

    await settings.set('statusButton', false);
    expect(commands.isVisible(TOGGLE_COMMAND)).toBe(false);
    await commands.execute(TOGGLE_COMMAND);
    expect(commands.isVisible(TOGGLE_COMMAND)).toBe(false);
    await commands.execute(TOGGLE_COMMAND);

    await settings.set('statusButton', true);
    expect(commands.isVisible(TOGGLE_COMMAND)).toBe(true);
  });

  it.each([200, 500, 403])(
    'ACC-STATUS-87-NOSERVER-CARD ACC-STATUS-88-NOSERVER-BUTTON: when the server part answers the model list with HTTP %d, activation adds the Transcription and Voice cards and the status section button',
    async status => {
      if (status !== 200) {
        (ServerConnection.makeRequest as jest.Mock).mockResolvedValue({
          ok: false,
          status
        });
      }
      const toolbar = { addFactory: jest.fn() };
      const { commands } = await activate(toolbar);
      expect(toolbar.addFactory).toHaveBeenCalledTimes(2);
      expect(toolbar.addFactory).toHaveBeenCalledWith(
        'AudioSettings',
        schema['jupyter.lab.toolbars'].AudioSettings[0].name,
        expect.any(Function)
      );
      expect(toolbar.addFactory).toHaveBeenCalledWith(
        'AudioSettings',
        schema['jupyter.lab.toolbars'].AudioSettings[1].name,
        expect.any(Function)
      );
      expect(commands.isVisible(TOGGLE_COMMAND)).toBe(true);
      expect(commands.isEnabled(TOGGLE_COMMAND)).toBe(true);
    }
  );

  it.each([
    ['answers 404', async () => ({ ok: false, status: 404 })],
    [
      'cannot be reached',
      async () => {
        throw new TypeError('Failed to fetch');
      }
    ]
  ])(
    'ACC-STATUS-87-NOSERVER-CARD ACC-STATUS-88-NOSERVER-BUTTON: when the server part %s, activation adds no Transcription card and no status section button; the dictation key stays bound and starts nothing',
    async (_, answer) => {
      (ServerConnection.makeRequest as jest.Mock).mockImplementation(answer);
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const toolbar = { addFactory: jest.fn() };
      const { commands } = await activate(toolbar);
      expect(toolbar.addFactory).not.toHaveBeenCalled();
      expect(commands.isVisible(TOGGLE_COMMAND)).toBe(false);

      const keys = (event: KeyboardEvent) =>
        commands.processKeydownEvent(event);
      document.body.addEventListener('keydown', keys);
      press({ keyCode: 32, ctrlKey: true, shiftKey: true });
      document.body.removeEventListener('keydown', keys);
      await flush();
      expect(warn).toHaveBeenCalledWith(
        "Cannot execute key binding 'Ctrl Shift Space': command 'dictation:toggle' is not enabled."
      );
      warn.mockRestore();
      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
      expect(ServerConnection.makeRequest).not.toHaveBeenCalled();
      expect(Notification.error).not.toHaveBeenCalled();
    }
  );

  it('ACC-KEYS-47-AFTERSTOP: the stopping letter is consumed, the next one is not, and text after the stop lands at the caret', async () => {
    const { commands } = await activate();
    const input = document.createElement('input');
    input.type = 'text';
    input.value = 'one two';
    document.body.appendChild(input);
    input.focus();
    await commands.execute(TOGGLE_COMMAND);
    await flush();
    const socket = FakeSocket.last!;
    socket.open();
    socket.receive({ type: 'status', state: 'listening' });

    const key = (keyCode: number) => {
      const event = new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        keyCode
      });
      input.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(key(65)).toBe(true);
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
    expect(key(66)).toBe(false);

    input.setSelectionRange(3, 3);
    socket.receive({ type: 'text', text: 'hi' });
    expect(input.value).toBe('one hi two');
    socket.receive({ type: 'status', state: 'stopped' });
    input.remove();
  });

  it('ACC-TEXT-225-EDITABLE ACC-TEXT-48-OPENER: a focused contenteditable field shows the draft in a label and takes each segment at the caret, with the opener spacing', async () => {
    const { commands } = await activate();
    const box = document.createElement('div');
    box.setAttribute('contenteditable', 'true');
    box.textContent = 'call()';
    document.body.appendChild(box);
    box.focus();
    // The caret between the brackets.
    document.getSelection()!.collapse(box.firstChild!, 5);
    // jsdom has no execCommand; the browser's insertion fires the input event itself.
    const execCommand = jest.fn(() => true);
    document.execCommand = execCommand;
    await commands.execute(TOGGLE_COMMAND);
    await flush();
    const socket = FakeSocket.last!;
    socket.open();
    socket.receive({ type: 'status', state: 'listening' });

    socket.receive({ type: 'draft', text: 'hello' });
    expect(
      document.querySelector('.jp-Dictation-draftLabel')?.textContent
    ).toBe('hello');
    expect(box.textContent).toBe('call()');
    socket.receive({ type: 'text', text: 'hello' });
    expect(execCommand).toHaveBeenLastCalledWith('insertText', false, 'hello');
    document.getSelection()!.collapse(box.firstChild!, 6);
    socket.receive({ type: 'text', text: 'world' });
    expect(execCommand).toHaveBeenLastCalledWith('insertText', false, ' world');
    await commands.execute(TOGGLE_COMMAND);
    socket.receive({ type: 'status', state: 'stopped' });
    delete (document as any).execCommand;
    box.remove();
  });
});

describe('ACC-TEXT-258-FRAME: the focus is in a field of a page in an iframe', () => {
  let frame: HTMLIFrameElement;
  let page: Document;
  let end: () => Promise<void>;

  beforeEach(() => {
    frame = document.createElement('iframe');
    document.body.appendChild(frame);
    page = frame.contentDocument!;
  });

  // The stop ends every dictation, so none runs into the next test.
  afterEach(async () => {
    await end();
    jest.restoreAllMocks();
    frame.remove();
  });

  /** A focused field of the page: a text area, or a contenteditable box with the caret at its end. */
  function field<T extends HTMLElement>(tag: string, text = ''): T {
    const node = page.createElement(tag) as T;
    node.textContent = text;
    if (tag === 'div') {
      node.setAttribute('contenteditable', 'true');
    }
    page.body.appendChild(node);
    frame.focus();
    node.focus();
    if (tag === 'div') {
      page.getSelection()!.selectAllChildren(node);
      page.getSelection()!.collapseToEnd();
    }
    expect(document.activeElement).toBe(frame);
    expect(page.activeElement).toBe(node);
    return node;
  }

  async function dictate() {
    const { commands } = await activate();
    await commands.execute(TOGGLE_COMMAND);
    await flush();
    const socket = FakeSocket.last!;
    socket.open();
    socket.receive({ type: 'status', state: 'listening' });
    end = async () => {
      if (commands.isToggled(TOGGLE_COMMAND)) {
        await commands.execute(TOGGLE_COMMAND);
      }
      socket.receive({ type: 'status', state: 'stopped' });
    };
    return { commands, socket };
  }

  /** Presses a key in the page. */
  function pressIn(target: Element, init: KeyboardEventInit): KeyboardEvent {
    const event = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      ...init
    });
    target.dispatchEvent(event);
    return event;
  }

  it('text goes in at the caret of a text area, and the draft shows under it, at its place on the lab page', async () => {
    const area = field<HTMLTextAreaElement>('textarea', 'one two');
    area.setSelectionRange(3, 3);
    frame.getBoundingClientRect = () => ({ left: 100, top: 50 }) as DOMRect;
    jest.spyOn(frame, 'clientLeft', 'get').mockReturnValue(2);
    jest.spyOn(frame, 'clientTop', 'get').mockReturnValue(3);
    area.getBoundingClientRect = () =>
      ({ left: 10, right: 310, top: 20, bottom: 44 }) as DOMRect;
    const { socket } = await dictate();

    socket.receive({ type: 'draft', text: 'and' });
    const label = document.querySelector<HTMLElement>(
      '.jp-Dictation-draftLabel'
    )!;
    expect(label.textContent).toBe('and');
    expect(label.style.left).toBe('112px');
    expect(label.style.top).toBe('97px');
    expect(label.style.maxWidth).toBe('300px');
    // A press in the page moves the caret, as one in the lab.
    area.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(label.isConnected).toBe(false);

    socket.receive({ type: 'text', text: 'and a half' });
    expect(area.value).toBe('one and a half two');
    expect(Notification.info).not.toHaveBeenCalled();
  });

  it('an editor of the page that takes the text itself gets it in a beforeinput event, with the space before a second segment that comes before it shows the first', async () => {
    const box = field('div', 'call');
    const execCommand = jest.fn(() => true);
    page.execCommand = execCommand;
    const taken: Array<string | null> = [];
    box.addEventListener('beforeinput', event => {
      expect(event).toBeInstanceOf((frame.contentWindow as any).InputEvent);
      expect(event.inputType).toBe('insertText');
      event.preventDefault();
      taken.push(event.data);
    });
    const { socket } = await dictate();
    socket.receive({ type: 'text', text: '(' });
    socket.receive({ type: 'text', text: 'hello' });
    socket.receive({ type: 'text', text: 'world' });
    expect(taken).toEqual([' (', 'hello', ' world']);
    expect(execCommand).not.toHaveBeenCalled();

    // Once the page shows a change, the text before the caret alone decides.
    box.textContent = '';
    page.getSelection()!.collapse(box, 0);
    await flush();
    socket.receive({ type: 'text', text: 'next' });
    expect(taken[3]).toBe('next');
  });

  it('a plain contenteditable field of the page, also one of a code editor, takes the insertion of its own document', async () => {
    field('div', 'call').className = 'cm-editor';
    const execCommand = jest.fn(() => true);
    page.execCommand = execCommand;
    const { socket } = await dictate();
    socket.receive({ type: 'text', text: 'hello' });
    expect(execCommand.mock.calls).toEqual([['insertText', false, ' hello']]);
  });

  it('ACC-KEYS-16-ANYKEY: a letter and the dictation key pressed in the page stop dictation, a modifier alone does not; after the stop the page keeps no listener', async () => {
    const area = field('textarea');
    const { commands, socket } = await dictate();
    expect(
      pressIn(area, { keyCode: 16, shiftKey: true }).defaultPrevented
    ).toBe(false);
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);

    expect(pressIn(area, { keyCode: 65 }).defaultPrevented).toBe(true);
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
    expect(pressIn(area, { keyCode: 65 }).defaultPrevented).toBe(false);
    socket.receive({ type: 'status', state: 'stopped' });

    // The lab's command does not get the key of a page, so the listener stops for it.
    await commands.execute(TOGGLE_COMMAND);
    expect(
      pressIn(area, { keyCode: 32, ctrlKey: true, shiftKey: true })
        .defaultPrevented
    ).toBe(true);
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
  });

  it('ACC-KEYS-84-ENTER: Enter pressed in a page that got the focus after the start reaches its field once, after the final text', async () => {
    const { commands, socket } = await dictate();
    const area = field<HTMLTextAreaElement>('textarea');
    window.dispatchEvent(new Event('blur')); // as the browser sends when the focus goes into an iframe
    const reached: string[] = [];
    page.addEventListener('keydown', event => {
      reached.push(`${event.key} ${area.value}`);
    });
    const enter = pressIn(area, { key: 'Enter', keyCode: 13 });
    expect(enter.defaultPrevented).toBe(true);
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
    expect(reached).toEqual([]);
    socket.receive({ type: 'text', text: 'final words' });
    socket.receive({ type: 'status', state: 'stopped' });
    expect(reached).toEqual(['Enter final words']);
  });

  it('the focus goes back to the field of the page after a click on the status section button', async () => {
    const area = field('textarea');
    const { commands } = await dictate();
    const button = document.createElement('button');
    document.body.appendChild(button);
    void commands.execute(TOGGLE_COMMAND, { toolbar: true });
    // The toolbar button takes the focus, and the browser clears that of the page.
    button.focus();
    area.blur();
    await flush();
    expect(document.activeElement).toBe(frame);
    expect(page.activeElement).toBe(area);
    button.remove();
  });

  it('DEF-TEXT-72-LAST-WORD: a word that arrives right after the click on the status section button that stops dictation goes into the field', async () => {
    const area = field<HTMLTextAreaElement>('textarea');
    const { commands, socket } = await dictate();
    const button = document.createElement('button');
    document.body.appendChild(button);
    // As JupyterLab's toolbar button does: the command first, then the focus on the button.
    button.onclick = () => {
      void commands.execute(TOGGLE_COMMAND, { toolbar: true });
      button.focus();
      area.blur();
    };
    button.click();
    await Promise.resolve(); // the click has ended and no timer has run yet
    socket.receive({ type: 'text', text: 'last' });
    expect(area.value).toBe('last');
    button.remove();
  });

  it('ACC-TEXT-31-NOTARGET: a page of another origin takes no text and raises no error', async () => {
    field('textarea');
    jest.spyOn(frame, 'contentDocument', 'get').mockReturnValue(null);
    const { socket } = await dictate();
    socket.receive({ type: 'draft', text: 'hello' });
    socket.receive({ type: 'text', text: 'hello' });
    expect(document.querySelector('.jp-Dictation-draftLabel')).toBeNull();
    expect(Notification.info).toHaveBeenCalledTimes(1);
  });
});

describe('ACC-MODEL-91-LANGSWITCH: the chosen model does not have the saved language', () => {
  beforeEach(() => {
    const model = (id: string, languages: string[]) => ({
      id,
      name: id,
      initialised: true,
      languages
    });
    models = [
      model('one', ['en']),
      model('hint', ['en', 'pl']),
      model('detect', ['auto', 'de', 'pl'])
    ];
  });

  /**
   * The start frame of a dictation started now. Its request for the model list is the only
   * one since the activation.
   */
  async function started(commands: CommandRegistry) {
    expect(ServerConnection.makeRequest).not.toHaveBeenCalled();
    await commands.execute(TOGGLE_COMMAND);
    await flush();
    expect(ServerConnection.makeRequest).toHaveBeenCalledTimes(1);
    const socket = FakeSocket.last!;
    socket.open();
    await commands.execute(TOGGLE_COMMAND);
    socket.receive({ type: 'status', state: 'stopped' });
    return socket.sent[0];
  }

  it.each([
    ['hint', 'pl', 'one', 'en'],
    ['hint', 'en', 'detect', 'auto'],
    ['detect', 'auto', 'hint', 'en'],
    ['hint', 'pl', 'detect', 'pl']
  ])(
    'from %s with %s to %s: the language is %s, saved only when it changes, and the next start sends it',
    async (from, before, to, after) => {
      const { commands, settings } = await activate(undefined, undefined, {
        model: from,
        language: before
      });
      const set = jest.spyOn(settings, 'set');

      await settings.set('model', to);
      expect(set.mock.calls.slice(1)).toEqual(
        after === before ? [] : [['language', after]]
      );
      expect(settings.composite).toMatchObject({ model: to, language: after });

      expect(await started(commands)).toEqual({
        type: 'start',
        model: to,
        language: after,
        punctuation: true
      });
    }
  );

  it('a language that does not fit when the page loads changes too', async () => {
    const { commands, settings } = await activate(undefined, undefined, {
      model: 'one',
      language: 'pl'
    });
    expect(settings.composite.language).toBe('en');
    expect(await started(commands)).toEqual({
      type: 'start',
      model: 'one',
      language: 'en',
      punctuation: true
    });
  });

  it('a save that fails shows its reason, and the next start still sends a language the model has', async () => {
    const { commands, settings } = await activate(undefined, undefined, {
      model: 'hint',
      language: 'pl'
    });
    const set = settings.set;
    jest.spyOn(settings, 'set').mockImplementation(async (key, value) => {
      if (key === 'language') {
        throw new Error('The save failed.');
      }
      await set(key, value);
    });

    await settings.set('model', 'one');
    await flush();
    expect(Notification.error).toHaveBeenCalledWith('The save failed.');
    expect(await started(commands)).toEqual({
      type: 'start',
      model: 'one',
      language: 'en',
      punctuation: true
    });
  });
});

describe('jupyterlab-dictation start and stop through the event bus', () => {
  let focus: jest.SpyInstance;
  beforeEach(() => {
    focus = jest.spyOn(document, 'hasFocus').mockReturnValue(true);
  });
  afterEach(() => focus.mockRestore());

  it('ACC-CLI-79-START: a start starts dictation in the tab with the focus, as the button does; a tab without the focus and a tab that runs dictation do nothing', async () => {
    const { commands, events, audio } = await activate();
    focus.mockReturnValue(false);
    events.emit({ schema_id: DICTATION_EVENT, action: 'start' });
    await flush();
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
    expect(FakeSocket.last).toBeNull();

    focus.mockReturnValue(true);
    events.emit({ schema_id: DICTATION_EVENT, action: 'start' });
    await flush();
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
    expect(audio.calls).toEqual(['audio:enable']);
    const socket = FakeSocket.last!;
    socket.open();
    expect(socket.sent).toEqual([START]);

    // A second start neither stops nor starts again.
    events.emit({ schema_id: DICTATION_EVENT, action: 'start' });
    await flush();
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
    expect(FakeSocket.last).toBe(socket);
    expect(socket.sent).toEqual([START]);
  });

  it('ACC-CLI-80-STOP: a stop stops the running dictation as a key does; an event of another schema does nothing', async () => {
    const { commands, events } = await activate();
    await commands.execute(TOGGLE_COMMAND);
    await flush();
    const socket = FakeSocket.last!;
    socket.open();
    socket.receive({ type: 'status', state: 'listening' });

    events.emit({ schema_id: 'https://example.org/other', action: 'stop' });
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);

    // The focus does not matter for a stop.
    focus.mockReturnValue(false);
    events.emit({ schema_id: DICTATION_EVENT, action: 'stop' });
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
    expect(socket.sent).toEqual([START, { type: 'stop' }]);
    socket.receive({ type: 'status', state: 'stopped' });
  });
});

describe('ACC-TEXT-70-DRAFT: the draft frame', () => {
  const labels = () =>
    Array.from(document.querySelectorAll('.jp-Dictation-draftLabel')).map(
      label => label.textContent
    );
  let input: HTMLInputElement;

  beforeEach(() => {
    input = document.createElement('input');
    input.type = 'text';
    document.body.appendChild(input);
    input.focus();
  });

  afterEach(() => input.remove());

  /** Starts dictation; `end` stops it, so no dictation runs into the next test. */
  async function dictate(trackers?: {
    notebooks?: object;
    terminals?: object;
  }) {
    const { commands } = await activate(undefined, trackers);
    await commands.execute(TOGGLE_COMMAND);
    await flush();
    const socket = FakeSocket.last!;
    socket.open();
    socket.receive({ type: 'status', state: 'listening' });
    const end = async () => {
      if (commands.isToggled(TOGGLE_COMMAND)) {
        await commands.execute(TOGGLE_COMMAND);
      }
      socket.receive({ type: 'status', state: 'stopped' });
    };
    return { commands, socket, end };
  }

  it('a draft shows in a label at the focused field and is not written; the next draft replaces it and an empty one removes it', async () => {
    const { socket, end } = await dictate();
    socket.receive({ type: 'draft', text: 'hello' });
    expect(labels()).toEqual(['hello']);
    socket.receive({ type: 'draft', text: 'hello world' });
    expect(labels()).toEqual(['hello world']);
    expect(input.value).toBe('');
    socket.receive({ type: 'draft', text: '' });
    expect(labels()).toEqual([]);
    await end();
  });

  it('final text is written and removes its draft; the draft after it holds what is still not final', async () => {
    const { socket, end } = await dictate();
    socket.receive({ type: 'draft', text: 'hello wor' });
    socket.receive({ type: 'text', text: 'Hello,' });
    expect(input.value).toBe('Hello,');
    expect(labels()).toEqual([]);
    socket.receive({ type: 'draft', text: 'world' });
    expect(labels()).toEqual(['world']);
    expect(input.value).toBe('Hello,');
    await end();
  });

  it('a key press removes the draft; a draft after the stop shows nothing, and the final text after it is still written', async () => {
    const { commands, socket, end } = await dictate();
    socket.receive({ type: 'draft', text: 'hello' });
    expect(labels()).toEqual(['hello']);
    press({ keyCode: 65 });
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
    expect(labels()).toEqual([]);
    socket.receive({ type: 'draft', text: 'hello' });
    expect(labels()).toEqual([]);
    socket.receive({ type: 'text', text: 'Hello.' });
    expect(input.value).toBe('Hello.');
    await end();
  });

  it('the draft goes when the field loses the focus, and at a pointer press', async () => {
    const { socket, end } = await dictate();
    socket.receive({ type: 'draft', text: 'hello' });
    expect(labels()).toEqual(['hello']);
    input.blur();
    expect(labels()).toEqual([]);

    input.focus();
    socket.receive({ type: 'draft', text: 'hello' });
    expect(labels()).toEqual(['hello']);
    input.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(labels()).toEqual([]);
    await end();
  });

  it('with nothing that takes text in focus, a draft shows nowhere', async () => {
    const { socket, end } = await dictate();
    input.blur();
    socket.receive({ type: 'draft', text: 'hello' });
    expect(labels()).toEqual([]);
    expect(Notification.info).not.toHaveBeenCalled();
    await end();
  });

  it('ACC-TEXT-31-NOTARGET: with nothing that takes text in focus, two segments and a draft show one no-active-input message, never the dictated text; a new dictation shows it again', async () => {
    const { commands, socket, end } = await dictate();
    input.blur();
    socket.receive({ type: 'text', text: 'remember the milk' });
    socket.receive({ type: 'draft', text: 'the' });
    socket.receive({ type: 'text', text: 'and eggs' });
    expect((Notification.info as jest.Mock).mock.calls).toEqual([
      ['No active input']
    ]);
    await end();

    await commands.execute(TOGGLE_COMMAND);
    await flush();
    const next = FakeSocket.last!;
    next.open();
    next.receive({ type: 'status', state: 'listening' });
    next.receive({ type: 'text', text: 'again' });
    expect((Notification.info as jest.Mock).mock.calls).toEqual([
      ['No active input'],
      ['No active input']
    ]);
    await commands.execute(TOGGLE_COMMAND);
    next.receive({ type: 'status', state: 'stopped' });
  });

  it('a draft shows in the label at the focused terminal, and nothing goes to the shell', async () => {
    document.body.insertAdjacentHTML(
      'beforeend',
      '<div class="jp-Terminal"><textarea></textarea></div>'
    );
    const node = document.body.lastElementChild!;
    const send = jest.fn();
    const terminal = { node, content: { node, session: { send } } };
    const terminals = {
      find: (test: (widget: object) => boolean) => [terminal].find(test)
    };
    const { socket, end } = await dictate({ terminals });
    node.querySelector('textarea')!.focus();
    socket.receive({ type: 'draft', text: 'touch notes' });
    expect(labels()).toEqual(['touch notes']);
    expect(send).not.toHaveBeenCalled();
    await end();
    node.remove();
  });

  it('a draft shows after the caret of the focused cell editor, in no label, and the cell keeps its text', async () => {
    const view = new EditorView({ doc: 'ab', parent: document.body });
    // jsdom has no scrollIntoView, which the draft calls.
    HTMLElement.prototype.scrollIntoView = jest.fn();
    // jsdom gives the focus to an element with a tab index only.
    view.contentDOM.tabIndex = 0;
    const editor = { host: view.dom.parentElement, hasFocus: () => true };
    const { socket, end } = await dictate({
      notebooks: { activeCell: { editor } }
    });
    view.contentDOM.focus();
    socket.receive({ type: 'draft', text: 'hello' });
    expect(
      view.contentDOM.querySelector('.jp-Dictation-draft')?.textContent
    ).toBe('hello');
    expect(labels()).toEqual([]);
    expect(view.state.doc.toString()).toBe('ab');
    await end();
    expect(view.contentDOM.querySelector('.jp-Dictation-draft')).toBeNull();
    view.destroy();
  });
});

describe('terminal finishing phrase', () => {
  const PHRASE = 'please execute command';

  /** A focused terminal widget the tracker finds. */
  function terminalTarget() {
    document.body.insertAdjacentHTML(
      'beforeend',
      '<div class="jp-Terminal"><textarea></textarea></div>'
    );
    const node = document.body.lastElementChild!;
    const send = jest.fn();
    const terminal = { node, content: { node, session: { send } } };
    const terminals = {
      find: (test: (widget: object) => boolean) => [terminal].find(test)
    };
    node.querySelector('textarea')!.focus();
    return { node, send, terminals };
  }

  /** The text of each stdin message the terminal received, in order. */
  const sent = (send: jest.Mock) =>
    send.mock.calls.map(([message]) => message.content[0]);

  /** Starts dictation with the saved settings in the focused terminal. */
  async function started(
    saved: Record<string, unknown> = {},
    target = terminalTarget()
  ) {
    const { commands, settings } = await activate(
      undefined,
      { terminals: target.terminals },
      saved
    );
    await commands.execute(TOGGLE_COMMAND);
    await flush();
    const socket = FakeSocket.last!;
    socket.open();
    socket.receive({ type: 'status', state: 'listening' });
    return { ...target, commands, socket, settings };
  }

  /** The setting values and the stdin sequence each finishing key sends. */
  const keys: Array<[string, string]> = [
    ['enter', '\r'],
    ['shift+enter', '\n'],
    ['ctrl+enter', '\r'],
    ['cmd+enter', '\r']
  ];

  /**
   * A focused terminal widget holding a real xterm.js terminal, whose input goes to the
   * session as JupyterLab's terminal widget sends it (ACC-TEXT-251). jsdom has no canvas,
   * which xterm.js only measures colours and text with, from its load on; xterm.js 6.1
   * refuses to open without one.
   */
  function xtermTarget() {
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      createLinearGradient: () => ({}),
      measureText: () => ({ width: 1 })
    } as unknown as null);
    const { Terminal: XTerm } = jest.requireActual(
      '@xterm/xterm'
    ) as typeof import('@xterm/xterm');
    document.body.insertAdjacentHTML(
      'beforeend',
      '<div class="jp-Terminal"></div>'
    );
    const node = document.body.lastElementChild as HTMLElement;
    const send = jest.fn();
    const xterm = new XTerm();
    xterm.open(node);
    xterm.onData(data => send({ type: 'stdin', content: [data] }));
    const terminal = { node, content: { node, session: { send } } };
    const terminals = {
      find: (test: (widget: object) => boolean) => [terminal].find(test)
    };
    node.querySelector('textarea')!.focus();
    return { node, send, terminals };
  }

  /** Two terminal widgets the tracker finds, the first focused. */
  function terminalPair() {
    const opened = [0, 1].map(() => {
      document.body.insertAdjacentHTML(
        'beforeend',
        '<div class="jp-Terminal"><textarea></textarea></div>'
      );
      const node = document.body.lastElementChild!;
      const send = jest.fn();
      const terminal = { node, content: { node, session: { send } } };
      return { node, send, terminal };
    });
    const terminals = {
      find: (test: (widget: object) => boolean) =>
        [opened[0].terminal, opened[1].terminal].find(test)
    };
    opened[0].node.querySelector('textarea')!.focus();
    return { a: opened[0], b: opened[1], terminals };
  }

  /** Starts dictation with the saved settings in the first of two tracked terminals. */
  async function startedPair(saved: Record<string, unknown> = {}) {
    const target = terminalPair();
    const { commands } = await activate(
      undefined,
      { terminals: target.terminals },
      saved
    );
    await commands.execute(TOGGLE_COMMAND);
    await flush();
    const socket = FakeSocket.last!;
    socket.open();
    socket.receive({ type: 'status', state: 'listening' });
    return { ...target, commands, socket };
  }

  it('ACC-TEXT-234-FINISH-ENTER ACC-TEXT-236-FINISH-LAST: a terminal dictation ending in the phrase writes the text before it, never writes the phrase, presses Enter and finishes', async () => {
    const { node, send, socket, commands } = await started({
      terminalFinishPhrase: PHRASE,
      terminalFinishContinue: false
    });
    try {
      socket.receive({ type: 'text', text: 'echo hi' });
      socket.receive({ type: 'text', text: ' Please, execute' });
      expect(sent(send)).toEqual(['echo hi']);
      socket.receive({ type: 'text', text: ' command.' });
      expect(sent(send)).toEqual(['echo hi']);
      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);

      // The empty draft closes the decode; the phrase stops dictation without a key press,
      // and Enter is sent once status stopped confirms nothing else follows.
      socket.receive({ type: 'draft', text: '' });
      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
      expect(socket.sent).toContainEqual({ type: 'stop' });
      expect(sent(send)).toEqual(['echo hi']);

      socket.receive({ type: 'status', state: 'stopped' });
      expect(sent(send)).toEqual(['echo hi', '\r']);
    } finally {
      node.remove();
    }
  });

  it.each(keys)(
    'ACC-TEXT-239-FINISH-KEY: with the finishing key %s, the phrase sends the configured sequence and finishes',
    async (key, sequence) => {
      const { node, send, socket } = await started({
        terminalFinishPhrase: PHRASE,
        terminalFinishKey: key,
        terminalFinishContinue: false
      });
      try {
        socket.receive({ type: 'text', text: 'echo hi' });
        socket.receive({ type: 'text', text: ' Please execute command.' });
        expect(sent(send)).toEqual(['echo hi']);

        socket.receive({ type: 'draft', text: '' });
        socket.receive({ type: 'status', state: 'stopped' });
        expect(sent(send)).toEqual(['echo hi', sequence]);
      } finally {
        node.remove();
      }
    }
  );

  it.each([
    ['ctrl+j', '\n'],
    ['ctrl+c', '\x03'],
    ['alt+f', '\x1bf'],
    ['tab', '\t']
  ])(
    'ACC-TEXT-251-KEY-RECORD: with the recorded combination %s, the phrase sends what xterm.js makes of that key press, %j, and finishes',
    async (key, sequence) => {
      const { node, send, socket } = await started(
        {
          terminalFinishPhrases: [PHRASE],
          terminalFinishKey: key,
          terminalFinishContinue: false
        },
        xtermTarget()
      );
      try {
        socket.receive({ type: 'text', text: 'echo hi' });
        socket.receive({ type: 'text', text: ' Please execute command.' });
        socket.receive({ type: 'draft', text: '' });
        socket.receive({ type: 'status', state: 'stopped' });
        expect(sent(send)).toEqual(['echo hi', sequence]);
      } finally {
        node.remove();
      }
    }
  );

  it('ACC-TEXT-251-KEY-RECORD ACC-TEXT-243-FINISH-CONTINUE: with the continue switch on, the recorded combination is sent and its key press does not stop dictation', async () => {
    const { node, send, socket, commands } = await started(
      { terminalFinishPhrases: [PHRASE], terminalFinishKey: 'ctrl+j' },
      xtermTarget()
    );
    try {
      socket.receive({ type: 'text', text: 'echo hi please execute command' });
      socket.receive({ type: 'draft', text: '' });
      expect(sent(send)).toEqual(['echo hi', '\n']);
      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
      expect(socket.sent).not.toContainEqual({ type: 'stop' });
    } finally {
      await commands.execute(TOGGLE_COMMAND);
      node.remove();
    }
  });

  it('ACC-TEXT-240-FINISH-TOGGLE: with the finishing phrase off, the phrase words are written as ordinary text with no stop and no key sent', async () => {
    const { node, send, socket, commands } = await started({
      terminalFinishPhrase: PHRASE,
      terminalFinishEnabled: false
    });
    try {
      socket.receive({ type: 'text', text: 'echo please execute command' });
      expect(sent(send)).toEqual(['echo please execute command']);
      socket.receive({ type: 'draft', text: '' });
      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
      expect(socket.sent).not.toContainEqual({ type: 'stop' });

      await commands.execute(TOGGLE_COMMAND);
      socket.receive({ type: 'status', state: 'stopped' });
      expect(sent(send)).toEqual(['echo please execute command']);
    } finally {
      node.remove();
    }
  });

  it('ACC-TEXT-240-FINISH-TOGGLE: a change of terminalFinishEnabled through loaded.changed updates the behaviour', async () => {
    const { node, send, socket, commands, settings } = await started({
      terminalFinishPhrase: PHRASE
    });
    try {
      await settings.set('terminalFinishEnabled', false);
      socket.receive({ type: 'text', text: 'echo please execute command' });
      expect(sent(send)).toEqual(['echo please execute command']);
      socket.receive({ type: 'draft', text: '' });
      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
      expect(socket.sent).not.toContainEqual({ type: 'stop' });

      await commands.execute(TOGGLE_COMMAND);
      socket.receive({ type: 'status', state: 'stopped' });
      expect(sent(send)).toEqual(['echo please execute command']);
    } finally {
      node.remove();
    }
  });

  it('ACC-TEXT-243-FINISH-CONTINUE: with the continue switch on by default, the phrase sends the key and dictation keeps listening for the next command on a fresh line', async () => {
    const { node, send, socket, commands } = await started({
      terminalFinishPhrase: PHRASE
    });
    try {
      socket.receive({ type: 'text', text: 'echo hi' });
      socket.receive({ type: 'text', text: ' Please execute command.' });
      expect(sent(send)).toEqual(['echo hi']);

      socket.receive({ type: 'draft', text: '' });
      expect(sent(send)).toEqual(['echo hi', '\r']);
      expect(socket.sent).not.toContainEqual({ type: 'stop' });
      expect(socket.readyState).toBe(FakeSocket.OPEN);
      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);

      // Repeated empty drafts send no second key.
      socket.receive({ type: 'draft', text: '' });
      expect(sent(send)).toEqual(['echo hi', '\r']);

      // The next command starts a new line, with no leading space.
      socket.receive({ type: 'text', text: 'ls' });
      expect(sent(send)).toEqual(['echo hi', '\r', 'ls']);
      expect(socket.sent).not.toContainEqual({ type: 'stop' });
      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);

      // Stopping later finishes without sending another key.
      await commands.execute(TOGGLE_COMMAND);
      socket.receive({ type: 'status', state: 'stopped' });
      expect(sent(send)).toEqual(['echo hi', '\r', 'ls']);
    } finally {
      node.remove();
    }
  });

  it('ACC-TEXT-243-FINISH-CONTINUE: with the continue switch on, the configured finishing key is sent and dictation keeps listening', async () => {
    const { node, send, socket, commands } = await started({
      terminalFinishPhrase: PHRASE,
      terminalFinishKey: 'shift+enter'
    });
    try {
      socket.receive({ type: 'text', text: 'echo hi' });
      socket.receive({ type: 'text', text: ' Please execute command.' });
      socket.receive({ type: 'draft', text: '' });
      expect(sent(send)).toEqual(['echo hi', '\n']);
      expect(socket.sent).not.toContainEqual({ type: 'stop' });
      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);

      socket.receive({ type: 'text', text: 'ls' });
      expect(sent(send)).toEqual(['echo hi', '\n', 'ls']);
    } finally {
      node.remove();
    }
  });

  it('ACC-TEXT-243-FINISH-CONTINUE: with the continue switch off, the empty draft stops dictation and only status stopped sends the key', async () => {
    const { node, send, socket, commands } = await started({
      terminalFinishPhrase: PHRASE,
      terminalFinishContinue: false
    });
    try {
      socket.receive({ type: 'text', text: 'echo hi' });
      socket.receive({ type: 'text', text: ' Please execute command.' });
      socket.receive({ type: 'draft', text: '' });
      expect(socket.sent).toContainEqual({ type: 'stop' });
      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
      expect(sent(send)).toEqual(['echo hi']);

      socket.receive({ type: 'status', state: 'stopped' });
      expect(sent(send)).toEqual(['echo hi', '\r']);
    } finally {
      node.remove();
    }
  });

  it('ACC-TEXT-243-FINISH-CONTINUE: a change of terminalFinishContinue through loaded.changed updates the behaviour', async () => {
    const { node, send, socket, settings } = await started({
      terminalFinishPhrase: PHRASE
    });
    try {
      await settings.set('terminalFinishContinue', false);
      socket.receive({ type: 'text', text: 'echo hi' });
      socket.receive({ type: 'text', text: ' Please execute command.' });
      socket.receive({ type: 'draft', text: '' });
      expect(socket.sent).toContainEqual({ type: 'stop' });
      expect(sent(send)).toEqual(['echo hi']);

      socket.receive({ type: 'status', state: 'stopped' });
      expect(sent(send)).toEqual(['echo hi', '\r']);
    } finally {
      node.remove();
    }
  });

  it('ACC-TEXT-243-FINISH-CONTINUE: after the continue-on phrase sends its key, the end mark of the stopped dictation is not typed and no second key is sent; a following word still writes', async () => {
    const { node, send, socket, commands } = await started({
      terminalFinishPhrase: PHRASE
    });
    try {
      socket.receive({ type: 'text', text: 'echo hi please execute command' });
      expect(sent(send)).toEqual(['echo hi']);

      socket.receive({ type: 'draft', text: '' });
      expect(sent(send)).toEqual(['echo hi', '\r']);
      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);

      // Stopping later drains the server's standalone end mark: it stays untyped, with no second key.
      await commands.execute(TOGGLE_COMMAND);
      socket.receive({ type: 'text', text: '.' });
      socket.receive({ type: 'draft', text: '' });
      socket.receive({ type: 'status', state: 'stopped' });
      expect(sent(send)).toEqual(['echo hi', '\r']);

      // A following word-bearing text is ordinary new dictation.
      socket.receive({ type: 'text', text: 'ls' });
      expect(sent(send)).toEqual(['echo hi', '\r', 'ls']);
    } finally {
      node.remove();
    }
  });

  it('ACC-TEXT-243-FINISH-CONTINUE: after the continue-on phrase sends its key, a draft while focus is elsewhere keeps the sent hold so the end mark after refocus and stop stays untyped', async () => {
    const { node, send, socket, commands } = await started({
      terminalFinishPhrase: PHRASE
    });
    try {
      socket.receive({ type: 'text', text: 'echo hi please execute command' });
      socket.receive({ type: 'draft', text: '' });
      expect(sent(send)).toEqual(['echo hi', '\r']);

      const textarea = node.querySelector('textarea')!;
      textarea.blur();
      socket.receive({ type: 'draft', text: '' });
      expect(sent(send)).toEqual(['echo hi', '\r']);

      textarea.focus();
      await commands.execute(TOGGLE_COMMAND);
      socket.receive({ type: 'text', text: '.' });
      socket.receive({ type: 'draft', text: '' });
      socket.receive({ type: 'status', state: 'stopped' });
      expect(sent(send)).toEqual(['echo hi', '\r']);
    } finally {
      node.remove();
    }
  });

  it('ACC-TEXT-243-FINISH-CONTINUE: after the continue-on phrase sends its key, focus moving to another terminal before stop still keeps the end mark untyped in both terminals', async () => {
    const { a, b, socket, commands } = await startedPair({
      terminalFinishPhrase: PHRASE
    });
    try {
      socket.receive({ type: 'text', text: 'echo hi please execute command' });
      socket.receive({ type: 'draft', text: '' });
      expect(sent(a.send)).toEqual(['echo hi', '\r']);

      b.node.querySelector('textarea')!.focus();
      await commands.execute(TOGGLE_COMMAND);
      socket.receive({ type: 'text', text: '.' });
      socket.receive({ type: 'draft', text: '' });
      socket.receive({ type: 'status', state: 'stopped' });
      expect(sent(a.send)).toEqual(['echo hi', '\r']);
      expect(sent(b.send)).toEqual([]);
    } finally {
      a.node.remove();
      b.node.remove();
    }
  });

  it.each(['enter', 'shift+enter'])(
    'ACC-TEXT-234-FINISH-ENTER ACC-KEYS-84-ENTER: stopping with Enter while the complete phrase is held sends one replayed key after the text with %s configured',
    async terminalFinishKey => {
      const { node, send, socket, commands } = await started({
        terminalFinishPhrase: PHRASE,
        terminalFinishKey
      });
      try {
        socket.receive({
          type: 'text',
          text: 'echo hi please execute command'
        });
        expect(sent(send)).toEqual(['echo hi']);

        const enter = new KeyboardEvent('keydown', {
          key: 'Enter',
          keyCode: 13,
          bubbles: true,
          cancelable: true
        });
        node.querySelector('textarea')!.dispatchEvent(enter);
        expect(enter.defaultPrevented).toBe(true);
        expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);

        socket.receive({ type: 'text', text: '.' });
        socket.receive({ type: 'draft', text: '' });
        socket.receive({ type: 'status', state: 'stopped' });
        expect(sent(send)).toEqual(['echo hi', '\r']);
      } finally {
        node.remove();
      }
    }
  );

  it('ACC-TEXT-240-FINISH-TOGGLE ACC-TEXT-243-FINISH-CONTINUE: stopping without Enter while the complete phrase is held sends the configured key once', async () => {
    const { node, send, socket, commands } = await started({
      terminalFinishPhrase: PHRASE,
      terminalFinishKey: 'shift+enter'
    });
    try {
      socket.receive({ type: 'text', text: 'echo hi please execute command' });
      expect(sent(send)).toEqual(['echo hi']);

      await commands.execute(TOGGLE_COMMAND);
      socket.receive({ type: 'text', text: '.' });
      socket.receive({ type: 'draft', text: '' });
      socket.receive({ type: 'status', state: 'stopped' });
      expect(sent(send)).toEqual(['echo hi', '\n']);
    } finally {
      node.remove();
    }
  });

  it('ACC-TEXT-235-FINISH-EMPTY: with the finishing phrase setting empty, the words of a phrase are written to the terminal without Enter or stop', async () => {
    const { node, send, socket, commands } = await started();
    try {
      socket.receive({ type: 'text', text: 'echo please execute command' });
      expect(sent(send)).toEqual(['echo please execute command']);
      socket.receive({ type: 'draft', text: '' });
      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
      expect(socket.sent).not.toContainEqual({ type: 'stop' });

      await commands.execute(TOGGLE_COMMAND);
      socket.receive({ type: 'status', state: 'stopped' });
      expect(sent(send)).toEqual(['echo please execute command']);
    } finally {
      node.remove();
    }
  });

  it('ACC-TEXT-236-FINISH-LAST: the phrase does not trigger when more text follows it in the same final frame', async () => {
    const { node, send, socket, commands } = await started({
      terminalFinishPhrase: PHRASE
    });
    try {
      socket.receive({ type: 'text', text: 'echo please execute command now' });
      expect(sent(send)).toEqual(['echo please execute command now']);
      socket.receive({ type: 'draft', text: '' });
      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
      expect(socket.sent).not.toContainEqual({ type: 'stop' });

      await commands.execute(TOGGLE_COMMAND);
      socket.receive({ type: 'status', state: 'stopped' });
      expect(sent(send)).toEqual(['echo please execute command now']);
    } finally {
      node.remove();
    }
  });

  it('ACC-TEXT-236-FINISH-LAST: the phrase does not trigger when more text follows it in a later final frame', async () => {
    const { node, send, socket, commands } = await started({
      terminalFinishPhrase: PHRASE
    });
    try {
      socket.receive({ type: 'text', text: 'echo please execute command' });
      expect(sent(send)).toEqual(['echo']);
      socket.receive({ type: 'text', text: ' now' });
      expect(sent(send).join('')).toBe('echo please execute command now');
      socket.receive({ type: 'draft', text: '' });
      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
      expect(socket.sent).not.toContainEqual({ type: 'stop' });

      await commands.execute(TOGGLE_COMMAND);
      socket.receive({ type: 'status', state: 'stopped' });
      expect(sent(send)).not.toContain('\r');
    } finally {
      node.remove();
    }
  });

  it('ACC-TEXT-236-FINISH-LAST: the phrase does not trigger when a non-empty draft follows it', async () => {
    const { node, send, socket, commands } = await started({
      terminalFinishPhrase: PHRASE
    });
    try {
      socket.receive({ type: 'text', text: 'echo please execute command' });
      expect(sent(send)).toEqual(['echo']);
      socket.receive({ type: 'draft', text: 'now' });
      expect(sent(send)).toEqual(['echo', ' please execute command']);
      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
      expect(socket.sent).not.toContainEqual({ type: 'stop' });

      socket.receive({ type: 'text', text: ' now' });
      socket.receive({ type: 'draft', text: '' });
      await commands.execute(TOGGLE_COMMAND);
      socket.receive({ type: 'status', state: 'stopped' });
      expect(sent(send).join('')).toBe('echo please execute command now');
      expect(sent(send)).not.toContain('\r');
    } finally {
      node.remove();
    }
  });

  it('ACC-TEXT-236-FINISH-LAST: a non-empty draft arriving while the phrase stops dictation cancels the Enter', async () => {
    const { node, send, socket } = await started({
      terminalFinishPhrase: PHRASE,
      terminalFinishContinue: false
    });
    try {
      socket.receive({ type: 'text', text: 'echo please execute command' });
      expect(sent(send)).toEqual(['echo']);
      socket.receive({ type: 'draft', text: '' });
      expect(socket.sent).toContainEqual({ type: 'stop' });

      socket.receive({ type: 'draft', text: 'now' });
      socket.receive({ type: 'status', state: 'stopped' });
      expect(sent(send).join('')).toBe('echo please execute command');
      expect(sent(send)).not.toContain('\r');
    } finally {
      node.remove();
    }
  });

  it('ACC-TEXT-236-FINISH-LAST: moving focus to another terminal flushes the held phrase to its origin terminal and presses no Enter in the new focus', async () => {
    const { a, b, socket, commands } = await startedPair({
      terminalFinishPhrase: PHRASE
    });
    try {
      socket.receive({ type: 'text', text: 'echo please' });
      expect(sent(a.send)).toEqual(['echo']);
      b.node.querySelector('textarea')!.focus();
      socket.receive({ type: 'text', text: ' execute command' });
      expect(sent(a.send)).toEqual(['echo', ' please']);
      expect(sent(b.send)).toEqual([' execute command']);

      await commands.execute(TOGGLE_COMMAND);
      socket.receive({ type: 'status', state: 'stopped' });
      expect(sent(a.send)).toEqual(['echo', ' please']);
      expect(sent(b.send)).not.toContain('\r');
    } finally {
      a.node.remove();
      b.node.remove();
    }
  });

  it('ACC-TEXT-236-FINISH-LAST: an empty draft after focus moves to another terminal flushes the held phrase to its origin terminal without stopping or pressing Enter', async () => {
    const { a, b, socket, commands } = await startedPair({
      terminalFinishPhrase: PHRASE
    });
    try {
      socket.receive({ type: 'text', text: 'echo please execute command' });
      expect(sent(a.send)).toEqual(['echo']);
      b.node.querySelector('textarea')!.focus();
      socket.receive({ type: 'draft', text: '' });
      expect(sent(a.send)).toEqual(['echo', ' please execute command']);
      expect(sent(b.send)).toEqual([]);
      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
      expect(socket.sent).not.toContainEqual({ type: 'stop' });

      await commands.execute(TOGGLE_COMMAND);
      socket.receive({ type: 'status', state: 'stopped' });
      expect(sent(a.send)).toEqual(['echo', ' please execute command']);
      expect(sent(b.send)).toEqual([]);
    } finally {
      a.node.remove();
      b.node.remove();
    }
  });

  it('ACC-TEXT-236-FINISH-LAST: stopping after focus moves to another terminal flushes the incomplete held phrase to its origin terminal and nothing to the new focus', async () => {
    const { a, b, socket, commands } = await startedPair({
      terminalFinishPhrase: PHRASE
    });
    try {
      socket.receive({ type: 'text', text: 'echo please' });
      expect(sent(a.send)).toEqual(['echo']);
      b.node.querySelector('textarea')!.focus();
      await commands.execute(TOGGLE_COMMAND);
      socket.receive({ type: 'status', state: 'stopped' });
      expect(sent(a.send)).toEqual(['echo', ' please']);
      expect(sent(b.send)).toEqual([]);
    } finally {
      a.node.remove();
      b.node.remove();
    }
  });

  it('ACC-TEXT-248-FINISH-MULTI: a change of terminalFinishPhrases through loaded.changed that drops the held phrase flushes it as ordinary text with no stop and no key', async () => {
    const NEXT = 'submit now';
    const { node, send, socket, commands, settings } = await started({
      terminalFinishPhrases: [PHRASE]
    });
    try {
      socket.receive({ type: 'text', text: 'echo please execute command' });
      expect(sent(send)).toEqual(['echo']);

      await settings.set('terminalFinishPhrases', [NEXT]);
      socket.receive({ type: 'draft', text: '' });
      expect(sent(send)).toEqual(['echo', ' please execute command']);
      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
      expect(socket.sent).not.toContainEqual({ type: 'stop' });

      await commands.execute(TOGGLE_COMMAND);
      socket.receive({ type: 'status', state: 'stopped' });
      expect(sent(send)).toEqual(['echo', ' please execute command']);
      expect(settings.composite.terminalFinishPhrases).toEqual([NEXT]);
    } finally {
      node.remove();
    }
  });

  it('ACC-TEXT-248-FINISH-MULTI: with two phrases, a dictation ending in the second writes the text before it, never writes the phrase and sends the key', async () => {
    const { node, send, socket, commands } = await started({
      terminalFinishPhrases: [PHRASE, 'run it'],
      terminalFinishContinue: false
    });
    try {
      socket.receive({ type: 'text', text: 'make test' });
      socket.receive({ type: 'text', text: ' Run, it.' });
      expect(sent(send)).toEqual(['make test']);

      socket.receive({ type: 'draft', text: '' });
      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
      socket.receive({ type: 'status', state: 'stopped' });
      expect(sent(send)).toEqual(['make test', '\r']);
    } finally {
      node.remove();
    }
  });

  it('ACC-TEXT-248-FINISH-MULTI: with the continue switch on, each listed phrase sends the key in one dictation; a blank entry matches nothing', async () => {
    const { node, send, socket, commands } = await started({
      terminalFinishPhrases: ['', PHRASE, '  ', 'run it']
    });
    try {
      socket.receive({ type: 'text', text: 'echo a please execute command' });
      socket.receive({ type: 'draft', text: '' });
      expect(sent(send)).toEqual(['echo a', '\r']);

      socket.receive({ type: 'text', text: 'echo b. Run it.' });
      socket.receive({ type: 'draft', text: '' });
      expect(sent(send)).toEqual(['echo a', '\r', 'echo b.', '\r']);
      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
      expect(socket.sent).not.toContainEqual({ type: 'stop' });
    } finally {
      node.remove();
    }
  });

  it('ACC-TEXT-248-FINISH-MULTI: with run and run it, an empty draft after ls run then the draft it within 1 s sends only the key of run it; after pwd run, 1 s with no new word sends the key of run', async () => {
    const { node, send, socket } = await started({
      terminalFinishPhrases: ['run', 'run it']
    });
    jest.useFakeTimers();
    try {
      socket.receive({ type: 'text', text: 'ls run' });
      socket.receive({ type: 'draft', text: '' });
      jest.advanceTimersByTime(900);
      socket.receive({ type: 'draft', text: 'it' });
      jest.advanceTimersByTime(1000);
      expect(sent(send)).toEqual(['ls']);
      socket.receive({ type: 'text', text: ' it' });
      // No listed phrase is longer than run it, so its key is sent at once.
      socket.receive({ type: 'draft', text: '' });
      expect(sent(send)).toEqual(['ls', '\r']);

      socket.receive({ type: 'text', text: 'pwd run' });
      socket.receive({ type: 'draft', text: '' });
      jest.advanceTimersByTime(999);
      // Each decode sends an empty draft; a repeated one does not restart the 1 s.
      socket.receive({ type: 'draft', text: '' });
      expect(sent(send)).toEqual(['ls', '\r', 'pwd']);
      jest.advanceTimersByTime(1);
      expect(sent(send)).toEqual(['ls', '\r', 'pwd', '\r']);
    } finally {
      jest.useRealTimers();
      node.remove();
    }
  });

  it('ACC-TEXT-248-FINISH-MULTI: the single phrase, which no longer listed phrase begins, sends the key on the empty draft at once, with no wait', async () => {
    const { node, send, socket } = await started({
      terminalFinishPhrase: PHRASE
    });
    jest.useFakeTimers();
    try {
      socket.receive({ type: 'text', text: 'echo hi please execute command' });
      socket.receive({ type: 'draft', text: '' });
      expect(sent(send)).toEqual(['echo hi', '\r']);
    } finally {
      jest.useRealTimers();
      node.remove();
    }
  });

  it('ACC-TEXT-248-FINISH-MULTI: with execute and please execute command and the continue switch on, 1 s with no new word after make test please execute writes make test please, sends the key and dictation continues; a stop after please execute does the same at once', async () => {
    const { node, send, socket, commands } = await started({
      terminalFinishPhrases: ['execute', PHRASE]
    });
    jest.useFakeTimers();
    try {
      socket.receive({ type: 'text', text: 'make test please execute' });
      expect(sent(send)).toEqual(['make test']);
      socket.receive({ type: 'draft', text: '' });
      expect(sent(send)).toEqual(['make test']);
      jest.advanceTimersByTime(1000);
      expect(sent(send)).toEqual(['make test', ' please', '\r']);
      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
      expect(socket.sent).not.toContainEqual({ type: 'stop' });

      socket.receive({ type: 'text', text: 'ls please execute' });
      socket.receive({ type: 'draft', text: '' });
      await commands.execute(TOGGLE_COMMAND);
      socket.receive({ type: 'status', state: 'stopped' });
      // The 1 s started by the empty draft adds nothing after the stop.
      jest.advanceTimersByTime(1000);
      expect(sent(send)).toEqual([
        'make test',
        ' please',
        '\r',
        'ls',
        ' please',
        '\r'
      ]);
    } finally {
      jest.useRealTimers();
      node.remove();
    }
  });

  it('ACC-TEXT-248-FINISH-MULTI: with execute and please execute command and the continue switch off, 1 s with no new word after make test please execute writes make test please, stops dictation and sends the key at the stop', async () => {
    const { node, send, socket, commands } = await started({
      terminalFinishPhrases: ['execute', PHRASE],
      terminalFinishContinue: false
    });
    jest.useFakeTimers();
    try {
      socket.receive({ type: 'text', text: 'make test please execute' });
      socket.receive({ type: 'draft', text: '' });
      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
      jest.advanceTimersByTime(1000);
      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
      expect(socket.sent).toContainEqual({ type: 'stop' });
      expect(sent(send)).toEqual(['make test', ' please']);

      socket.receive({ type: 'status', state: 'stopped' });
      expect(sent(send)).toEqual(['make test', ' please', '\r']);
    } finally {
      jest.useRealTimers();
      node.remove();
    }
  });

  it('ACC-TEXT-248-FINISH-MULTI: with execute and please execute command, a new word within 1 s of the empty draft after please execute, in the draft or the final text, keeps the hold and please execute command sends only its key at once; 1 s with no new word after please execute sends its key', async () => {
    const { node, send, socket, commands } = await started({
      terminalFinishPhrases: ['execute', PHRASE]
    });
    jest.useFakeTimers();
    try {
      socket.receive({ type: 'text', text: 'make test please execute' });
      socket.receive({ type: 'draft', text: '' });
      jest.advanceTimersByTime(500);
      socket.receive({ type: 'draft', text: 'command' });
      jest.advanceTimersByTime(1000);
      expect(sent(send)).toEqual(['make test']);
      socket.receive({ type: 'text', text: ' command' });
      socket.receive({ type: 'draft', text: '' });
      expect(sent(send)).toEqual(['make test', '\r']);

      socket.receive({ type: 'text', text: 'ls please execute' });
      socket.receive({ type: 'draft', text: '' });
      jest.advanceTimersByTime(500);
      socket.receive({ type: 'text', text: ' command' });
      jest.advanceTimersByTime(1000);
      expect(sent(send)).toEqual(['make test', '\r', 'ls']);
      socket.receive({ type: 'draft', text: '' });
      expect(sent(send)).toEqual(['make test', '\r', 'ls', '\r']);

      socket.receive({ type: 'text', text: 'pwd please execute' });
      socket.receive({ type: 'draft', text: '' });
      jest.advanceTimersByTime(1000);
      expect(sent(send)).toEqual([
        'make test',
        '\r',
        'ls',
        '\r',
        'pwd',
        ' please',
        '\r'
      ]);
      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
    } finally {
      jest.useRealTimers();
      node.remove();
    }
  });

  it('ACC-TEXT-248-FINISH-MULTI: a single terminalFinishPhrase saved before the list still sends the key and is moved into the list once, the old field emptied', async () => {
    const { node, send, socket, settings } = await started({
      terminalFinishPhrases: ['run it'],
      terminalFinishPhrase: ` ${PHRASE} `,
      terminalFinishContinue: false
    });
    try {
      expect(settings.composite.terminalFinishPhrases).toEqual([
        'run it',
        PHRASE
      ]);
      expect(settings.composite.terminalFinishPhrase).toBe('');
      const set = jest.spyOn(settings, 'set');
      // Later changes move nothing again.
      await settings.set('terminalFinishKey', 'enter');
      expect(set.mock.calls.map(([key]) => key)).toEqual(['terminalFinishKey']);

      socket.receive({ type: 'text', text: 'echo hi Please execute command.' });
      socket.receive({ type: 'draft', text: '' });
      socket.receive({ type: 'status', state: 'stopped' });
      expect(sent(send)).toEqual(['echo hi', '\r']);
    } finally {
      node.remove();
    }
  });

  it('ACC-TEXT-248-FINISH-MULTI: a single phrase saved while the lab runs is not moved and sends the key; typing it in pieces leaves no fragment in the list', async () => {
    const { node, send, socket, settings } = await started({
      terminalFinishContinue: false
    });
    try {
      const set = jest.spyOn(settings, 'set');
      // The Settings Editor saves at each pause in the typing.
      for (const typed of ['please', 'please exec', PHRASE]) {
        await settings.set('terminalFinishPhrase', typed);
      }
      await flush();
      expect(set.mock.calls.map(([key]) => key)).toEqual([
        'terminalFinishPhrase',
        'terminalFinishPhrase',
        'terminalFinishPhrase'
      ]);
      expect(settings.composite.terminalFinishPhrases).toEqual([]);
      expect(settings.composite.terminalFinishPhrase).toBe(PHRASE);

      socket.receive({ type: 'text', text: 'echo hi please execute command' });
      socket.receive({ type: 'draft', text: '' });
      socket.receive({ type: 'status', state: 'stopped' });
      expect(sent(send)).toEqual(['echo hi', '\r']);
    } finally {
      node.remove();
    }
  });

  it('ACC-TEXT-248-FINISH-MULTI: a single phrase saved before the load that the list already holds is moved at activation with no duplicate, the old field emptied', async () => {
    const { settings } = await activate(undefined, undefined, {
      terminalFinishPhrases: [PHRASE],
      terminalFinishPhrase: PHRASE
    });
    expect(settings.composite.terminalFinishPhrases).toEqual([PHRASE]);
    expect(settings.composite.terminalFinishPhrase).toBe('');
  });

  it('ACC-TEXT-248-FINISH-MULTI: a failed move at activation leaves the single phrase saved and sending the key', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const target = terminalTarget();
    const { commands, settings } = await activate(
      undefined,
      { terminals: target.terminals },
      { terminalFinishPhrase: PHRASE, terminalFinishContinue: false },
      'terminalFinishPhrases'
    );
    try {
      expect(settings.composite.terminalFinishPhrase).toBe(PHRASE);
      expect(settings.composite.terminalFinishPhrases).toEqual([]);
      expect(error).toHaveBeenCalled();

      await commands.execute(TOGGLE_COMMAND);
      await flush();
      const socket = FakeSocket.last!;
      socket.open();
      socket.receive({ type: 'status', state: 'listening' });
      socket.receive({ type: 'text', text: 'echo hi please execute command' });
      socket.receive({ type: 'draft', text: '' });
      socket.receive({ type: 'status', state: 'stopped' });
      expect(sent(target.send)).toEqual(['echo hi', '\r']);
    } finally {
      target.node.remove();
      error.mockRestore();
    }
  });

  it('a punctuation-only draft leaves a complete finishing phrase held until an empty draft stops and sends the key', async () => {
    const { node, send, socket, commands } = await started({
      terminalFinishPhrase: PHRASE,
      terminalFinishContinue: false
    });
    try {
      socket.receive({ type: 'text', text: 'echo please execute command' });
      expect(sent(send)).toEqual(['echo']);

      socket.receive({ type: 'draft', text: '.' });
      expect(sent(send)).toEqual(['echo']);
      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
      expect(socket.sent).not.toContainEqual({ type: 'stop' });

      socket.receive({ type: 'draft', text: '' });
      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
      expect(socket.sent).toContainEqual({ type: 'stop' });

      socket.receive({ type: 'status', state: 'stopped' });
      expect(sent(send)).toEqual(['echo', '\r']);
    } finally {
      node.remove();
    }
  });
});

describe('ACC-PAUSE-245-PAUSE-TTS ACC-PAUSE-246-RESUME-TTS ACC-PAUSE-247-PAUSE-CUE: dictation pauses while audio plays through the player', () => {
  const ACTIVE = {
    paused: false,
    stopped: false,
    playing: ['reply.wav'],
    queue: []
  };
  const IDLE = { paused: false, stopped: false, playing: [], queue: [] };
  const POLL = 200;

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['setTimeout'] });
    document.body.innerHTML = '';
  });

  afterEach(() => {
    jest.useRealTimers();
    document.body.innerHTML = '';
  });

  const advance = async () => {
    jest.advanceTimersByTime(POLL);
    await flush();
    await flush();
  };

  async function listening(
    saved: Record<string, unknown> = {},
    terminals?: object
  ) {
    const input = document.createElement('input');
    input.type = 'text';
    document.body.appendChild(input);
    input.focus();
    const app = await activate(
      undefined,
      terminals ? { terminals } : {},
      saved
    );
    await app.commands.execute(TOGGLE_COMMAND);
    await flush();
    const socket = FakeSocket.last!;
    socket.open();
    socket.receive({ type: 'status', state: 'listening' });
    return { ...app, input, socket };
  }

  it('ACC-PAUSE-245-PAUSE-TTS ACC-PAUSE-247-PAUSE-CUE: active playback pauses dictation without stopping, stops capture, clears the draft and shows the paused panel; final text before the pause is written', async () => {
    const { commands, audio, input, socket } = await listening();
    socket.receive({ type: 'text', text: 'before' });
    expect(input.value).toBe('before');
    socket.receive({ type: 'draft', text: 'draft' });
    expect(
      document.querySelector('.jp-Dictation-draftLabel')?.textContent
    ).toBe('draft');

    audio.playerState = ACTIVE;
    await advance();

    expect(socket.sent).toEqual([START, { type: 'stop' }]);
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
    expect(commands.caption(TOGGLE_COMMAND)).toBe('Stop dictation');
    expect(audio.calls).toEqual(['audio:enable', 'audio:disable']);
    expect(audio.on).toBe(false);
    const panel = document.querySelector('.jp-Dictation-panel')!;
    expect(panel.classList.contains('jp-mod-paused')).toBe(true);
    expect(panel.classList.contains('jp-mod-stopped')).toBe(false);
    expect(panel.textContent).toContain('Paused');
    expect(
      panel.querySelector('.jp-Dictation-panelPausedGlyph')
    ).not.toBeNull();
    expect(panel.querySelector('button')).not.toBeNull();
    expect(document.querySelector('.jp-Dictation-draftLabel')).toBeNull();

    // No draft shows while paused; final text already produced follows the normal path.
    socket.receive({ type: 'draft', text: 'tts' });
    expect(document.querySelector('.jp-Dictation-draftLabel')).toBeNull();
    socket.receive({ type: 'text', text: 'after' });
    expect(input.value).toBe('before after');
    socket.receive({ type: 'status', state: 'stopped' });
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
    expect(panel.classList.contains('jp-mod-paused')).toBe(true);
  });

  it('ACC-PAUSE-246-RESUME-TTS ACC-PAUSE-247-PAUSE-CUE: playback end resumes automatically with a fresh session, capture re-enabled, text written and the running cue back', async () => {
    const { commands, audio, input, socket } = await listening();
    audio.playerState = {
      paused: false,
      stopped: false,
      playing: [],
      queue: ['speech.wav']
    };
    await advance();
    expect(socket.sent).toEqual([START, { type: 'stop' }]);
    expect(audio.calls).toEqual(['audio:enable', 'audio:disable']);
    const panel = document.querySelector('.jp-Dictation-panel')!;
    expect(panel.classList.contains('jp-mod-paused')).toBe(true);

    audio.playerState = IDLE;
    await advance();

    const resumed = FakeSocket.last!;
    expect(resumed).not.toBe(socket);
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
    expect(commands.caption(TOGGLE_COMMAND)).toBe('Stop dictation');
    expect(audio.calls).toEqual([
      'audio:enable',
      'audio:disable',
      'audio:enable'
    ]);
    expect(audio.on).toBe(true);
    expect(panel.classList.contains('jp-mod-paused')).toBe(false);
    expect(panel.classList.contains('jp-mod-stopped')).toBe(false);

    // The paused session's late status stopped does not disturb the resumed session.
    socket.receive({ type: 'status', state: 'stopped' });
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
    expect(audio.on).toBe(true);

    resumed.open();
    expect(resumed.sent).toEqual([START]);
    resumed.receive({ type: 'status', state: 'listening' });
    resumed.receive({ type: 'text', text: 'after playback' });
    expect(input.value).toBe('after playback');
    expect(panel.classList.contains('jp-mod-paused')).toBe(false);
  });

  it.each(['toggle', 'panel', 'key'])(
    'ACC-PAUSE-245-PAUSE-TTS ACC-PAUSE-246-RESUME-TTS ACC-PAUSE-247-PAUSE-CUE: stopping dictation via %s while paused stops fully and playback end does not restart it',
    async how => {
      const { commands, audio, socket } = await listening();
      audio.playerState = ACTIVE;
      await advance();
      const panel = document.querySelector('.jp-Dictation-panel')!;
      expect(panel.classList.contains('jp-mod-paused')).toBe(true);

      if (how === 'toggle') {
        await commands.execute(TOGGLE_COMMAND);
      } else if (how === 'panel') {
        (panel.querySelector('button') as HTMLButtonElement).click();
      } else {
        press({ key: 'a', keyCode: 65 });
      }

      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
      expect(commands.caption(TOGGLE_COMMAND)).toBe('Start dictation');
      expect(audio.calls).toEqual(['audio:enable', 'audio:disable']);
      expect(audio.on).toBe(false);
      expect(panel.classList.contains('jp-mod-paused')).toBe(false);
      expect(panel.classList.contains('jp-mod-stopped')).toBe(true);

      // The paused session's stopped reply, then the end of playback, start nothing.
      socket.receive({ type: 'status', state: 'stopped' });
      audio.playerState = IDLE;
      await advance();
      await advance();
      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
      expect(FakeSocket.last).toBe(socket);
      expect(socket.sent).toEqual([START, { type: 'stop' }]);
      expect(panel.classList.contains('jp-mod-stopped')).toBe(true);
    }
  );

  it('ACC-KEYS-84-ENTER ACC-PAUSE-245-PAUSE-TTS: Enter while paused stops dictation fully and replays at the focused input after the paused session final text', async () => {
    const { commands, audio, input, socket } = await listening();
    const reached: string[] = [];
    const listener = (event: Event) => {
      if ((event as KeyboardEvent).key === 'Enter') {
        reached.push(input.value);
      }
    };
    document.addEventListener('keydown', listener);
    audio.playerState = ACTIVE;
    await advance();
    const panel = document.querySelector('.jp-Dictation-panel')!;
    expect(panel.classList.contains('jp-mod-paused')).toBe(true);

    const enter = new KeyboardEvent('keydown', {
      key: 'Enter',
      keyCode: 13,
      bubbles: true,
      cancelable: true
    });
    input.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
    expect(panel.classList.contains('jp-mod-stopped')).toBe(true);
    expect(reached).toEqual([]);

    // The paused session's final text is written first; the replay follows its status stopped.
    socket.receive({ type: 'text', text: 'last words' });
    expect(input.value).toBe('last words');
    expect(reached).toEqual([]);
    socket.receive({ type: 'status', state: 'stopped' });
    expect(reached).toEqual(['last words']);
    expect(input.value).toBe('last words');
    document.removeEventListener('keydown', listener);
  });

  it('ACC-KEYS-84-ENTER ACC-PAUSE-245-PAUSE-TTS: Enter after the paused session already stopped stops dictation and replays immediately', async () => {
    const { commands, audio, input, socket } = await listening();
    const reached: string[] = [];
    const listener = (event: Event) => {
      if ((event as KeyboardEvent).key === 'Enter') {
        reached.push(input.value);
      }
    };
    document.addEventListener('keydown', listener);
    audio.playerState = ACTIVE;
    await advance();
    socket.receive({ type: 'status', state: 'stopped' });
    const panel = document.querySelector('.jp-Dictation-panel')!;
    expect(panel.classList.contains('jp-mod-paused')).toBe(true);
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);

    const enter = new KeyboardEvent('keydown', {
      key: 'Enter',
      keyCode: 13,
      bubbles: true,
      cancelable: true
    });
    input.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(false);
    expect(panel.classList.contains('jp-mod-stopped')).toBe(true);
    expect(reached).toEqual(['']);
    document.removeEventListener('keydown', listener);
  });

  it('ACC-PAUSE-245-PAUSE-TTS ACC-PAUSE-246-RESUME-TTS: playback already active when dictation starts with Stop playback off pauses it safely and resumes when playback ends', async () => {
    const input = document.createElement('input');
    input.type = 'text';
    document.body.appendChild(input);
    input.focus();
    const { commands, audio, settings } = await activate();
    await settings.set('stopPlayback', false);
    audio.playerState = ACTIVE;
    await commands.execute(TOGGLE_COMMAND);
    await flush();

    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
    const panel = document.querySelector('.jp-Dictation-panel')!;
    expect(panel.classList.contains('jp-mod-paused')).toBe(true);
    expect(input.value).toBe('');

    audio.playerState = IDLE;
    await advance();
    const resumed = FakeSocket.last!;
    expect(resumed).not.toBeNull();
    resumed.open();
    expect(resumed.sent).toEqual([START]);
    expect(audio.on).toBe(true);
    expect(audio.calls[audio.calls.length - 1]).toBe('audio:enable');
    resumed.receive({ type: 'status', state: 'listening' });
    resumed.receive({ type: 'text', text: 'after' });
    expect(input.value).toBe('after');
  });

  it('ACC-PAUSE-245-PAUSE-TTS ACC-AUDIO-144-STOP-PLAYBACK: playback already active when dictation starts with Stop playback on is stopped and dictation listens instead of pausing', async () => {
    const input = document.createElement('input');
    input.type = 'text';
    document.body.appendChild(input);
    input.focus();
    const { commands, audio } = await activate();
    audio.playerState = ACTIVE;
    await commands.execute(TOGGLE_COMMAND);
    await flush();

    expect(audio.player).toEqual([{ action: 'stop' }]);
    expect(audio.playerState).toEqual({
      paused: false,
      stopped: true,
      playing: [],
      queue: []
    });
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
    const socket = FakeSocket.last!;
    expect(socket).not.toBeNull();
    socket.open();
    expect(socket.sent).toEqual([START]);
    socket.receive({ type: 'status', state: 'listening' });
    const panel = document.querySelector('.jp-Dictation-panel')!;
    expect(panel.classList.contains('jp-mod-paused')).toBe(false);
    socket.receive({ type: 'text', text: 'after' });
    expect(input.value).toBe('after');
  });

  it('ACC-PAUSE-245-PAUSE-TTS ACC-AUDIO-144-STOP-PLAYBACK: playback with a queued track when dictation starts with Stop playback on is stopped and the kept queue does not pause dictation', async () => {
    const input = document.createElement('input');
    input.type = 'text';
    document.body.appendChild(input);
    input.focus();
    const { commands, audio } = await activate();
    audio.playerState = {
      paused: false,
      stopped: false,
      playing: ['reply.wav'],
      queue: ['queued.wav']
    };
    await commands.execute(TOGGLE_COMMAND);
    await flush();

    expect(audio.player).toEqual([{ action: 'stop' }]);
    expect(audio.playerState).toEqual({
      paused: false,
      stopped: true,
      playing: [],
      queue: ['queued.wav']
    });
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
    const socket = FakeSocket.last!;
    expect(socket).not.toBeNull();
    socket.open();
    expect(socket.sent).toEqual([START]);
    socket.receive({ type: 'status', state: 'listening' });
    await advance();
    const panel = document.querySelector('.jp-Dictation-panel')!;
    expect(panel.classList.contains('jp-mod-paused')).toBe(false);
    socket.receive({ type: 'text', text: 'after' });
    expect(input.value).toBe('after');
  });

  it('ACC-PAUSE-245-PAUSE-TTS ACC-PAUSE-246-RESUME-TTS: playback that starts while the session is still starting pauses safely and resumes later', async () => {
    const input = document.createElement('input');
    input.type = 'text';
    document.body.appendChild(input);
    input.focus();
    const { commands, audio } = await activate();
    const answers: Array<(response: unknown) => void> = [];
    (ServerConnection.makeRequest as jest.Mock).mockImplementation(
      () => new Promise(resolve => answers.push(resolve))
    );

    await commands.execute(TOGGLE_COMMAND);
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
    audio.playerState = ACTIVE;
    await flush();
    await advance();

    const panel = document.querySelector('.jp-Dictation-panel')!;
    expect(panel.classList.contains('jp-mod-paused')).toBe(true);
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
    expect(input.value).toBe('');

    // The first start answers its model list after the pause; it creates no socket.
    answers[0]({ ok: true, status: 200, json: async () => models });
    await flush();
    expect(FakeSocket.last).toBeNull();

    audio.playerState = IDLE;
    await advance();
    expect(answers).toHaveLength(2);
    answers[1]({ ok: true, status: 200, json: async () => models });
    await flush();
    const resumed = FakeSocket.last!;
    expect(resumed).not.toBeNull();
    resumed.open();
    expect(resumed.sent).toEqual([START]);
    expect(audio.on).toBe(true);
  });

  it('ACC-PAUSE-245-PAUSE-TTS ACC-PAUSE-246-RESUME-TTS: player status errors are ignored while polling continues, and repeated active polls pause once', async () => {
    const { commands, audio, input, socket } = await listening();
    audio.playerError = 'HTTP 500';
    await advance();
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
    expect(socket.sent).toEqual([START]);
    expect(
      document
        .querySelector('.jp-Dictation-panel')!
        .classList.contains('jp-mod-paused')
    ).toBe(false);

    audio.playerError = '';
    audio.playerState = ACTIVE;
    await advance();
    expect(socket.sent).toEqual([START, { type: 'stop' }]);
    expect(audio.calls).toEqual(['audio:enable', 'audio:disable']);

    await advance();
    await advance();
    expect(socket.sent).toEqual([START, { type: 'stop' }]);
    expect(audio.calls).toEqual(['audio:enable', 'audio:disable']);
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
    expect(
      document
        .querySelector('.jp-Dictation-panel')!
        .classList.contains('jp-mod-paused')
    ).toBe(true);
    expect(input.value).toBe('');
  });

  it.each([true, false])(
    'ACC-PAUSE-245-PAUSE-TTS ACC-PAUSE-247-PAUSE-CUE ACC-TEXT-236-FINISH-LAST: a paused session holding a complete terminal finishing phrase flushes it as spaced text with no key and resumes on playback end (continue %s)',
    async terminalFinishContinue => {
      document.body.insertAdjacentHTML(
        'beforeend',
        '<div class="jp-Terminal"><textarea></textarea></div>'
      );
      const node = document.body.lastElementChild as HTMLElement;
      const send = jest.fn();
      const terminal = { node, content: { node, session: { send } } };
      const terminals = {
        find: (test: (widget: object) => boolean) => [terminal].find(test)
      };
      const { commands, audio, socket } = await listening(
        {
          terminalFinishPhrase: 'please execute command',
          terminalFinishContinue
        },
        terminals
      );
      node.querySelector('textarea')!.focus();
      socket.receive({ type: 'text', text: 'echo hi' });
      socket.receive({ type: 'text', text: ' please execute command' });
      const written = () =>
        send.mock.calls.map(([message]) => message.content[0]);
      expect(written()).toEqual(['echo hi']);

      audio.playerState = ACTIVE;
      await advance();
      const panel = document.querySelector('.jp-Dictation-panel')!;
      expect(socket.sent).toEqual([START, { type: 'stop' }]);
      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
      expect(panel.classList.contains('jp-mod-paused')).toBe(true);

      // The stop-flush draft of the paused session does not settle the held phrase.
      socket.receive({ type: 'draft', text: '' });
      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
      expect(panel.classList.contains('jp-mod-paused')).toBe(true);
      expect(socket.sent).toEqual([START, { type: 'stop' }]);
      expect(written()).toEqual(['echo hi']);

      socket.receive({ type: 'status', state: 'stopped' });
      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
      expect(panel.classList.contains('jp-mod-paused')).toBe(true);
      expect(written()).toEqual(['echo hi', ' please execute command']);

      audio.playerState = IDLE;
      await advance();
      expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
      const resumed = FakeSocket.last!;
      expect(resumed).not.toBe(socket);
      resumed.open();
      expect(resumed.sent).toEqual([START]);
      expect(written()).toEqual(['echo hi', ' please execute command']);
    }
  );

  it('ACC-AUDIO-25-RESTORE ACC-PAUSE-245-PAUSE-TTS ACC-PAUSE-246-RESUME-TTS: capture already on before a listening start stays untouched through pause and resume', async () => {
    const input = document.createElement('input');
    input.type = 'text';
    document.body.appendChild(input);
    input.focus();
    const { commands, audio } = await activate();
    audio.on = true;
    await commands.execute(TOGGLE_COMMAND);
    await flush();
    const socket = FakeSocket.last!;
    socket.open();
    socket.receive({ type: 'status', state: 'listening' });
    expect(audio.calls).toEqual([]);

    audio.playerState = ACTIVE;
    await advance();
    expect(socket.sent).toEqual([START, { type: 'stop' }]);
    expect(audio.calls).toEqual([]);
    expect(audio.on).toBe(true);
    const panel = document.querySelector('.jp-Dictation-panel')!;
    expect(panel.classList.contains('jp-mod-paused')).toBe(true);

    audio.playerState = IDLE;
    await advance();
    expect(audio.calls).toEqual([]);
    expect(audio.on).toBe(true);
    const resumed = FakeSocket.last!;
    expect(resumed).not.toBe(socket);
    resumed.open();
    expect(resumed.sent).toEqual([START]);
    resumed.receive({ type: 'status', state: 'listening' });
    expect(commands.isToggled(TOGGLE_COMMAND)).toBe(true);
    expect(panel.classList.contains('jp-mod-paused')).toBe(false);
  });
});
