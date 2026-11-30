import { IJupyterLabPageFixture } from '@jupyterlab/galata';

import { DictationServer, expect, IFrame, START, test } from './fixtures';

const PLUGIN = '@stellarshenson/jupyterlab-dictation-extension:plugin';
const COMMAND = 'dictation:toggle';
const BARK = 'bark-3.0-clean';
const INIT = { type: 'init', model: BARK, language: 'en' };
const NEMOTRON = 'nemotron-streaming-en-0.6b';
const NEMOTRON_INIT = { type: 'init', model: NEMOTRON, language: 'en' };
const NVIDIA =
  'https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license/';
const NOTICE =
  'Licensed by NVIDIA Corporation under the NVIDIA Open Model License';
const KEY = 'Control+Shift+Space';
const DIALOG = '.jp-Dialog';
const SIZE = 243215722;

// A passed initialisation, as the real server reports it.
const PASS: IFrame[] = [
  { type: 'step', step: 'download', state: 'running' },
  { type: 'progress', done: SIZE, total: SIZE },
  { type: 'step', step: 'download', state: 'done' },
  { type: 'step', step: 'load', state: 'running' },
  { type: 'step', step: 'load', state: 'done' },
  { type: 'step', step: 'selftest', state: 'running' },
  {
    type: 'step',
    step: 'selftest',
    state: 'done',
    text: 'Mr. Quilter is the apostle of the middle classes, and we are glad to welcome his gospel.'
  }
];

// A notebook written to disk and opened without a kernel: no kernel dialog, no kernel start.
const NOTEBOOK = JSON.stringify({
  cells: [
    {
      cell_type: 'code',
      execution_count: null,
      id: 'dictation-cell',
      metadata: {},
      outputs: [],
      source: ['ab']
    }
  ],
  metadata: {
    kernelspec: {
      display_name: 'Python 3',
      language: 'python',
      name: 'python3'
    }
  },
  nbformat: 4,
  nbformat_minor: 5
});

// The pinned Bark has not passed initialisation unless a test says so.
test.beforeEach(({ dictation }) => {
  dictation.uninitialised.add(BARK);
});

async function toggle(page: IJupyterLabPageFixture): Promise<void> {
  await page.evaluate(
    id => (window as any).jupyterapp.commands.execute(id),
    COMMAND
  );
}

function dialogButton(page: IJupyterLabPageFixture, name: string) {
  return page.locator(DIALOG).getByRole('button', { name, exact: true });
}

/** Opens the dialog with the dictation key and accepts the licence; the init frame goes out. */
async function accept(
  page: IJupyterLabPageFixture,
  dictation: DictationServer
): Promise<void> {
  const inits = dictation.received.filter(frame => frame.type === 'init');
  await page.keyboard.press(KEY);
  await dialogButton(page, 'Accept licence and download').click();
  await expect
    .poll(() => dictation.received.filter(frame => frame.type === 'init'))
    .toEqual([...inits, INIT]);
}

/** Sends the frames of a passed initialisation; the server then reports the model initialised. */
function pass(dictation: DictationServer): void {
  PASS.forEach(frame => dictation.send(frame));
  dictation.uninitialised.delete(BARK);
}

function steps(page: IJupyterLabPageFixture): Promise<string[]> {
  return page
    .locator(`${DIALOG} .jp-Dictation-init-steps li`)
    .evaluateAll(items => items.map(item => item.getAttribute('data-state')!));
}

