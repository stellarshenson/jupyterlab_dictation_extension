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

// Opens the notebook and puts the caret in its first cell; with `shouldStart` its kernel starts.
async function cell(
  page: IJupyterLabPageFixture,
  tmpPath: string,
  name: string,
  shouldStart = false
): Promise<void> {
  const path = `${tmpPath}/${name}`;
  await page.contents.uploadContent(NOTEBOOK, 'text', path);
  await page.evaluate(
    async options => {
      await (window as any).jupyterapp.commands.execute('docmanager:open', {
        path: options.path,
        factory: 'Notebook',
        kernelPreference: { shouldStart: options.shouldStart }
      });
    },
    { path, shouldStart }
  );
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

test('ACC-KEYS-84-ENTER: Enter stops dictation and puts a newline in the notebook cell after the final text', async ({
  page,
  tmpPath,
  dictation
}) => {
  await cell(page, tmpPath, 'dictation-enter.ipynb');
  await start(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  await expect(page.locator(PANEL)).toBeVisible();

  // The server answers the stop with the final text, then status stopped.
  dictation.stopText = 'final words';
  await page.keyboard.press('Enter');
  expect(await isRunning(page)).toBe(false);
  // The final text was written first, and the Enter followed it as a newline.
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as any
        ).jupyterapp.shell.currentWidget.content.activeCell.editor.model.sharedModel.getSource()
      )
    )
    .toBe('final words\n');
});

test('ACC-KEYS-84-ENTER: a stopping Shift+Enter runs the cell after the final text, as Shift+Enter does without dictation', async ({
  page,
  tmpPath,
  dictation
}) => {
  await cell(page, tmpPath, 'dictation-shift-enter.ipynb', true);
  await page.waitForFunction(
    () => (window as any).jupyterapp.shell.currentWidget.sessionContext.isReady
  );
  // The executed cell, which run-cell-and-select-next leaves for the new cell below it.
  await page.evaluate(() => {
    (window as any).dictationCell = (
      window as any
    ).jupyterapp.shell.currentWidget.content.activeCell;
  });
  await start(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  await expect(page.locator(PANEL)).toBeVisible();

  // The server answers the stop with the final text, then status stopped.
  dictation.stopText = 'final words';
  await page.keyboard.press('Shift+Enter');
  expect(await isRunning(page)).toBe(false);
  // The replayed Shift+Enter reached the notebook's run binding, not the cell text: the cell ran.
  await expect
    .poll(() =>
      page.evaluate(() => (window as any).dictationCell.model.executionCount)
    )
    .toBe(1);
});

test('ACC-KEYS-84-ENTER: Enter stops dictation and submits the terminal line with the final text in it', async ({
  page,
  tmpPath,
  dictation
}) => {
  await page.evaluate(async cwd => {
    await (window as any).jupyterapp.commands.execute('terminal:create-new', {
      cwd
    });
  }, tmpPath);
  // Connected, with the shell's prompt shown: before that the terminal only echoes its input.
  await page.waitForFunction(() => {
    const content = (window as any).jupyterapp.shell.currentWidget?.content;
    return (
      content?.session?.connectionStatus === 'connected' &&
      content._term?.buffer.active.cursorX > 0
    );
  });
  await page.locator('.jp-Terminal').click();
  // Typed before dictation starts: a letter typed while it runs stops it; the final text
  // completes the line, which the stopping Enter submits only after it is written.
  await page.keyboard.type('echo ');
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
  // The server answers the stop with the final text, then status stopped.
  dictation.stopText = 'dictation enter';
  await page.keyboard.press('Enter');
  expect(await isRunning(page)).toBe(false);
  // The shell ran the line with the final text: the Enter was sent after the text as input.
  await expect
    .poll(async () => (await lines()).includes('dictation enter'))
    .toBe(true);
});
