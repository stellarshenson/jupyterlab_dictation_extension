import { IJupyterLabPageFixture } from '@jupyterlab/galata';

import { expect, START, test } from './fixtures';

const COMMAND = 'dictation:toggle';
const PANEL = '.jp-Dictation-panel';

async function toggle(page: IJupyterLabPageFixture): Promise<void> {
  await page.evaluate(
    id => (window as any).jupyterapp.commands.execute(id),
    COMMAND
  );
}

async function isRunning(page: IJupyterLabPageFixture): Promise<boolean> {
  return page.evaluate(
    id => (window as any).jupyterapp.commands.isToggled(id),
    COMMAND
  );
}

test('ACC-AUDIO-24-ENABLE: starting dictation with capture off runs audio:enable once', async ({
  page,
  audio,
  dictation
}) => {
  expect(await audio.isOn()).toBe(false);
  await toggle(page);

  // The start frame goes out once capture streams.
  await expect.poll(() => dictation.received).toEqual([START]);
  expect(await audio.calls()).toEqual(['audio:enable']);
  expect(await audio.isOn()).toBe(true);
});

test('ACC-AUDIO-144-STOP-PLAYBACK: a start with Stop playback on start on runs audio:player stop once; with it off none runs', async ({
  page,
  audio,
  dictation
}) => {
  const setStopPlayback = (value: boolean) =>
    page.evaluate(async value => {
      const registry = await (window as any).galata.getPlugin(
        '@jupyterlab/apputils-extension:settings'
      );
      await registry.set(
        '@stellarshenson/jupyterlab-dictation-extension:plugin',
        'stopPlayback',
        value
      );
    }, value);

  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  expect(await audio.player()).toEqual([{ action: 'stop' }]);
  await toggle(page);
  await expect.poll(() => dictation.closed).toBe(1);

  await setStopPlayback(false);
  await toggle(page);
  await expect
    .poll(() => dictation.received)
    .toEqual([START, { type: 'stop' }, START]);
  expect(await audio.player()).toEqual([{ action: 'stop' }]);
  await toggle(page);
  await expect.poll(() => dictation.closed).toBe(2);
  await setStopPlayback(true);
});

test('ACC-AUDIO-25-RESTORE: capture on before the start stays on after the stop; audio:disable does not run', async ({
  page,
  audio,
  dictation
}) => {
  await audio.setOn(true);
  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);

  await toggle(page);
  // The page closes the socket once the server's status stopped has arrived.
  await expect.poll(() => dictation.closed).toBe(1);
  expect(dictation.received).toEqual([START, { type: 'stop' }]);
  expect(await audio.calls()).toEqual([]);
  expect(await audio.isOn()).toBe(true);
});

test('ACC-AUDIO-25-RESTORE: capture off before the start is turned off again after the stop', async ({
  page,
  audio,
  dictation
}) => {
  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);

  await toggle(page);
  await expect.poll(() => dictation.closed).toBe(1);
  await expect
    .poll(() => audio.calls())
    .toEqual(['audio:enable', 'audio:disable']);
  expect(await audio.isOn()).toBe(false);
});

test('ACC-AUDIO-26-MICERR: a failing audio:enable returns dictation to idle and shows its message', async ({
  page,
  audio,
  dictation
}) => {
  await audio.failWith('Microphone permission denied.');
  await toggle(page);

  await expect
    .poll(async () =>
      (await page.notifications)
        .filter(notification => notification.type === 'error')
        .map(notification => notification.message)
    )
    .toContain('Microphone permission denied.');
  expect(await isRunning(page)).toBe(false);
  await expect(page.locator(PANEL)).toHaveCount(0);
  expect(dictation.sockets).toBe(0);
});
