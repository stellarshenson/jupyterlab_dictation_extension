import { IJupyterLabPageFixture } from '@jupyterlab/galata';

import { expect, test } from './fixtures';

// Dictation starts from the audio status section button and the key, never from the top bar.
const TOP_DICTATION =
  '#jp-top-panel .jp-Dictation-button, #jp-top-panel [data-command^="dictation:"]';
const PANEL = '.jp-Dictation-panel';

async function toggle(page: IJupyterLabPageFixture): Promise<void> {
  await page.evaluate(() =>
    (window as any).jupyterapp.commands.execute('dictation:toggle')
  );
}

test('ACC-TOPBAR-63-NONE: the top bar holds no dictation button idle, running or after a stop, and the View menu no dictation item', async ({
  page
}) => {
  await expect(page.locator(TOP_DICTATION)).toHaveCount(0);

  await toggle(page);
  // The floating panel is the cue that dictation runs; no line spans the top bar.
  await expect(page.locator(PANEL)).toBeVisible();
  await expect(page.locator('.jp-Dictation-line')).toHaveCount(0);
  await expect(page.locator(TOP_DICTATION)).toHaveCount(0);

  await toggle(page);
  await expect(page.locator(PANEL)).toHaveCount(0, { timeout: 5000 });
  await expect(page.locator(TOP_DICTATION)).toHaveCount(0);

  await page.menu.open('View');
  await expect(page.locator('.lm-Menu .lm-Menu-item').first()).toBeVisible();
  await expect(
    page.locator('.lm-Menu .lm-Menu-item[data-command^="dictation:"]')
  ).toHaveCount(0);
  await expect(page.locator('.lm-Menu').getByText(/dictation/i)).toHaveCount(0);
});