test.describe('lab loaded by the test', () => {
  // The server stand-in and the request log are in place before the lab loads.
  test.use({ autoGoto: false });

  test('ACC-INIT-14-FIRSTUSE: loading the lab asks the dictation server for its model list alone and initialises nothing; the first start initialises once, the next start does not', async ({
    page,
    audio,
    dictation
  }) => {
    const requests: string[] = [];
    // The server's routes, not the extension's own bundle under /lab/extensions/.
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith('/jupyterlab-dictation-extension/')) {
        requests.push(path);
      }
    });
    await page.goto();
    await audio.install();
    // The plugin activated before goto returned; give a load-time request time to show.
    await page.waitForTimeout(1000);
    // The one request is the check that the server part answers (ACC-STATUS-87-NOSERVER-CARD,
    // ACC-STATUS-88-NOSERVER-BUTTON); initialisation runs on the socket, which stays unopened.
    expect(requests).toEqual(['/jupyterlab-dictation-extension/models']);
    expect(dictation.sockets).toBe(0);

    await accept(page, dictation);
    pass(dictation);
    await dialogButton(page, 'Start dictation').click();
    await expect.poll(() => dictation.received).toEqual([INIT, START]);

    await toggle(page);
    await expect
      .poll(() => dictation.received)
      .toEqual([INIT, START, { type: 'stop' }]);
    await toggle(page);
    await expect
      .poll(() => dictation.received)
      .toEqual([INIT, START, { type: 'stop' }, START]);
    await expect(page.locator(DIALOG)).toHaveCount(0);
    // Only the model list was asked for, once per start.
    expect(new Set(requests)).toEqual(
      new Set(['/jupyterlab-dictation-extension/models'])
    );
  });

  test('ACC-MODEL-53-NEWMODEL: a newly chosen model that has not passed initialisation opens the dialog for it', async ({
    page,
    audio,
    dictation
  }) => {
    // A second model in the list and in the settings enum, as a release listing two would have.
    await page.addInitScript(plugin => {
      const fetch = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const response = await fetch(input, init);
        const url = input instanceof Request ? input.url : String(input);
        if (!url.includes('/api/settings') || response.status !== 200) {
          return response;
        }
        const body = await response.json();
        // The list response holds the plugins in settings; a single plugin's response is the
        // plugin itself, and its settings are the user values (the reload after registry.set).
        const entries = Array.isArray(body.settings) ? body.settings : [body];
        for (const entry of entries) {
          if (entry.id === plugin) {
            entry.schema.properties.model.enum.push('second-model');
          }
        }
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      };
    }, PLUGIN);
    dictation.extraModels = [
      {
        id: 'second-model',
        name: 'Second Test Model',
        author: 'Test Author',
        licence: 'MIT',
        licence_url: 'https://example.org/licence',
        size: 1000000
      }
    ];
    dictation.uninitialised.clear();
    dictation.uninitialised.add('second-model');
    await page.goto();
    await audio.install();

    await page.keyboard.press(KEY);
    await expect.poll(() => dictation.received).toEqual([START]);
    await toggle(page);
    await expect.poll(() => dictation.closed).toBe(1);

    await page.evaluate(
      async ({ plugin }) => {
        const registry = await (window as any).galata.getPlugin(
          '@jupyterlab/apputils-extension:settings'
        );
        await registry.set(plugin, 'model', 'second-model');
      },
      { plugin: PLUGIN }
    );
    await page.keyboard.press(KEY);
    await expect(page.locator(DIALOG)).toContainText('Second Test Model');
    await expect(page.locator(DIALOG)).toContainText('Test Author');
    expect(dictation.received).toEqual([START, { type: 'stop' }]);
  });
});

test('ACC-INIT-39-DIALOG ACC-INIT-55-LICENCE: a start opens the dialog with the model, author, licence link and size; Close downloads nothing; Accept starts the download', async ({
  page,
  dictation
}) => {
  const listed = await page.evaluate(async () => {
    const response = await fetch('/jupyterlab-dictation-extension/models');
    return (await response.json())[0];
  });

  // The command the status section button runs.
  await toggle(page);
  const dialog = page.locator(DIALOG);
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(listed.name);
  await expect(dialog).toContainText(listed.author);
  await expect(dialog).toContainText('243.2 MB');
  const link = dialog.locator('a.jp-Dictation-init-licence');
  await expect(link).toHaveText('CC BY 4.0');
  await expect(link).toHaveAttribute('href', listed.licence_url);
  await page.waitForTimeout(500);
  expect(dictation.received).toEqual([]);
  expect(
    await page.evaluate(
      id => (window as any).jupyterapp.commands.isToggled(id),
      COMMAND
    )
  ).toBe(false);

  await dialogButton(page, 'Close').click();
  await expect(dialog).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(dictation.received).toEqual([]);

  // The key binding opens it too.
  await page.keyboard.press(KEY);
  await expect(dialog).toBeVisible();
  await dialogButton(page, 'Accept licence and download').click();
  await expect.poll(() => dictation.received).toEqual([INIT]);
});

