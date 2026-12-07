/**
 * The initialisation dialog: the licence the user accepts, then the download, load and
 * self-test the server reports over the socket, and the status bar item it hides to.
 */

import { Dialog, showDialog } from '@jupyterlab/apputils';
import { nullTranslator } from '@jupyterlab/translation';
import { Widget } from '@lumino/widgets';

import { IModel, initialise } from '../init';

// A dialog stand-in: the body widget and a footer with one button per option, as the real
// Dialog renders them; launch() resolves when the test answers.
jest.mock('@jupyterlab/apputils', () => {
  class FakeDialog {
    static last: FakeDialog;
    node = document.createElement('div');
    answer: (button: { accept: boolean }) => void = () => undefined;
    constructor(readonly options: any) {
      FakeDialog.last = this;
      this.node.appendChild(options.body.node);
      for (const button of options.buttons) {
        const node = document.createElement('button');
        node.className = button.accept ? 'jp-mod-accept' : 'jp-mod-reject';
        node.textContent = button.label;
        this.node.appendChild(node);
      }
    }
    launch() {
      return new Promise(resolve => {
        this.answer = button => resolve({ button });
      });
    }
    static okButton = (options: object) => ({ ...options, accept: true });
    static cancelButton = (options: object) => ({ ...options, accept: false });
  }
  return { Dialog: FakeDialog, showDialog: jest.fn() };
});

const MODEL: IModel = {
  id: 'bark-3.0-clean',
  name: 'Underdog Bark 3.0 Clean (ONNX)',
  author: 'Conway Research',
  licence: 'CC BY 4.0',
  licence_url: 'https://example.org/LICENSE-NOTICE.txt',
  size: 200000000,
  initialised: false,
  downloaded: false,
  languages: ['en']
};

// The model list the server reads (models.py), run as Python from the project root, where jest runs.
const MODELS: IModel[] = JSON.parse(
  jest
    .requireActual('child_process')
    .execFileSync(
      'python3',
      [
        '-c',
        'import json, runpy, sys; print(json.dumps(runpy.run_path(sys.argv[1])["MODELS"]))',
        'jupyterlab_dictation_extension/models.py'
      ],
      { encoding: 'utf8' }
    )
);

const trans = nullTranslator.load('jupyterlab_dictation_extension');

