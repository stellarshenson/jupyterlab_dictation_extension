/**
 * jupyterlab-dictation start, stop and config (cli.py) as the open tabs see them. start and stop
 * are the test server's own route, which tells the tabs through the server's event bus; the
 * dictation socket is the fixtures' stand-in, so the server never sees a dictation run: its start
 * waits for one until the route gives up, and its stop answers "no dictation runs" while it still
 * tells the tabs. The audio extension's real frontend runs, as in statusbar.spec.ts, so the
 * status section button shows.
 */
import { IJupyterLabPageFixture } from '@jupyterlab/galata';
import type { Page } from '@playwright/test';

import { DictationServer, expect, START, test } from './fixtures';

const EVENT =
  'https://github.com/stellarshenson/jupyterlab_dictation_extension/events/dictation';
const ROUTE = 'jupyterlab-dictation-extension/dictation';
const SETTINGS =
  'lab/api/settings/@stellarshenson/jupyterlab-dictation-extension:plugin';
const PILL = '.jp-Audio-pill';
const MIC = `${PILL} [data-vc-control="mic"]`;
const STATUS_BUTTON = `${PILL} .jp-Audio-slot [data-command="dictation:toggle"]`;
const PANEL = '.jp-Dictation-panel';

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

test.use({
  autoGoto: false,
  launchOptions: {
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--disable-audio-output'
    ]
  }
});

/** Loads the lab in `page` with the audio extension's frontend on; its sockets end in a route. */
async function load(
  page: Page,
  baseURL: string | undefined,
  goto: () => Promise<unknown>
): Promise<void> {
  await page
    .context()
    .addCookies([{ name: 'galata-disabled', value: '', url: baseURL }]);
  await page.routeWebSocket(/\/jupyterlab-audio-extension\//, () => undefined);
  await goto();
  await expect(page.locator(MIC)).toBeVisible();
}

/** Collects the actions of the dictation events the tab receives. */
async function recordEvents(page: Page): Promise<void> {
  await page.evaluate(event => {
    const actions: string[] = ((window as any).dictationEvents = []);
    (window as any).jupyterapp.serviceManager.events.stream.connect(
      (_: unknown, emitted: { schema_id: string; action: string }) => {
        if (emitted.schema_id === event) {
          actions.push(emitted.action);
        }
      }
    );
  }, EVENT);
}

const events = (page: Page): Promise<string[]> =>
  page.evaluate(() => [...(window as any).dictationEvents]);

const cellSource = (page: IJupyterLabPageFixture): Promise<string> =>
  page.evaluate(() =>
    (
      window as any
    ).jupyterapp.shell.currentWidget.content.activeCell.model.sharedModel.getSource()
  );

test('ACC-CLI-79-START ACC-CLI-80-STOP: a start from the server route starts dictation in the tab that has the focus, as its button does, and not in a second tab without it; the text lands at the caret; a stop from the route stops it', async ({
  page,
  baseURL,
  tmpPath,
  dictation
}) => {
  await load(page, baseURL, () => page.goto());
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

  // A second tab of the same lab, with its own stand-in dictation server. Playwright reports
  // every page focused; this one reports no focus, as a background tab does.
  const other = await page.context().newPage();
  const otherServer = new DictationServer();
  await other.routeWebSocket(
    /\/jupyterlab-dictation-extension\/stream/,
    socket => otherServer.attach(socket)
  );
  await other.route(/\/jupyterlab-dictation-extension\/models/, route =>
    otherServer.models(route)
  );
  await load(other, baseURL, () => other.goto(`${baseURL}/lab`));
  await other.evaluate(() => {
    document.hasFocus = () => false;
  });
  await recordEvents(other);
  await recordEvents(page);
  await page.bringToFront();
  expect(await page.evaluate(() => document.hasFocus())).toBe(true);

  // The server waits for a dictation it never sees, so the start answers only after the test.
  void page.request.post(`${baseURL}/${ROUTE}/start`).catch(() => null);
  await expect.poll(() => dictation.received).toEqual([START]);
  await expect(page.locator(PILL)).toHaveAttribute(
    'data-vc-state',
    'streaming'
  );
  await expect(page.locator(STATUS_BUTTON)).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(page.locator(PANEL)).toBeVisible();

  // The second tab heard the start and did nothing.
  await expect.poll(() => events(other)).toEqual(['start']);
  expect(otherServer.sockets).toBe(0);
  await expect(other.locator(STATUS_BUTTON)).not.toHaveAttribute(
    'aria-pressed',
    'true'
  );

  dictation.send({ type: 'text', text: 'hello' });
  await expect.poll(() => cellSource(page)).toBe('a hellob');

  const stopped = await page.request.post(`${baseURL}/${ROUTE}/stop`);
  expect(stopped.status()).toBe(409); // the server never saw the stand-in's dictation
  await expect
    .poll(() => dictation.received)
    .toEqual([START, { type: 'stop' }]);
  await expect(page.locator(STATUS_BUTTON)).not.toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(page.locator(PANEL).getByText('Stopped')).toBeVisible();
  await expect(page.locator(PILL)).toHaveAttribute('data-vc-state', 'idle');
  await expect.poll(() => events(page)).toEqual(['start', 'stop']);
  expect(otherServer.received).toEqual([]);
  await other.close();
});

test.describe('the settings of the test server, not the mock of Galata', () => {
  // Galata serves each page's settings from its own memory; this test reads the server's.
  test.use({ mockSettings: false });

  test('ACC-CLI-77-CONFIG: a setting saved through the settings API reaches an open tab after a reload of the page, not at once', async ({
    page,
    baseURL
  }) => {
    await load(page, baseURL, () => page.goto());
    await expect(page.locator(STATUS_BUTTON)).toBeVisible();
    const composite = () =>
      page.evaluate(async () => {
        const registry = await (window as any).galata.getPlugin(
          '@jupyterlab/apputils-extension:settings'
        );
        return (
          await registry.get(
            '@stellarshenson/jupyterlab-dictation-extension:plugin',
            'statusButton'
          )
        ).composite;
      });

    // What `jupyterlab-dictation config statusButton false` sends.
    const saved = await page.request.put(`${baseURL}/${SETTINGS}`, {
      data: { raw: JSON.stringify({ statusButton: false }) }
    });
    try {
      expect(saved.status()).toBe(204);
      await page.waitForTimeout(3000);
      expect(await composite()).toBe(true);
      await expect(page.locator(STATUS_BUTTON)).toBeVisible();

      await page.reload();
      await expect(page.locator(MIC)).toBeVisible();
      expect(await composite()).toBe(false);
      await expect(page.locator(STATUS_BUTTON)).toBeHidden();
    } finally {
      // The user settings folder serves every test of the run.
      await page.request.put(`${baseURL}/${SETTINGS}`, {
        data: { raw: '{}' }
      });
    }
  });
});