test('ACC-MODEL-69-NEMOTRON: the streaming model opens its licence step with the NVIDIA link and notice; nothing downloads before Accept, and Accept sends its init', async ({
  page,
  dictation
}) => {
  dictation.uninitialised.add(NEMOTRON);
  const choose = (model: string) =>
    page.evaluate(
      async ({ plugin, model }) => {
        const registry = await (window as any).galata.getPlugin(
          '@jupyterlab/apputils-extension:settings'
        );
        await registry.set(plugin, 'model', model);
      },
      { plugin: PLUGIN, model }
    );
  await choose(NEMOTRON);
  try {
    // The start reads the chosen model and opens its licence step; the setting goes back at once,
    // so a page another test loads meanwhile reads the default model, not the stream.
    await page.keyboard.press(KEY);
  } finally {
    await choose(BARK);
  }
  const dialog = page.locator(DIALOG);
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(
    'NVIDIA Nemotron Speech Streaming EN 0.6B (int8 ONNX, 560 ms)'
  );
  await expect(dialog).toContainText(
    'NVIDIA, ONNX export by Fangjun Kuang (sherpa-onnx)'
  );
  await expect(dialog).toContainText('661.9 MB');
  await expect(dialog.locator('.jp-Dictation-init-notice')).toHaveText(NOTICE);
  const link = dialog.locator('a.jp-Dictation-init-licence');
  await expect(link).toHaveText('NVIDIA Open Model License');
  await expect(link).toHaveAttribute('href', NVIDIA);
  await expect(dialogButton(page, 'Accept licence and download')).toBeVisible();
  // The licence gate: no init leaves the page before Accept.
  await page.waitForTimeout(500);
  expect(dictation.received).toEqual([]);

  await dialogButton(page, 'Accept licence and download').click();
  await expect.poll(() => dictation.received).toEqual([NEMOTRON_INIT]);
});

test('ACC-INIT-40-DOWNLOADBAR: the bar and the byte text follow the download progress, under the model name', async ({
  page,
  dictation
}) => {
  await accept(page, dictation);
  const dialog = page.locator(DIALOG);
  await expect(dialog.locator('.jp-Dialog-header')).toContainText(
    'Underdog Bark 3.0 Clean'
  );
  const bar = dialog.locator('progress.jp-Dictation-init-bar');
  const bytes = dialog.locator('.jp-Dictation-init-bytes');
  dictation.send({ type: 'step', step: 'download', state: 'running' });
  for (const [done, text] of [
    [0, '0.0 MB of 243.2 MB'],
    [SIZE / 2, '121.6 MB of 243.2 MB'],
    [SIZE, '243.2 MB of 243.2 MB']
  ] as const) {
    dictation.send({ type: 'progress', done, total: SIZE });
    await expect(bytes).toHaveText(text);
    expect(
      await bar.evaluate((node: HTMLProgressElement) => [node.value, node.max])
    ).toEqual([done, SIZE]);
  }
});

test('ACC-INIT-41-STEPS: each step changes from waiting to running to done', async ({
  page,
  dictation
}) => {
  await accept(page, dictation);
  await expect
    .poll(() => steps(page))
    .toEqual(['waiting', 'waiting', 'waiting']);
  const expected = [
    ['running', 'waiting', 'waiting'],
    ['running', 'waiting', 'waiting'],
    ['done', 'waiting', 'waiting'],
    ['done', 'running', 'waiting'],
    ['done', 'done', 'waiting'],
    ['done', 'done', 'running'],
    ['done', 'done', 'done']
  ];
  for (const [index, frame] of PASS.entries()) {
    dictation.send(frame);
    await expect.poll(() => steps(page)).toEqual(expected[index]);
  }
  await expect(
    page.locator(`${DIALOG} .jp-Dictation-init-steps`)
  ).toContainText('Self-test: done');
});

test('ACC-INIT-42-SELFTEST ACC-INIT-43-UNTILPASS: a failed self-test shows the reason, and the next start opens the dialog again', async ({
  page,
  dictation
}) => {
  await accept(page, dictation);
  const reason =
    'the model heard "", not "Mister Quilter is the apostle of the middle classes and we are glad to welcome his gospel"';
  for (const frame of PASS.slice(0, 6)) {
    dictation.send(frame);
  }
  dictation.send({ type: 'step', step: 'selftest', state: 'failed', reason });
  const result = page.locator(`${DIALOG} .jp-Dictation-init-result`);
  await expect(result).toHaveText(`Failed: ${reason}`);
  await expect(dialogButton(page, 'Start dictation')).toBeHidden();
  await dialogButton(page, 'Close').click();
  await expect(page.locator(DIALOG)).toHaveCount(0);

  await page.keyboard.press(KEY);
  await expect(dialogButton(page, 'Accept licence and download')).toBeVisible();
  expect(dictation.received).toEqual([INIT]);
});

