/**
 * The load of the speech model on the server, as the page shows it. The page talks to the real
 * dictation socket of the test server, whose Model loads and renews with stand-ins below it
 * (jupyter_server_test_config.py): a load takes 2 s and holds 200 MB, and the words heard are
 * "memory returned" when the load found the memory of the load before given back to the system,
 * else "nothing returned".
 */
import { IJupyterLabPageFixture } from '@jupyterlab/galata';
import type { Locator } from '@playwright/test';

import { expect, openFrame, test } from './fixtures';

// The time after which the test server counts a model as unused, and a second more.
const IDLE = 11000;

test.beforeEach(async ({ page }) => {
  // The route set last wins: past the stand-in server of the fixtures to the real one.
  await page.routeWebSocket(
    /\/jupyterlab-dictation-extension\/stream/,
    socket => void socket.connectToServer()
  );
});

// Started through the command registry, so the focus stays in the field.
async function toggle(page: IJupyterLabPageFixture): Promise<void> {
  await page.evaluate(() =>
    (window as any).jupyterapp.commands.execute('dictation:toggle')
  );
}

/** Opens a page with a text field in a lab tab. */
async function openField(page: IJupyterLabPageFixture): Promise<Locator> {
  return (await openFrame(page, '<textarea></textarea>')).locator('textarea');
}

/**
 * Dictates into the emptied field, from the start until the full stop its end writes; returns
 * whether the loading notification showed.
 */
async function dictate(
  page: IJupyterLabPageFixture,
  field: Locator,
  words: RegExp
): Promise<boolean> {
  const loading = page.locator('.jp-toast-message', {
    hasText: 'Loading the speech model'
  });
  let shown = false;
  void loading.waitFor().then(
    () => (shown = true),
    () => undefined // still waiting when the test ends
  );
  await field.fill('');
  await toggle(page);
  // The words land while dictation runs, the full stop with its end.
  await expect(field).toHaveValue(words, { timeout: 20000 });
  await toggle(page);
  await expect(field).toHaveValue(/\.$/);
  await expect(loading).toHaveCount(0);
  return shown;
}

test('ACC-MODEL-260-IDLE-LOAD: the first start loads the model with the loading notification, a start soon after uses the loaded model without it, a start with a model left unused loads it anew; the words land each time', async ({
  page
}) => {
  test.slow(); // 22 s of the 60 s are waits
  const field = await openField(page);
  // A test before this one, or a first try of it, may have used the model.
  await page.waitForTimeout(IDLE);
  expect(await dictate(page, field, /returned/)).toBe(true);
  expect(await dictate(page, field, /returned/)).toBe(false);
  await page.waitForTimeout(IDLE);
  expect(await dictate(page, field, /returned/)).toBe(true);
});

test('ACC-MODEL-259-LOAD-TRIM: a load finds the memory of the model loaded before it given back to the system, and dictation works', async ({
  page
}) => {
  const field = await openField(page);
  await dictate(page, field, /returned/);
  await page.waitForTimeout(IDLE);
  expect(await dictate(page, field, /^memory returned/)).toBe(true);
});
