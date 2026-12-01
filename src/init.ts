/**
 * The initialisation dialog: the model's licence, then its download, load and self-test.
 */

import { Dialog, showDialog } from '@jupyterlab/apputils';

import type { IStatusBar } from '@jupyterlab/statusbar';

import type { TranslationBundle } from '@jupyterlab/translation';

import { Widget } from '@lumino/widgets';

/** An entry of the server's model list (GET models, from models.py). */
export interface IModel {
  id: string;
  name: string;
  author: string;
  licence: string;
  licence_url: string;
  /** The licence's required notice line, when the licence has one. */
  licence_notice?: string;
  size: number;
  initialised: boolean;
  /** Every file of the model is on the server's disk. */
  downloaded: boolean;
  /**
   * The values the language setting takes with the model. A switch to a model that does not
   * take the saved language takes the first one.
   */
  languages: string[];
}

/** A frame the server sends during an init. */
interface IInitFrame {
  type: 'step' | 'progress' | 'error';
  step?: string;
  state?: string;
  done?: number;
  total?: number;
  text?: string;
  reason?: string;
  message?: string;
}

const STEPS: Record<string, string> = {
  download: 'Download',
  load: 'Load',
  selftest: 'Self-test'
};

/** The id of the status bar item of a hidden download. */
const STATUS_ITEM = '@stellarshenson/jupyterlab-dictation-extension:download';

export const megabytes = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;

export function add<K extends keyof HTMLElementTagNameMap>(
  parent: HTMLElement,
  tag: K,
  className: string,
  text = ''
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  parent.appendChild(element);
  return element;
}

/** Model name, author, licence with its link and download size, for the user to accept. */
function licenceBody(model: IModel): Widget {
  const body = new Widget();
  body.addClass('jp-Dictation-init');
  add(
    body.node,
    'p',
    '',
    'Dictation needs this speech model on the server. It downloads once, after you accept its licence, and runs on the CPU.'
  );
  const list = add(body.node, 'dl', 'jp-Dictation-init-model');
  const row = (term: string, value: string) => {
    add(list, 'dt', '', term);
    return add(list, 'dd', '', value);
  };
  row('Model', model.name);
  row('Author', model.author);
  const link = add(row('Licence', ''), 'a', 'jp-Dictation-init-licence');
  link.textContent = model.licence;
  link.href = model.licence_url;
  link.target = '_blank';
  link.rel = 'noopener';
  row('Download', megabytes(model.size));
  if (model.licence_notice) {
    add(body.node, 'p', 'jp-Dictation-init-notice', model.licence_notice);
  }
  return body;
}

/**
 * Opens the initialisation dialog for `model`: the licence first, and only after the user
 * accepts it an init over a socket from `connect`. During the download Hide moves the
 * progress to an item on `statusBar` until the init ends or the item is clicked, and Cancel
 * stops the download. Resolves true when the self-test passed and the user chose Start
 * dictation, which the dialog offers unless `start` is false.
 */
