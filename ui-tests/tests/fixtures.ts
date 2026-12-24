/**
 * Fixtures every dictation spec runs with: a stand-in for the dictation server on its
 * websocket and its model list, so no speech model runs in the test lab, and stubs of the
 * microphone commands of jupyterlab_audio_extension, whose own plugin the test server keeps
 * off (jupyter_server_test_config.py).
 */
import {
  IJupyterLabPageFixture,
  JupyterLabPage,
  test as base
} from '@jupyterlab/galata';
import type { FrameLocator, Route, WebSocketRoute } from '@playwright/test';

export { expect } from '@jupyterlab/galata';

// Galata waits 15 s for the lab to start, with no option for it; on a loaded machine the start
// took up to 26 s. Its page.goto passes both of its start waits through this method.
const { waitForCondition } = JupyterLabPage.prototype;
JupyterLabPage.prototype.waitForCondition = function (
  condition,
  timeout = 30000
) {
  return waitForCondition.call(this, condition, timeout);
};

export interface IFrame {
  type: string;
  [key: string]: unknown;
}

/**
 * The start frame for the default settings: the pinned Bark model, English, the punctuation
 * recognition on.
 */
export const START = {
  type: 'start',
  model: 'bark-3.0-clean',
  language: 'en',
  punctuation: true
};

/**
 * The dictation server on the page's websocket: records the frames the page sends, answers
 * a start with `startStates` and a stop with status stopped, as the real server does.
 */
export class DictationServer {
  /** Frames the page sent, over every socket. */
  readonly received: IFrame[] = [];
  /** Sockets the page opened, and closed. */
  sockets = 0;
  closed = 0;
  /** Status states sent on a start; the real server sends loading first when the model is not loaded. */
  startStates = ['listening'];
  /** Final text a stop answers with before status stopped, as the real server sends; none by default. */
  stopText = '';
  /**
   * Model ids the model list reports as not initialised and not on disk; every other model
   * has passed and is on disk.
   */
  uninitialised = new Set<string>();
  /** Model ids the page asked to reset (DELETE models/<id>), in order. */
  readonly resets: string[] = [];
  /** Entries added after the server's own model list, as a release listing more models would. */
  extraModels: Array<{ id: string; [key: string]: unknown }> = [];
  /** Languages the model list reports in place of the server's own, per model id. */
  languages: Record<string, string[]> = {};

  /**
   * Answers GET models with the server's list and the extra entries, each initialised and on
   * disk unless listed in uninitialised. A DELETE of one model never reaches the server, whose
   * cache may hold a real model: it is recorded, and the model is uninitialised from then.
   */
  async models(route: Route): Promise<void> {
    if (route.request().method() === 'DELETE') {
      const id = new URL(route.request().url()).pathname.split('/').pop()!;
      this.resets.push(id);
      this.uninitialised.add(id);
      await route.fulfill({ status: 204 });
      return;
    }
    const listed: typeof this.extraModels = await (await route.fetch()).json();
    await route.fulfill({
      json: [...listed, ...this.extraModels].map(entry => ({
        ...entry,
        languages: this.languages[entry.id] ?? entry.languages,
        initialised: !this.uninitialised.has(entry.id),
        downloaded: !this.uninitialised.has(entry.id)
      }))
    });
  }

  attach(socket: WebSocketRoute): void {
    this.sockets += 1;
    this._socket = socket;
    const reply = (frame: IFrame) => socket.send(JSON.stringify(frame));
    socket.onMessage(message => {
      const frame = JSON.parse(String(message)) as IFrame;
      this.received.push(frame);
      if (frame.type === 'start') {
        this.startStates.forEach(state => reply({ type: 'status', state }));
      } else if (frame.type === 'stop') {
        if (this.stopText) {
          reply({ type: 'text', text: this.stopText });
        }
        reply({ type: 'status', state: 'stopped' });
      }
    });
    socket.onClose(() => {
      this.closed += 1;
    });
  }

  /** Sends a frame to the page on the latest socket. */
  send(frame: IFrame): void {
    this._socket?.send(JSON.stringify(frame));
  }

  private _socket: WebSocketRoute | null = null;
}

/**
 * A second model in the server's list and in the oneOf of the settings schema, as a release
 * listing two would have; call it before the lab loads. The model counts as initialised.
 */