class FakeSocket {
  readyState = 0;
  sent: unknown[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closed = true;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(frame: object) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

/** The status bar: holds the item registered while the dialog hides, until it is disposed. */
const statusBar = {
  item: null as Widget | null,
  registerStatusItem: jest.fn((id: string, options: { item: Widget }) => {
    statusBar.item = options.item;
    return { dispose: () => (statusBar.item = null) };
  })
};

/** The labels of the buttons the dialog shown last offers. */
function visible(): string[] {
  const node: HTMLElement = (Dialog as any).last.node;
  return Array.from(node.querySelectorAll('button'))
    .filter(button => !button.hidden)
    .map(button => button.textContent!);
}

/** Answers the dialog shown last with its button `label`. */
function choose(label: string): void {
  const dialog = (Dialog as any).last;
  dialog.answer(dialog.options.buttons.find((b: any) => b.label === label));
}

/**
 * Answers the licence dialog; returns the result promise, the socket and the progress dialog.
 * `begin` false opens the dialog as the Transcription card's Download does.
 */
async function open(accept: boolean, begin?: boolean) {
  (showDialog as jest.Mock).mockResolvedValue({ button: { accept } });
  const sockets: FakeSocket[] = [];
  const connect = jest.fn(() => {
    sockets.push(new FakeSocket());
    return sockets[0] as unknown as WebSocket;
  });
  const result = initialise(MODEL, connect, trans, statusBar as any, begin);
  await flush();
  const dialog = (Dialog as any).last;
  const node: HTMLElement = dialog?.node;
  const text = (selector: string) => node.querySelector(selector)?.textContent;
  const start = () => !visible().includes('Start dictation');
  return { result, connect, socket: sockets[0], dialog, node, text, start };
}

beforeEach(() => {
  jest.clearAllMocks();
  (Dialog as any).last = undefined;
  statusBar.item = null;
});

describe('initialisation dialog', () => {
  it('ACC-INIT-55-LICENCE: the licence dialog names the model, author, licence with its link and size; Close downloads nothing', async () => {
    const { result, connect, dialog } = await open(false);
    const options = (showDialog as jest.Mock).mock.calls[0][0];
    expect(options.title).toContain(MODEL.name);
    const body: Widget = options.body;
    expect(body.node.textContent).toContain(MODEL.name);
    expect(body.node.textContent).toContain(MODEL.author);
    expect(body.node.textContent).toContain('200.0 MB');
    const link = body.node.querySelector('a')!;
    expect(link.textContent).toBe('CC BY 4.0');
    expect(link.href).toBe(MODEL.licence_url);
    expect(options.buttons.map((button: any) => button.label)).toEqual([
      'Close',
      'Accept licence and download'
    ]);

    expect(await result).toBe(false);
    expect(connect).not.toHaveBeenCalled();
    expect(dialog).toBeUndefined();
  });

  it('ACC-MODEL-56-ATTRIBUTION: the licence dialog of every model in models.py shows its name, author, licence with its link and download size before Accept', async () => {
    (showDialog as jest.Mock).mockResolvedValue({ button: { accept: false } });
    expect(MODELS.length).toBeGreaterThan(0);
    for (const [index, model] of MODELS.entries()) {
      expect(await initialise(model, jest.fn(), trans)).toBe(false);
      const body: HTMLElement = (showDialog as jest.Mock).mock.calls[index][0]
        .body.node;
      const text = (tag: string) =>
        Array.from(body.querySelectorAll(tag)).map(node => node.textContent);
      expect(text('dt')).toEqual(['Model', 'Author', 'Licence', 'Download']);
      expect(text('dd')).toEqual([
        model.name,
        model.author,
        model.licence,
        `${(model.size / 1e6).toFixed(1)} MB`
      ]);
      expect(body.querySelector('a')!.href).toBe(model.licence_url);
    }
  });

  it('ACC-MODEL-69-NEMOTRON: the licence step shows the notice line of a model that carries one, before Accept', async () => {
    (showDialog as jest.Mock).mockResolvedValue({ button: { accept: false } });
    const connect = jest.fn();
    const notice =
      'Licensed by NVIDIA Corporation under the NVIDIA Open Model License';

    const result = await initialise(
      { ...MODEL, licence_notice: notice },
      connect,
      trans
    );

    const options = (showDialog as jest.Mock).mock.calls[0][0];
    expect(options.body.node.textContent).toContain(notice);
    expect(await result).toBe(false);
    expect(connect).not.toHaveBeenCalled();
  });

  it('ACC-INIT-40-DOWNLOADBAR ACC-INIT-41-STEPS ACC-INIT-42-SELFTEST ACC-INIT-46-READY: accepting sends the init; bar, steps and Ready follow the frames; Start dictation resolves true', async () => {
    const { result, socket, dialog, node, text, start } = await open(true);
    expect(dialog.options.title).toContain(MODEL.name);
    socket.open();
    expect(socket.sent).toEqual([{ type: 'init', model: MODEL.id }]);

    const bar = node.querySelector('progress')!;
    const steps = () =>
      Array.from(node.querySelectorAll('li')).map(li => li.dataset.state);
    expect(steps()).toEqual(['waiting', 'waiting', 'waiting']);
    expect(start()).toBe(true);

    socket.receive({ type: 'step', step: 'download', state: 'running' });
    expect(steps()).toEqual(['running', 'waiting', 'waiting']);
    for (const done of [0, 100000000, 200000000]) {
      socket.receive({ type: 'progress', done, total: 200000000 });
      expect(bar.value).toBe(done);
      expect(bar.max).toBe(200000000);
      expect(text('.jp-Dictation-init-bytes')).toBe(
        `${(done / 1e6).toFixed(1)} MB of 200.0 MB`
      );
    }
    socket.receive({ type: 'step', step: 'download', state: 'done' });
    socket.receive({ type: 'step', step: 'load', state: 'running' });
    expect(steps()).toEqual(['done', 'running', 'waiting']);
    socket.receive({ type: 'step', step: 'load', state: 'done' });
    socket.receive({ type: 'step', step: 'selftest', state: 'running' });
    expect(start()).toBe(true);
    socket.receive({
      type: 'step',
      step: 'selftest',
      state: 'done',
      text: 'Mister Quilter is the apostle of the middle classes'
    });
    expect(steps()).toEqual(['done', 'done', 'done']);
    expect(text('.jp-Dictation-init-result')).toBe('Ready');
    expect(text('.jp-Dictation-init-text')).toBe(
      'Mister Quilter is the apostle of the middle classes'
    );
    expect(start()).toBe(false);

    dialog.answer({ accept: true });
    expect(await result).toBe(true);
    expect(socket.closed).toBe(true);
  });

  it('ACC-INIT-42-SELFTEST ACC-INIT-43-UNTILPASS: a failed step shows its reason and resolves false', async () => {
    const { result, socket, dialog, node, text, start } = await open(true);
    socket.receive({
      type: 'step',
      step: 'selftest',
      state: 'failed',
      reason: 'the model heard "", not "Mister Quilter"'
    });
    expect(node.querySelectorAll('li')[2].dataset.state).toBe('failed');
    expect(text('.jp-Dictation-init-result')).toBe(
      'Failed: the model heard "", not "Mister Quilter"'
    );
    // The server's socket closing afterwards keeps the step's reason.
    socket.onclose!();
    expect(text('.jp-Dictation-init-result')).toBe(
      'Failed: the model heard "", not "Mister Quilter"'
    );
    expect(start()).toBe(true);

    dialog.answer({ accept: false });
    expect(await result).toBe(false);
  });

  it('ACC-INIT-43-UNTILPASS: an error frame or a closed socket before a result is a failure', async () => {
    const first = await open(true);
    first.socket.receive({
      type: 'error',
      message: "Unknown speech model 'x'"
    });
    expect(first.text('.jp-Dictation-init-result')).toBe(
      "Failed: Unknown speech model 'x'"
    );
    first.dialog.answer({ accept: false });
    await first.result;

    const second = await open(true);
    second.socket.onclose!();
    expect(second.text('.jp-Dictation-init-result')).toBe(
      'Failed: The dictation server closed the connection.'
    );
    second.dialog.answer({ accept: false });
    expect(await second.result).toBe(false);
  });

  it('ACC-INIT-57-HIDE: Cancel and Hide during the download, Close after it; Hide closes the dialog and the status bar item shows the bytes done of the total', async () => {
    const { socket, dialog } = await open(true);
    socket.open();
    socket.receive({ type: 'step', step: 'download', state: 'running' });
    expect(visible()).toEqual(['Cancel', 'Hide']);

    choose('Hide');
    await flush();
    expect(statusBar.registerStatusItem).toHaveBeenCalledTimes(1);
    const item = statusBar.item!.node;
    expect(item.textContent).toContain(MODEL.name);
    socket.receive({ type: 'progress', done: 50000000, total: 200000000 });
    expect(item.querySelector('.jp-Dictation-status-bytes')!.textContent).toBe(
      '50.0 MB of 200.0 MB'
    );
    expect(
      item.querySelector<HTMLElement>('.jp-Dictation-status-fill')!.style.width
    ).toBe('25%');
    // No dialog opened again, and the download goes on.
    expect((Dialog as any).last).toBe(dialog);
    expect(socket.closed).toBe(false);

    // Shown again, the dialog trades Cancel and Hide for Close once the download ends.
    item.click();
    await flush();
    socket.receive({ type: 'step', step: 'download', state: 'done' });
    expect(visible()).toEqual(['Close']);
  });

  it('ACC-INIT-58-RESHOW: the hidden dialog comes back at Ready and the status item goes; Start dictation still resolves true', async () => {
    const { result, socket, dialog } = await open(true);
    socket.open();
    socket.receive({ type: 'step', step: 'download', state: 'running' });
    choose('Hide');
    await flush();
    for (const frame of [
      { type: 'step', step: 'download', state: 'done' },
      { type: 'step', step: 'load', state: 'running' },
      { type: 'step', step: 'load', state: 'done' },
      { type: 'step', step: 'selftest', state: 'running' }
    ]) {
      socket.receive(frame);
    }
    await flush();
    expect((Dialog as any).last).toBe(dialog);
    socket.receive({
      type: 'step',
      step: 'selftest',
      state: 'done',
      text: 'x'
    });
    await flush();

    const again = (Dialog as any).last;
    expect(again).not.toBe(dialog);
    expect(statusBar.item).toBeNull();
    expect(
      again.node.querySelector('.jp-Dictation-init-result').textContent
    ).toBe('Ready');
    expect(visible()).toEqual(['Close', 'Start dictation']);
    // A key typed as the dialog opens must not start the microphone: Close is the default.
    expect(again.options.buttons[again.options.defaultButton].label).toBe(
      'Close'
    );
    choose('Start dictation');
    expect(await result).toBe(true);
  });

  it('ACC-INIT-58-RESHOW: a click on the status item, or Enter on it, opens the dialog again with the progress so far; a failure opens it too', async () => {
    const { result, socket } = await open(true);
    socket.open();
    socket.receive({ type: 'step', step: 'download', state: 'running' });
    choose('Hide');
    await flush();
    socket.receive({ type: 'progress', done: 100000000, total: 200000000 });

    statusBar.item!.node.click();
    await flush();
    expect(statusBar.item).toBeNull();
    const node: HTMLElement = (Dialog as any).last.node;
    expect(node.querySelector('.jp-Dictation-init-bytes')!.textContent).toBe(
      '100.0 MB of 200.0 MB'
    );
    expect(node.querySelector('progress')!.value).toBe(100000000);
    expect(visible()).toEqual(['Cancel', 'Hide']);

    choose('Hide');
    await flush();
    statusBar.item!.node.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', cancelable: true })
    );
    await flush();
    expect(statusBar.item).toBeNull();
    expect(statusBar.registerStatusItem).toHaveBeenCalledTimes(2);

    choose('Hide');
    await flush();
    socket.onclose!();
    await flush();
    expect(statusBar.item).toBeNull();
    expect(visible()).toEqual(['Close']);
    expect(
      (Dialog as any).last.node.querySelector('.jp-Dictation-init-result')
        .textContent
    ).toBe('Failed: The dictation server closed the connection.');
    choose('Close');
    expect(await result).toBe(false);
  });

  it('ACC-INIT-59-CANCEL: Cancel sends the cancel frame, closes the socket and resolves false; Escape during the download hides instead', async () => {
    const { result, socket } = await open(true);
    socket.open();
    socket.receive({ type: 'step', step: 'download', state: 'running' });

    // Escape or a click beside the dialog answers with a reject button of its own.
    (Dialog as any).last.answer({ label: 'Cancel', accept: false });
    await flush();
    expect(statusBar.item).not.toBeNull();
    statusBar.item!.node.click();
    await flush();

    choose('Cancel');
    expect(await result).toBe(false);
    expect(socket.sent).toEqual([
      { type: 'init', model: MODEL.id },
      { type: 'cancel' }
    ]);
    expect(socket.closed).toBe(true);
  });

  it('ACC-INIT-59-CANCEL: Cancel before the socket opens sends nothing and still closes it', async () => {
    const { result, socket } = await open(true);
    choose('Cancel');
    expect(await result).toBe(false);
    expect(socket.sent).toEqual([]);
    expect(socket.closed).toBe(true);
  });

  it('ACC-STATUS-71-DOWNLOAD: opened without Start dictation, the dialog runs the same steps and ends with Close alone', async () => {
    const { result, socket, text } = await open(true, false);
    socket.open();
    expect(socket.sent).toEqual([{ type: 'init', model: MODEL.id }]);
    expect(visible()).toEqual(['Cancel', 'Hide']);
    socket.receive({ type: 'step', step: 'download', state: 'done' });
    expect(visible()).toEqual(['Close']);
    socket.receive({ type: 'step', step: 'selftest', state: 'done', text: '' });
    expect(text('.jp-Dictation-init-result')).toBe('Ready');
    expect(visible()).toEqual(['Close']);

    choose('Close');
    expect(await result).toBe(false);
    expect(socket.closed).toBe(true);
  });
});