test('ACC-INIT-42-SELFTEST ACC-INIT-46-READY: a passed self-test shows Ready, the transcript, Start dictation and Close; Close sends no start; Start dictation starts in the cell that had the caret', async ({
  page,
  tmpPath,
  dictation
}) => {
  const path = `${tmpPath}/dictation.ipynb`;
  await page.contents.uploadContent(NOTEBOOK, 'text', path);
  await page.evaluate(async notebook => {
    await (window as any).jupyterapp.commands.execute('docmanager:open', {
      path: notebook,
      factory: 'Notebook',
      kernelPreference: { shouldStart: false }
    });
  }, path);
  await page.locator('.jp-Notebook .jp-Cell .cm-content').first().click();
  // The caret between "a" and "b".
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowLeft');

  await accept(page, dictation);
  pass(dictation);
  const result = page.locator(`${DIALOG} .jp-Dictation-init-result`);
  await expect(result).toHaveText('Ready');
  await expect(page.locator(`${DIALOG} .jp-Dictation-init-text`)).toHaveText(
    String(PASS[6].text)
  );
  await expect(dialogButton(page, 'Start dictation')).toBeVisible();
  await expect(dialogButton(page, 'Close')).toBeVisible();
  await dialogButton(page, 'Close').click();
  await expect(page.locator(DIALOG)).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(dictation.received).toEqual([INIT]);

  // A second initialisation, ended with Start dictation.
  dictation.uninitialised.add(BARK);
  await accept(page, dictation);
  pass(dictation);
  await dialogButton(page, 'Start dictation').click();
  await expect(page.locator(DIALOG)).toHaveCount(0);
  await expect.poll(() => dictation.received).toEqual([INIT, INIT, START]);
  await expect(page.locator('.jp-Notebook .cm-editor.cm-focused')).toHaveCount(
    1
  );
  dictation.send({ type: 'text', text: 'hello' });
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as any
        ).jupyterapp.shell.currentWidget.content.activeCell.model.sharedModel.getSource()
      )
    )
    .toBe('a hellob');
});

test('ACC-INIT-44-LOADING: loading a model initialised on disk shows a notification that closes when dictation listens', async ({
  page,
  dictation
}) => {
  dictation.uninitialised.clear();
  dictation.startStates = ['loading'];
  const loading = page.locator('.jp-toast-message', {
    hasText: 'Loading the speech model'
  });
  await toggle(page);
  await expect(loading).toBeVisible();
  await expect(page.locator(DIALOG)).toHaveCount(0);

  dictation.send({ type: 'status', state: 'listening' });
  await expect(loading).toHaveCount(0);
  expect(
    await page.evaluate(
      id => (window as any).jupyterapp.commands.isToggled(id),
      COMMAND
    )
  ).toBe(true);
});

const STATUS_ITEM = '.jp-Dictation-status';

/** Accepts the licence and reports half of the download, then hides the dialog. */
async function hideHalfway(
  page: IJupyterLabPageFixture,
  dictation: DictationServer
): Promise<void> {
  await accept(page, dictation);
  dictation.send(PASS[0]);
  dictation.send({ type: 'progress', done: SIZE / 2, total: SIZE });
  await expect(page.locator(`${DIALOG} .jp-Dictation-init-bytes`)).toHaveText(
    '121.6 MB of 243.2 MB'
  );
  await dialogButton(page, 'Hide').click();
  await expect(page.locator(DIALOG)).toHaveCount(0);
}

