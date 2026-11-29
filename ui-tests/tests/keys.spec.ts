import { IJupyterLabPageFixture } from '@jupyterlab/galata';

import { expect, START, test } from './fixtures';

const COMMAND = 'dictation:toggle';
const PANEL = '.jp-Dictation-panel';
const KEY = 'Control+Shift+Space';

// A notebook written to disk and opened without a kernel: no kernel dialog, no kernel start.
const NOTEBOOK = JSON.stringify({
  cells: [
    {
      cell_type: 'code',
      execution_count: null,
      id: 'dictation-cell',
      metadata: {},
      outputs: [],
      source: []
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

async function isRunning(page: IJupyterLabPageFixture): Promise<boolean> {
  return page.evaluate(
    id => (window as any).jupyterapp.commands.isToggled(id),
    COMMAND
  );
}

async function start(page: IJupyterLabPageFixture): Promise<void> {
  await page.evaluate(
    id => (window as any).jupyterapp.commands.execute(id),
    COMMAND
  );
}

// Opens the notebook and puts the caret in its first cell.
async function cell(
  page: IJupyterLabPageFixture,
  tmpPath: string,
  name: string
): Promise<void> {
  const path = `${tmpPath}/${name}`;
  await page.contents.uploadContent(NOTEBOOK, 'text', path);
  await page.evaluate(async notebook => {
    await (window as any).jupyterapp.commands.execute('docmanager:open', {
      path: notebook,
      factory: 'Notebook',
      kernelPreference: { shouldStart: false }
    });
  }, path);
  await page.locator('.jp-Notebook .jp-Cell .cm-content').first().click();
  await expect(page.locator('.jp-Notebook .cm-editor.cm-focused')).toHaveCount(
    1
  );
}

test('ACC-KEYS-5-DEFAULT: Ctrl+Shift+Space in a focused notebook cell starts dictation', async ({
  page,
  tmpPath
}) => {
  await cell(page, tmpPath, 'dictation.ipynb');

  await page.keyboard.press(KEY);
  await expect(page.locator(PANEL)).toBeVisible();
  expect(await isRunning(page)).toBe(true);
});

test('ACC-KEYS-6-COMMAND: the dictation command is registered and starts dictation', async ({
  page
}) => {
  expect(
    await page.evaluate(
      id => (window as any).jupyterapp.commands.hasCommand(id),
      COMMAND
    )
  ).toBe(true);
  await expect(page.locator(PANEL)).toHaveCount(0);

  await start(page);
  await expect(page.locator(PANEL)).toBeVisible();
});

test('ACC-KEYS-7-SCHEMA: the Keyboard Shortcuts settings list the dictation command', async ({
  page
}) => {
  await page.evaluate(() =>
    (window as any).jupyterapp.commands.execute('settingeditor:open')
  );
  await page
    .locator(
      '.jp-PluginList-entry[data-id="@jupyterlab/shortcuts-extension:shortcuts"]'
    )
    .click({ timeout: 30000 });

  const row = page.locator('.jp-Shortcuts-Row').filter({
    has: page.locator('.jp-label', { hasText: 'Toggle Dictation' })
  });
  await expect(row).toHaveCount(1, { timeout: 15000 });
  await expect(row).toContainText('Space');
});

test('ACC-KEYS-15-TOGGLE: Ctrl+Shift+Space starts then stops dictation; no mode control or push mode', async ({
  page
}) => {
  await page.keyboard.press(KEY);
  await expect(page.locator(PANEL)).toBeVisible();
  expect(await isRunning(page)).toBe(true);

  await page.keyboard.press(KEY);
  await expect(page.locator(PANEL)).toHaveCount(0, { timeout: 5000 });
  expect(await isRunning(page)).toBe(false);

  const commands = await page.evaluate(() =>
    (window as any).jupyterapp.commands
      .listCommands()
      .filter((id: string) => id.startsWith('dictation:'))
      .sort()
  );
  expect(commands).toEqual(['dictation:toggle']);
  await expect(
    page.locator('#jp-top-panel [data-command*="mode"]')
  ).toHaveCount(0);
});

test('ACC-KEYS-16-ANYKEY: a modifier alone does not stop dictation; a letter stops it, is consumed and inserts nothing', async ({
  page,
  tmpPath
}) => {
  await cell(page, tmpPath, 'anykey.ipynb');
  await start(page);
  await expect(page.locator(PANEL)).toBeVisible();

  await page.keyboard.press('Shift');
  expect(await isRunning(page)).toBe(true);

  await page.keyboard.press('a');
  await expect(page.locator(PANEL)).toHaveCount(0, { timeout: 5000 });
  expect(await isRunning(page)).toBe(false);
  expect(
    await page.evaluate(() =>
      (
        window as any
      ).jupyterapp.shell.currentWidget.content.activeCell.editor.model.sharedModel.getSource()
    )
  ).toBe('');
});

test('ACC-KEYS-84-ENTER: Enter stops dictation and puts a newline in the notebook cell', async ({
  page,
  tmpPath,
  dictation
}) => {
  await cell(page, tmpPath, 'dictation-enter.ipynb');
  await start(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  await expect(page.locator(PANEL)).toBeVisible();

  await page.keyboard.press('Enter');
  // Enter stops dictation and still reaches the cell: a newline, nothing consumed.
  expect(await isRunning(page)).toBe(false);
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as any
        ).jupyterapp.shell.currentWidget.content.activeCell.editor.model.sharedModel.getSource()
      )
    )
    .toBe('\n');
});

test('ACC-KEYS-84-ENTER: Enter stops dictation and submits the line at the terminal', async ({
  page,
  tmpPath,
  dictation
}) => {
  await page.evaluate(async cwd => {
    await (window as any).jupyterapp.commands.execute('terminal:create-new', {
      cwd
    });
  }, tmpPath);
  await page.waitForFunction(
    () =>
      (window as any).jupyterapp.shell.currentWidget?.content?.session
        ?.connectionStatus === 'connected'
  );
  await page.locator('.jp-Terminal').click();
  // Typed before dictation starts: a letter typed while it runs stops it.
  await page.keyboard.type('echo dictation enter');
  await start(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  await expect(page.locator(PANEL)).toBeVisible();

  const lines = () =>
    page.evaluate(() => {
      const buffer = (window as any).jupyterapp.shell.currentWidget.content
        ._term.buffer.active;
      return Array.from(
        { length: buffer.length },
        (_, i) => buffer.getLine(i)?.translateToString(true) ?? ''
      );
    });
  await page.keyboard.press('Enter');
  expect(await isRunning(page)).toBe(false);
  // The shell ran the line: its output reads the words without the command echo in front.
  await expect
    .poll(async () => (await lines()).includes('dictation enter'))
    .toBe(true);
});