export async function listSecondModel(
  page: IJupyterLabPageFixture,
  dictation: DictationServer
): Promise<void> {
  await page.addInitScript(() => {
    const fetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await fetch(input, init);
      const url = input instanceof Request ? input.url : String(input);
      if (!url.includes('/api/settings') || response.status !== 200) {
        return response;
      }
      const body = await response.json();
      // The list response holds the plugins in settings; a single plugin's response is the
      // plugin itself (the reload after registry.set).
      const entries = Array.isArray(body.settings) ? body.settings : [body];
      for (const entry of entries) {
        if (
          entry.id === '@stellarshenson/jupyterlab-dictation-extension:plugin'
        ) {
          entry.schema.properties.model.oneOf.push({
            const: 'second-model',
            title: 'Second Test Model'
          });
        }
      }
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };
  });
  dictation.extraModels = [
    {
      id: 'second-model',
      name: 'Second Test Model',
      author: 'Test Author',
      licence: 'MIT',
      licence_url: 'https://example.org/licence',
      size: 1000000,
      languages: ['en']
    }
  ];
}

/**
 * The `added` models and languages in the oneOf of the settings schema, as a release listing
 * them would have; call it before the lab loads. Bark and English stay the defaults.
 */
async function extendSchema(
  page: IJupyterLabPageFixture,
  added: { models: string[]; languages: string[] }
): Promise<void> {
  await page.addInitScript(added => {
    const fetch = window.fetch.bind(window);
    const plugin = '@stellarshenson/jupyterlab-dictation-extension:plugin';
    // The test server validates a save against its own schema, which lists neither, so a
    // save of the dictation settings stays in the page and every later read returns it.
    let saved: string | undefined;
    window.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const method = input instanceof Request ? input.method : init?.method;
      if (url.includes(`/api/settings/${plugin}`) && method === 'PUT') {
        const body =
          input instanceof Request ? await input.clone().text() : init!.body;
        saved = JSON.parse(body as string).raw;
        return new Response(null, { status: 204 });
      }
      const response = await fetch(input, init);
      if (!url.includes('/api/settings') || response.status !== 200) {
        return response;
      }
      const body = await response.json();
      // The list response holds the plugins in settings; a single plugin's response is the
      // plugin itself (the reload after registry.set).
      const entries = Array.isArray(body.settings) ? body.settings : [body];
      for (const entry of entries) {
        if (entry.id === plugin) {
          entry.schema.properties.model.oneOf.push(
            ...added.models.map(id => ({ const: id }))
          );
          entry.schema.properties.language.oneOf.push(
            ...added.languages.map(id => ({ const: id }))
          );
          if (saved !== undefined) {
            entry.raw = saved;
          }
        }
      }
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };
  }, added);
}

/**
 * Polish as a second language of Bark, in the model list and in the oneOf of the settings
 * schema, as a release listing two would have; call it before the lab loads. English stays
 * the default.
 */
export async function listSecondLanguage(
  page: IJupyterLabPageFixture,
  dictation: DictationServer
): Promise<void> {
  await extendSchema(page, { models: [], languages: ['pl'] });
  dictation.languages['bark-3.0-clean'] = ['en', 'pl'];
}

/**
 * Two stand-ins beside Bark, which has English alone: hint has two languages and needs one of
 * them, detect has two and detects the one spoken; call it before the lab loads.
 */
export async function listStandIns(
  page: IJupyterLabPageFixture,
  dictation: DictationServer
): Promise<void> {
  await extendSchema(page, {
    models: ['hint', 'detect'],
    languages: ['pl', 'auto', 'de']
  });
  const standIn = {
    author: 'Test Author',
    licence: 'MIT',
    licence_url: 'https://example.org/licence',
    size: 1000000
  };
  dictation.extraModels = [
    { ...standIn, id: 'hint', name: 'Hint Model', languages: ['en', 'pl'] },
    {
      ...standIn,
      id: 'detect',
      name: 'Detect Model',
      languages: ['auto', 'de', 'pl']
    }
  ];
}

/**
 * audio:toggle, audio:enable, audio:disable and audio:player with the contract of
 * jupyterlab_audio_extension (its src/index.ts): the toggle is toggled while capture is on,
 * enable turns capture on or rejects with the error message, disable turns it off; the player
 * records the arguments of each call and answers {action: 'status'} with the player state.
 */
export class AudioStub {
  constructor(readonly page: IJupyterLabPageFixture) {}