test('ACC-INIT-57-HIDE: during the download the dialog offers Cancel and Hide; Hide closes it and a status bar item shows the bytes done of the total', async ({
  page,
  dictation
}) => {
  await accept(page, dictation);
  dictation.send(PASS[0]);
  await expect(dialogButton(page, 'Hide')).toBeVisible();
  await expect(dialogButton(page, 'Cancel')).toBeVisible();
  await expect(dialogButton(page, 'Close')).toBeHidden();
  await expect(page.locator(STATUS_ITEM)).toHaveCount(0);

  await dialogButton(page, 'Hide').click();
  await expect(page.locator(DIALOG)).toHaveCount(0);
  const item = page.locator(`#jp-main-statusbar ${STATUS_ITEM}`);
  await expect(item).toBeVisible();
  await expect(item).toContainText('0.0 MB of 243.2 MB');
  dictation.send({ type: 'progress', done: SIZE / 2, total: SIZE });
  await expect(item).toContainText('121.6 MB of 243.2 MB');
  expect(
    await item
      .locator('.jp-Dictation-status-fill')
      .evaluate(fill => fill.style.width)
  ).toBe('50%');
  expect(dictation.received.filter(frame => frame.type === 'cancel')).toEqual(
    []
  );
});

test('ACC-INIT-58-RESHOW: after Hide the dialog comes back at Ready and the status item goes', async ({
  page,
  dictation
}) => {
  await hideHalfway(page, dictation);
  await expect(page.locator(STATUS_ITEM)).toBeVisible();
  pass(dictation);

  await expect(page.locator(`${DIALOG} .jp-Dictation-init-result`)).toHaveText(
    'Ready'
  );
  await expect(page.locator(STATUS_ITEM)).toHaveCount(0);
  await expect(dialogButton(page, 'Start dictation')).toBeVisible();
  await dialogButton(page, 'Start dictation').click();
  await expect.poll(() => dictation.received).toEqual([INIT, START]);
});

test('ACC-INIT-58-RESHOW: a click on the status item opens the dialog again with the current progress, and the item goes', async ({
  page,
  tmpPath,
  dictation
}) => {
  const path = `${tmpPath}/dictation.ipynb`;
  await page.contents.uploadContent(NOTEBOOK, 'text', path);
  await page.evaluate(async notebook => {
    await (window as any).jupyterapp.commands.execute('docmanager:open', {
      path: notebook,
      factory: 'Notebook',
      kernelPreference: { shouldStart: false }
    });
  }, path);
  await page.locator('.jp-Notebook .jp-Cell .cm-content').first().click();
  // The caret between "a" and "b".
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowLeft');

  await hideHalfway(page, dictation);
  dictation.send({ type: 'progress', done: SIZE, total: SIZE });
  await expect(page.locator(STATUS_ITEM)).toContainText('243.2 MB of 243.2 MB');

  await page.locator(STATUS_ITEM).click();
  await expect(page.locator(DIALOG)).toBeVisible();
  await expect(page.locator(STATUS_ITEM)).toHaveCount(0);
  await expect(page.locator(`${DIALOG} .jp-Dictation-init-bytes`)).toHaveText(
    '243.2 MB of 243.2 MB'
  );
  expect(await steps(page)).toEqual(['running', 'waiting', 'waiting']);
  await expect(dialogButton(page, 'Hide')).toBeVisible();

  // The press on the item left the focus in the cell, so Start dictation writes there.
  pass(dictation);
  await dialogButton(page, 'Start dictation').click();
  await expect.poll(() => dictation.received).toEqual([INIT, START]);
  dictation.send({ type: 'text', text: 'hello' });
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as any
        ).jupyterapp.shell.currentWidget.content.activeCell.model.sharedModel.getSource()
      )
    )
    .toBe('a hellob');
});

test('ACC-INIT-59-CANCEL: Cancel sends the cancel frame and closes the dialog; the next start shows the licence step', async ({
  page,
  dictation
}) => {
  await accept(page, dictation);
  dictation.send(PASS[0]);
  dictation.send({ type: 'progress', done: SIZE / 2, total: SIZE });
  await dialogButton(page, 'Cancel').click();
  await expect(page.locator(DIALOG)).toHaveCount(0);
  await expect
    .poll(() => dictation.received)
    .toEqual([INIT, { type: 'cancel' }]);
  await expect.poll(() => dictation.closed).toBe(1);
  await expect(page.locator(STATUS_ITEM)).toHaveCount(0);

  await page.keyboard.press(KEY);
  await expect(dialogButton(page, 'Accept licence and download')).toBeVisible();
  expect(dictation.received).toEqual([INIT, { type: 'cancel' }]);
});