export async function initialise(
  model: IModel,
  connect: () => WebSocket,
  trans: TranslationBundle,
  statusBar?: IStatusBar | null,
  start = true
): Promise<boolean> {
  const title = `Initialise ${model.name}`;
  const licence = await showDialog({
    title,
    body: licenceBody(model),
    buttons: [
      Dialog.cancelButton({ label: trans.__('Close') }),
      Dialog.okButton({ label: trans.__('Accept licence and download') })
    ]
  });
  if (!licence.button.accept) {
    return false;
  }

  // Each dialog shown wraps this node, so a dialog opened again shows the progress so far.
  const view = document.createElement('div');
  view.className = 'jp-Dictation-init';
  const bar = add(view, 'progress', 'jp-Dictation-init-bar');
  const bytes = add(view, 'div', 'jp-Dictation-init-bytes');
  const list = add(view, 'ul', 'jp-Dictation-init-steps');
  const steps: Record<string, HTMLLIElement> = {};
  const result = add(view, 'p', 'jp-Dictation-init-result');
  const transcript = add(view, 'blockquote', 'jp-Dictation-init-text');
  // The status bar item of the hidden dialog, after the advanced file browser's copy status:
  // the model name, a bar and the bytes; a click opens the dialog again.
  const status = document.createElement('div');
  status.className =
    'jp-Dictation-status jp-StatusBar-GroupItem jp-mod-highlighted';
  status.tabIndex = 0;
  status.setAttribute('role', 'button');
  add(status, 'span', 'jp-StatusBar-TextItem', model.name);
  const track = add(status, 'span', 'jp-Dictation-status-track');
  const fill = add(track, 'span', 'jp-Dictation-status-fill');
  const statusBytes = add(
    status,
    'span',
    'jp-Dictation-status-bytes jp-StatusBar-TextItem'
  );
  const progress = (done: number, total: number) => {
    bar.max = total;
    bar.value = done;
    bytes.textContent =
      statusBytes.textContent = `${megabytes(done)} of ${megabytes(total)}`;
    fill.style.width = `${(100 * done) / total}%`;
  };
  const mark = (step: string, state: string) => {
    steps[step].dataset.state = state;
    steps[step].textContent = `${STEPS[step]}: ${state}`;
  };
  progress(0, model.size);
  for (const step of Object.keys(STEPS)) {
    steps[step] = add(list, 'li', '');
    mark(step, 'waiting');
  }

  const cancel = Dialog.cancelButton({ label: trans.__('Cancel') });
  const close = Dialog.cancelButton({ label: trans.__('Close') });
  const hide = Dialog.okButton({ label: trans.__('Hide') });
  const begin = Dialog.okButton({ label: trans.__('Start dictation') });
  const buttons = [cancel, close, hide, begin];
  // Cancel and Hide until the download ends; then Close, and Start dictation once Ready.
  let downloading = true;
  let ready = false;
  const shown = () =>
    downloading ? [cancel, hide] : ready && start ? [begin, close] : [close];
  let dialog: Dialog<unknown> | null = null;
  // Shows the open dialog's buttons for the current step and focuses the last of them.
  const paint = () => {
    if (!dialog) {
      return;
    }
    const nodes = dialog.node.querySelectorAll<HTMLButtonElement>(
      '.jp-mod-accept, .jp-mod-reject'
    );
    const visible = shown();
    nodes.forEach((node, index) => {
      node.hidden = !visible.includes(buttons[index]);
    });
    nodes[buttons.indexOf(visible[visible.length - 1])]?.focus();
  };
  const show = async () => {
    const visible = shown();
    dialog = new Dialog({
      title,
      body: new Widget({ node: view }),
      buttons,
      defaultButton: buttons.indexOf(visible[visible.length - 1])
    });
    paint();
    const answer = await dialog.launch();
    dialog = null;
    return answer.button;
  };
  // Opens the hidden dialog again; while the dialog shows it does nothing.
  let reopen: () => void = () => undefined;
  status.onclick = () => reopen();
  status.onkeydown = event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      reopen();
    }
  };
  // The first result stays: a closed socket after a failed step keeps the step's reason.
  const fail = (reason: string) => {
    if (!result.textContent) {
      result.dataset.result = 'failed';
      result.textContent = `Failed: ${reason}`;
      downloading = false;
      paint();
      reopen();
    }
  };

  const socket = connect();
  socket.onopen = () =>
    socket.send(JSON.stringify({ type: 'init', model: model.id }));
  socket.onmessage = event => {
    const frame: IInitFrame = JSON.parse(event.data);
    if (frame.type === 'progress') {
      progress(frame.done!, frame.total!);
    } else if (frame.type === 'error') {
      fail(frame.message ?? '');
    } else {
      mark(frame.step!, frame.state!);
      if (frame.state === 'failed') {
        fail(frame.reason ?? '');
      } else if (frame.step === 'download' && frame.state === 'done') {
        downloading = false;
        paint();
      } else if (frame.step === 'selftest' && frame.state === 'done') {
        result.textContent = trans.__('Ready');
        transcript.textContent = frame.text ?? '';
        ready = true;
        paint();
        reopen();
      }
    }
  };
  socket.onclose = () => fail('The dictation server closed the connection.');
  let button = await show();
  // Escape or a click beside the dialog during the download hides it too, never cancels.
  while (button === hide || (downloading && button !== cancel)) {
    const item = statusBar?.registerStatusItem(STATUS_ITEM, {
      item: new Widget({ node: status }),
      align: 'right',
      rank: 1000
    });
    await new Promise<void>(resolve => (reopen = resolve));
    item?.dispose();
    button = await show();
  }
  // Before the socket opens the server has no init to cancel.
  if (button === cancel && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: 'cancel' }));
  }
  socket.onclose = null;
  socket.close();
  return button.accept;
}