  async install(): Promise<void> {
    await this.page.evaluate(() => {
      const stub = {
        on: false,
        error: '',
        calls: [] as string[],
        player: [] as unknown[],
        playerState: {
          paused: false,
          stopped: false,
          playing: [] as unknown[],
          queue: [] as unknown[]
        }
      };
      (window as any).audioStub = stub;
      const commands = (window as any).jupyterapp.commands;
      commands.addCommand('audio:toggle', {
        label: 'Toggle Audio Capture',
        isToggled: () => stub.on,
        execute: () => {
          stub.on = !stub.on;
        }
      });
      commands.addCommand('audio:enable', {
        label: 'Enable Audio Capture',
        execute: async () => {
          stub.calls.push('audio:enable');
          if (stub.error) {
            throw new Error(stub.error);
          }
          stub.on = true;
        }
      });
      commands.addCommand('audio:disable', {
        label: 'Disable Audio Capture',
        execute: () => {
          stub.calls.push('audio:disable');
          stub.on = false;
        }
      });
      commands.addCommand('audio:player', {
        label: 'Audio Player',
        execute: async (args: unknown) => {
          const action = (args as { action?: string } | null)?.action;
          if (action === 'status') {
            return stub.playerState;
          }
          stub.player.push(args);
          if (action === 'stop') {
            stub.playerState = {
              paused: false,
              stopped: true,
              playing: [],
              queue: stub.playerState.queue
            };
          }
        }
      });
    });
  }

  /** The audio commands run so far, in order; audio:player is not among them. */
  calls(): Promise<string[]> {
    return this.page.evaluate(() => [...(window as any).audioStub.calls]);
  }

  /** The arguments of each audio:player call so far, in order. */
  player(): Promise<unknown[]> {
    return this.page.evaluate(() => [...(window as any).audioStub.player]);
  }

  isOn(): Promise<boolean> {
    return this.page.evaluate(() => (window as any).audioStub.on);
  }

  /** Capture on or off before dictation starts, as the user left it. */
  async setOn(on: boolean): Promise<void> {
    await this.page.evaluate(value => {
      (window as any).audioStub.on = value;
    }, on);
  }

  /** Makes audio:enable reject with `message`. */
  async failWith(message: string): Promise<void> {
    await this.page.evaluate(value => {
      (window as any).audioStub.error = value;
    }, message);
  }

  /** Sets the state audio:player {action: 'status'} returns; unspecified fields are empty. */
  async setPlayer(state: {
    paused?: boolean;
    stopped?: boolean;
    playing?: unknown[];
    queue?: unknown[];
  }): Promise<void> {
    await this.page.evaluate(value => {
      (window as any).audioStub.playerState = {
        paused: false,
        stopped: false,
        playing: [],
        queue: [],
        ...value
      };
    }, state);
  }
}

/**
 * Opens a page with `body` in an iframe as the content of a main-area tab, as a page behind the
 * lab's proxy is shown, and returns its frame. The launcher of the start page gives the widget
 * classes.
 */
export async function openFrame(
  page: IJupyterLabPageFixture,
  body: string
): Promise<FrameLocator> {
  await page.evaluate(srcdoc => {
    const { shell } = (window as any).jupyterapp;
    const MainAreaWidget = shell.currentWidget.constructor;
    let Widget = shell.currentWidget.content.constructor;
    while (Object.getPrototypeOf(Widget).prototype) {
      Widget = Object.getPrototypeOf(Widget);
    }
    const node = document.createElement('iframe');
    node.className = 'dictation-test-frame';
    node.setAttribute('sandbox', 'allow-same-origin allow-scripts');
    node.srcdoc = srcdoc;
    const widget = new MainAreaWidget({ content: new Widget({ node }) });
    widget.id = 'dictation-test-page';
    widget.title.label = 'Page';
    shell.add(widget, 'main');
    shell.activateById(widget.id);
  }, body);
  return page.frameLocator('.dictation-test-frame');
}

export const test = base.extend<{
  audio: AudioStub;
  dictation: DictationServer;
}>({
  dictation: [
    async ({ page }, use) => {
      const server = new DictationServer();
      await page.routeWebSocket(
        /\/jupyterlab-dictation-extension\/stream/,
        socket => server.attach(socket)
      );
      await page.route(/\/jupyterlab-dictation-extension\/models/, route =>
        server.models(route)
      );
      await use(server);
    },
    { auto: true }
  ],
  // Without autoGoto the lab is not loaded yet: the spec calls install() after page.goto().
  audio: [
    async ({ page, autoGoto }, use) => {
      const stub = new AudioStub(page);
      if (autoGoto) {
        await stub.install();
      }
      await use(stub);
    },
    { auto: true }
  ]
});
