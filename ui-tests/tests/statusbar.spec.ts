/**
 * The dictation button in the status bar section of jupyterlab_audio_extension. These specs
 * run that extension's real frontend: the cookie galata-disabled tells the test server
 * (jupyter_server_test_config.py) to keep it on, so its own audio commands run in place of the
 * fixtures' stubs. Its server half stays off, so nothing opens the live FIFOs: the capture and
 * speaker sockets end in a route that accepts them, and Chromium's fake microphone answers
 * getUserMedia.
 */
import { IJupyterLabPageFixture } from '@jupyterlab/galata';

import {
  expect,
  listSecondLanguage,
  listSecondModel,
  listStandIns,
  START,
  test
} from './fixtures';

const PLUGIN = '@stellarshenson/jupyterlab-dictation-extension:plugin';
const PILL = '.jp-Audio-pill';
const MIC = `${PILL} [data-vc-control="mic"]`;
const STATUS_BUTTON = `${PILL} .jp-Audio-slot [data-command="dictation:toggle"]`;
const DIVIDER = `${PILL} .jp-Audio-divider`;
const GEAR = `${PILL} [data-vc-control="gear"]`;
const PANEL = '.jp-AudioSettings';
const CARD = `${PANEL} .jp-Dictation-card`;
// JupyterLab's HTMLSelect: a native select in its wrapper (src/card.ts).
const LANGUAGE = `${CARD} select[data-setting="language"]`;
const OPTION = `${LANGUAGE} option`;
const WAVEFORM_PATH = 'M7 9v6M12 5v14M17 9v6';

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

/** Loads the lab with the audio extension's frontend on and `disabled` (a plugin id) off. */
async function load(
  page: IJupyterLabPageFixture,
  baseURL: string | undefined,
  disabled = ''
): Promise<void> {
  await page
    .context()
    .addCookies([{ name: 'galata-disabled', value: disabled, url: baseURL }]);
  await page.routeWebSocket(/\/jupyterlab-audio-extension\//, () => undefined);
  await page.goto();
  await expect(page.locator(MIC)).toBeVisible();
}

/** The fonts and two animation frames a box or a colour is read after. */
async function settle(page: IJupyterLabPageFixture): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    );
  });
}

/** Writes, or reads with no `value`, the language of the dictation settings. */
function languageSetting(
  page: IJupyterLabPageFixture,
  value?: string
): Promise<string> {
  return page.evaluate(
    async ({ plugin, value }) => {
      const registry = await (window as any).galata.getPlugin(
        '@jupyterlab/apputils-extension:settings'
      );
      if (value) {
        await registry.set(plugin, 'language', value);
      }
      return (await registry.get(plugin, 'language')).user;
    },
    { plugin: PLUGIN, value }
  );
}

/**
 * Whether the browser shows the Language list. A native select's open list is drawn by the
 * browser outside the page: the DOM holds no box of it and a page screenshot does not show
 * it, so a case sees that it is open (:open), never where it is drawn.
 */
function listOpen(page: IJupyterLabPageFixture): Promise<boolean> {
  return page.locator(LANGUAGE).evaluate(select => select.matches(':open'));
}

/** The colours the browser draws the Language options in, and the select's colour scheme. */
function listColours(
  page: IJupyterLabPageFixture
): Promise<{ text: string; background: string; scheme: string }> {
  return page.locator(LANGUAGE).evaluate(select => {
    const option = getComputedStyle(select.querySelector('option')!);
    return {
      text: option.color,
      background: option.backgroundColor,
      scheme: getComputedStyle(select).colorScheme
    };
  });
}

/** The WCAG contrast of two computed `rgb(...)` colours. */
function contrast(a: string, b: string): number {
  const luminance = (colour: string): number => {
    const [r, g, b] = colour.match(/\d+/g)!.slice(0, 3).map(Number);
    const channel = (value: number): number => {
      const v = value / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

async function setStatusButton(
  page: IJupyterLabPageFixture,
  value: boolean
): Promise<void> {
  await page.evaluate(
    async ({ plugin, value }) => {
      const registry = await (window as any).galata.getPlugin(
        '@jupyterlab/apputils-extension:settings'
      );
      await registry.set(plugin, 'statusButton', value);
    },
    { plugin: PLUGIN, value }
  );
}

test('ACC-STATUS-33-PLACE: the dictation button is the control right of the microphone, at its size', async ({
  page,
  baseURL
}) => {
  await load(page, baseURL);
  await expect(page.locator(STATUS_BUTTON)).toBeVisible();
  const order = await page
    .locator(PILL)
    .evaluate(pill =>
      Array.from(pill.querySelectorAll('button, jp-button')).map(
        control =>
          control.getAttribute('data-vc-control') ??
          control.getAttribute('data-command')
      )
    );
  expect(order.slice(order.indexOf('mic'), order.indexOf('mic') + 3)).toEqual([
    'mic',
    'dictation:toggle',
    'play'
  ]);
  const mic = (await page.locator(MIC).boundingBox())!;
  const button = (await page.locator(STATUS_BUTTON).boundingBox())!;
  expect(button.x).toBeGreaterThanOrEqual(mic.x + mic.width);
  expect(button.width).toBeCloseTo(mic.width, 0);
  expect(button.height).toBeCloseTo(mic.height, 0);
  expect(button.y).toBeCloseTo(mic.y, 0);
  // Icon only: a label would run over play, pause and the next status item.
  await expect(
    page.locator(`${STATUS_BUTTON} .jp-ToolbarButtonComponent-label`)
  ).toHaveCount(0);
});

test('ACC-STATUS-34-CLICK: a click with capture off runs audio:enable and starts dictation; a second click stops it', async ({
  page,
  baseURL,
  dictation
}) => {
  await load(page, baseURL);
  await page.evaluate(() => {
    const executed: string[] = ((window as any).executed = []);
    (window as any).jupyterapp.commands.commandExecuted.connect(
      (_: unknown, args: { id: string }) => executed.push(args.id)
    );
  });
  await expect(page.locator(PILL)).toHaveAttribute('data-vc-state', 'idle');
  await page.evaluate(() =>
    document.body.appendChild(document.createElement('input')).focus()
  );

  await page.locator(STATUS_BUTTON).click();
  await expect.poll(() => dictation.received).toEqual([START]);
  // The click left the focus where the user types, so the text goes there.
  expect(await page.evaluate(() => document.activeElement?.tagName)).toBe(
    'INPUT'
  );
  expect(await page.evaluate(() => (window as any).executed)).toContain(
    'audio:enable'
  );
  await expect(page.locator(PILL)).toHaveAttribute(
    'data-vc-state',
    'streaming'
  );
  await expect(page.locator(STATUS_BUTTON)).toHaveAttribute(
    'aria-pressed',
    'true'
  );

  await page.locator(STATUS_BUTTON).click();
  await expect
    .poll(() => dictation.received)
    .toEqual([START, { type: 'stop' }]);
  await expect(page.locator(STATUS_BUTTON)).not.toHaveAttribute(
    'aria-pressed',
    'true'
  );
  // Dictation turned capture on, so it turns it off again.
  await expect(page.locator(PILL)).toHaveAttribute('data-vc-state', 'idle');
});

test('ACC-STATUS-35-VISIBLE: the status button shows idle and running', async ({
  page,
  baseURL,
  dictation
}) => {
  await load(page, baseURL);
  await expect(page.locator(STATUS_BUTTON)).toBeVisible();

  await page.locator(STATUS_BUTTON).click();
  await expect.poll(() => dictation.received).toEqual([START]);
  await expect(page.locator(STATUS_BUTTON)).toBeVisible();
});

/**
 * The dividers between the microphone and the next shown control. One, whatever other controls
 * the audio extension draws; two when the divider of a hidden dictation button stays behind.
 */
function dividersAfterMic(page: IJupyterLabPageFixture): Promise<number> {
  return page.locator(MIC).evaluate(mic => {
    let count = 0;
    for (
      let node = mic.nextElementSibling;
      node;
      node = node.nextElementSibling
    ) {
      if (node.classList.contains('jp-Audio-divider')) {
        count++;
      } else if (node.getClientRects().length > 0) {
        break;
      }
    }
    return count;
  });
}

test('ACC-STATUS-36-DISABLED: with the dictation plugin disabled the pill holds no dictation button and no divider for it', async ({
  page,
  baseURL
}) => {
  await load(page, baseURL, PLUGIN);
  await expect(page.locator(`${PILL} [data-vc-control="play"]`)).toBeVisible();
  await expect(page.locator(STATUS_BUTTON)).toHaveCount(0);
  await expect(page.locator(`${PILL} .jp-Audio-slot`)).toBeHidden();
  expect(await dividersAfterMic(page)).toBe(1);
});

test('ACC-STATUS-38-SETTING: the option defaults to enabled; disabling it removes the button and its divider, enabling it brings them back', async ({
  page,
  baseURL
}) => {
  await load(page, baseURL);
  await expect(page.locator(STATUS_BUTTON)).toBeVisible();
  const dividers = await page.locator(DIVIDER).count();

  await setStatusButton(page, false);
  await expect(page.locator(STATUS_BUTTON)).toBeHidden();
  await expect(page.locator(DIVIDER)).toHaveCount(dividers - 1);
  expect(await dividersAfterMic(page)).toBe(1);

  await setStatusButton(page, true);
  await expect(page.locator(STATUS_BUTTON)).toBeVisible();
  await expect(page.locator(DIVIDER)).toHaveCount(dividers);
});

const TRANSPARENT = 'rgba(0, 0, 0, 0)';

/** The status button's computed background colour and box shadow. */
function paint(page: IJupyterLabPageFixture): Promise<string[]> {
  return page.locator(STATUS_BUTTON).evaluate(button => {
    const style = getComputedStyle(button);
    return [style.backgroundColor, style.boxShadow];
  });
}

/** The path data of the status button's icon. */
function pathData(page: IJupyterLabPageFixture): Promise<string[]> {
  return page
    .locator(`${STATUS_BUTTON} svg path`)
    .evaluateAll(paths => paths.map(path => path.getAttribute('d') ?? ''));
}

/** The computed stroke of the status button's waveform: the colour it is drawn in. */
function waveformColour(page: IJupyterLabPageFixture): Promise<string> {
  return page
    .locator(`${STATUS_BUTTON} svg path`)
    .evaluate(path => getComputedStyle(path).stroke);
}

test('ACC-STATUS-61-FLAT: the status button paints no background idle, hovered, pressed or running', async ({
  page,
  baseURL,
  dictation
}) => {
  await load(page, baseURL);
  expect(await paint(page)).toEqual([TRANSPARENT, 'none']);
  await page.locator(STATUS_BUTTON).hover();
  expect(await paint(page)).toEqual([TRANSPARENT, 'none']);
  await page.mouse.down();
  expect(await paint(page)).toEqual([TRANSPARENT, 'none']);
  await page.mouse.up();

  await expect.poll(() => dictation.received).toEqual([START]);
  await expect(page.locator(STATUS_BUTTON)).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  expect(await paint(page)).toEqual([TRANSPARENT, 'none']);
  await page.mouse.move(0, 0);
  expect(await paint(page)).toEqual([TRANSPARENT, 'none']);
});

test('ACC-STATUS-64-GLYPH: the status button shows the three-bar waveform idle and running', async ({
  page,
  baseURL,
  dictation
}) => {
  await load(page, baseURL);
  expect(await pathData(page)).toEqual([WAVEFORM_PATH]);

  await page.locator(STATUS_BUTTON).click();
  await expect.poll(() => dictation.received).toEqual([START]);
  await expect(page.locator(STATUS_BUTTON)).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  expect(await pathData(page)).toEqual([WAVEFORM_PATH]);
});

test('ACC-STATUS-65-MICCOLOUR: while dictation runs the waveform is the active microphone colour, and the idle glyph colour after the stop', async ({
  page,
  baseURL,
  dictation
}) => {
  await load(page, baseURL);
  const idle = await waveformColour(page);

  await page.locator(STATUS_BUTTON).click();
  await expect.poll(() => dictation.received).toEqual([START]);
  await expect(page.locator(PILL)).toHaveAttribute(
    'data-vc-state',
    'streaming'
  );
  const mic = await page
    .locator(`${MIC} svg path`)
    .first()
    .evaluate(path => getComputedStyle(path).fill);
  expect(mic).not.toBe(idle);
  await expect.poll(() => waveformColour(page)).toBe(mic);

  await page.locator(STATUS_BUTTON).click();
  await expect
    .poll(() => dictation.received)
    .toEqual([START, { type: 'stop' }]);
  await expect.poll(() => waveformColour(page)).toBe(idle);
});

/** Writes, or reads with no `value`, the model of the dictation settings. */
function modelSetting(
  page: IJupyterLabPageFixture,
  value?: string
): Promise<string> {
  return page.evaluate(
    async ({ plugin, value }) => {
      const registry = await (window as any).galata.getPlugin(
        '@jupyterlab/apputils-extension:settings'
      );
      if (value) {
        await registry.set(plugin, 'model', value);
      }
      return (await registry.get(plugin, 'model')).user;
    },
    { plugin: PLUGIN, value }
  );
}

test('ACC-STATUS-68-CARD: the gear panel holds the Transcription card with both models and English; choosing a model writes the setting, and the next start uses it', async ({
  page,
  baseURL,
  dictation
}) => {
  await listSecondModel(page, dictation);
  await load(page, baseURL);
  await page.locator(GEAR).click();
  const card = page.locator(CARD);
  const model = (id: string) => card.locator(`input[value="${id}"]`);

  // The Transcription card is a tile of the audio panel's cards board (ACC-CTRL-101):
  // between the Status bar card and the Panel cards empty card.
  await expect(
    page.locator(`${PANEL} .jp-AudioSettings-cardHeader`)
  ).toHaveText([
    'Audio system',
    'Capture',
    'Status bar',
    'Transcription',
    'Voice generation',
    'Panel cards'
  ]);
  await expect(card.locator('.jp-Dictation-modelName')).toHaveText([
    'Underdog Bark 3.0 Clean (ONNX)',
    'NVIDIA Nemotron Speech Streaming EN 0.6B (int8 ONNX, 560 ms)',
    'Second Test Model'
  ]);
  await expect(card.locator('.jp-Dictation-modelFacts')).toHaveText([
    'CC BY 4.0 · 243.2 MB',
    'NVIDIA Open Model License · 661.9 MB',
    'MIT · 1.0 MB'
  ]);
  await expect(model('bark-3.0-clean')).toBeChecked();
  await expect(page.locator(OPTION)).toHaveText(['English']);
  await expect(page.locator(LANGUAGE)).toHaveValue('en');
  // The licence and size stand under the model name, right of its radio button.
  const name = (await card
    .locator('.jp-Dictation-modelName')
    .first()
    .boundingBox())!;
  const facts = (await card
    .locator('.jp-Dictation-modelFacts')
    .first()
    .boundingBox())!;
  const radio = (await model('bark-3.0-clean').boundingBox())!;
  expect(facts.y).toBeGreaterThanOrEqual(name.y + name.height);
  expect(facts.x).toBeCloseTo(name.x, 0);
  expect(radio.x + radio.width).toBeLessThanOrEqual(name.x);

  await model('second-model').check();
  await expect.poll(() => modelSetting(page)).toBe('second-model');
  // A choice is a click inside the panel, which stays open.
  await expect(card).toBeVisible();

  // A change made elsewhere shows in the open card.
  await modelSetting(page, 'bark-3.0-clean');
  await expect(model('bark-3.0-clean')).toBeChecked();
  await expect(model('second-model')).not.toBeChecked();

  await model('second-model').check();
  await expect.poll(() => modelSetting(page)).toBe('second-model');
  await page.locator(STATUS_BUTTON).click();
  await expect
    .poll(() => dictation.received)
    .toEqual([{ ...START, model: 'second-model' }]);
});

/** Reads the user value of a dictation setting. */
function userSetting(
  page: IJupyterLabPageFixture,
  key: string
): Promise<unknown> {
  return page.evaluate(
    async ({ plugin, key }) => {
      const registry = await (window as any).galata.getPlugin(
        '@jupyterlab/apputils-extension:settings'
      );
      return (await registry.get(plugin, key)).user;
    },
    { plugin: PLUGIN, key }
  );
}

/** Reads the user terminal finishing phrases of the dictation settings. */
function phraseSetting(page: IJupyterLabPageFixture): Promise<string[]> {
  return userSetting(page, 'terminalFinishPhrases') as Promise<string[]>;
}

// The Phrase fields of the Transcription card, one per finishing phrase (ACC-TEXT-248).
const PHRASES = 'input[data-setting="terminalFinishPhrases"]';

/** Writes a dictation setting through the settings registry. */
function saveSetting(
  page: IJupyterLabPageFixture,
  key: string,
  value: unknown
): Promise<void> {
  return page.evaluate(
    async ({ plugin, key, value }) => {
      const registry = await (window as any).galata.getPlugin(
        '@jupyterlab/apputils-extension:settings'
      );
      await registry.set(plugin, key, value);
    },
    { plugin: PLUGIN, key, value }
  );
}

test('ACC-TEXT-238-FINISH-CARD: the Transcription card shows the Phrase field in the Send transcription for execution section, empty by default; a phrase is saved, shown when the panel reopens, and cleared', async ({
  page,
  baseURL
}) => {
  await load(page, baseURL);
  await page.locator(GEAR).click();
  const card = page.locator(CARD);
  const phrase = card.locator(PHRASES);
  await expect(phrase).toBeVisible();
  await expect(phrase).toHaveAttribute('type', 'text');
  await expect(phrase).toHaveAttribute('placeholder', 'please execute command');
  await expect(
    card.getByText('Send transcription for execution', { exact: true })
  ).toBeVisible();
  await expect(
    card.getByText(
      'Say this phrase last when dictating into a terminal to run the command. The phrase is not typed.',
      { exact: true }
    )
  ).toBeVisible();
  await expect(
    card.locator('.jp-Dictation-finishRow').first().locator('label')
  ).toHaveText('Phrase');
  await expect(phrase).toHaveValue('');

  // Leaving the field commits the phrase.
  await phrase.fill('please execute command');
  await phrase.blur();
  await expect
    .poll(() => phraseSetting(page))
    .toEqual(['please execute command']);
  await expect(phrase).toHaveValue('please execute command');

  // Reopening the panel shows the saved phrase in the field.
  await page.reload();
  await expect(page.locator(MIC)).toBeVisible();
  await page.locator(GEAR).click();
  const reopened = page.locator(`${CARD} ${PHRASES}`);
  await expect(reopened).toHaveValue('please execute command');

  // Clearing the field saves no phrase; the empty field stays.
  await reopened.fill('');
  await reopened.blur();
  await expect.poll(() => phraseSetting(page)).toEqual([]);
  await expect(reopened).toHaveValue('');
});

test('ACC-TEXT-248-FINISH-MULTI: Add phrase in the Transcription card adds a line under the saved phrase; a second phrase typed in it is saved beside the first and shown when the panel reopens', async ({
  page,
  baseURL
}) => {
  await load(page, baseURL);
  await saveSetting(page, 'terminalFinishPhrases', ['please execute command']);
  await page.locator(GEAR).click();
  const card = page.locator(CARD);
  const phrases = card.locator(PHRASES);
  const add = card.locator('button.jp-Dictation-phraseAdd');
  /** The values of the Phrase fields, in order. */
  const values = (fields = phrases) =>
    fields.evaluateAll(nodes =>
      nodes.map(node => (node as HTMLInputElement).value)
    );
  try {
    await expect(phrases).toHaveCount(1);
    await expect(phrases).toHaveValue('please execute command');
    await expect(add).toHaveText('Add phrase');

    await add.click();
    await expect(phrases).toHaveCount(2);
    await expect(phrases.nth(1)).toBeFocused();
    await expect(phrases.nth(1)).toHaveValue('');
    // The empty line saves nothing.
    expect(await phraseSetting(page)).toEqual(['please execute command']);

    await phrases.nth(1).fill('run it');
    await phrases.nth(1).blur();
    await expect
      .poll(() => phraseSetting(page))
      .toEqual(['please execute command', 'run it']);
    expect(await values()).toEqual(['please execute command', 'run it']);

    // The second line sits under the first at its width, and Add phrase under both.
    const first = (await phrases.nth(0).boundingBox())!;
    const second = (await phrases.nth(1).boundingBox())!;
    const button = (await add.boundingBox())!;
    expect(second.y).toBeGreaterThanOrEqual(first.y + first.height);
    expect(second.x).toBeCloseTo(first.x, 0);
    expect(second.width).toBeCloseTo(first.width, 0);
    expect(second.height).toBeCloseTo(26, 0);
    expect(button.y).toBeGreaterThanOrEqual(second.y + second.height);

    await page.reload();
    await expect(page.locator(MIC)).toBeVisible();
    await page.locator(GEAR).click();
    const reopened = page.locator(`${CARD} ${PHRASES}`);
    await expect(reopened).toHaveCount(2);
    expect(await values(reopened)).toEqual([
      'please execute command',
      'run it'
    ]);
  } finally {
    await saveSetting(page, 'terminalFinishPhrases', []);
  }
});

test('ACC-TEXT-250-FINISH-DELETE: each phrase line has a delete button beside it; with two phrases added, deleting the first saves only the second', async ({
  page,
  baseURL
}) => {
  await load(page, baseURL);
  await saveSetting(page, 'terminalFinishPhrases', []);
  await page.locator(GEAR).click();
  const card = page.locator(CARD);
  const phrases = card.locator(PHRASES);
  const remove = card.locator('button.jp-Dictation-phraseDelete');
  try {
    await phrases.nth(0).fill('please execute command');
    await phrases.nth(0).blur();
    await expect
      .poll(() => phraseSetting(page))
      .toEqual(['please execute command']);
    await card.locator('button.jp-Dictation-phraseAdd').click();
    await phrases.nth(1).fill('run it');
    await phrases.nth(1).blur();
    await expect
      .poll(() => phraseSetting(page))
      .toEqual(['please execute command', 'run it']);
    await expect(remove).toHaveCount(2);
    await expect(remove.nth(0)).toHaveAttribute('aria-label', 'Delete phrase');

    // The delete button sits right of its field, on the field's line.
    const field = (await phrases.nth(0).boundingBox())!;
    const button = (await remove.nth(0).boundingBox())!;
    expect(button.x).toBeGreaterThanOrEqual(field.x + field.width);
    expect(button.y + button.height / 2).toBeCloseTo(
      field.y + field.height / 2,
      0
    );

    await remove.nth(0).click();
    await expect.poll(() => phraseSetting(page)).toEqual(['run it']);
    await expect(phrases).toHaveCount(1);
    await expect(phrases).toHaveValue('run it');
    await expect(remove).toHaveCount(1);
  } finally {
    await saveSetting(page, 'terminalFinishPhrases', []);
  }
});

test('ACC-TEXT-239-FINISH-KEY: the Key to send dropdown lists Enter, Shift+Enter, Ctrl+Enter and Cmd+Enter, starts at enter, and a choice is saved and shown when the panel reopens', async ({
  page,
  baseURL
}) => {
  await load(page, baseURL);
  await page.locator(GEAR).click();
  const card = page.locator(CARD);
  const select = card.locator('select[data-setting="terminalFinishKey"]');
  try {
    await expect(select).toBeVisible();
    await expect(select.locator('option')).toHaveText([
      'Enter',
      'Shift+Enter',
      'Ctrl+Enter',
      'Cmd+Enter'
    ]);
    await expect(select).toHaveValue('enter');
    await expect(
      card.locator('.jp-Dictation-finishRow').nth(1).locator('label')
    ).toHaveText('Key to send');

    await select.selectOption('shift+enter');
    await expect
      .poll(() => userSetting(page, 'terminalFinishKey'))
      .toBe('shift+enter');

    await page.reload();
    await expect(page.locator(MIC)).toBeVisible();
    await page.locator(GEAR).click();
    const reopened = page.locator(
      `${CARD} select[data-setting="terminalFinishKey"]`
    );
    await expect(reopened).toHaveValue('shift+enter');

    // Restore the default key for the tests after this one.
    await reopened.selectOption('enter');
    await expect
      .poll(() => userSetting(page, 'terminalFinishKey'))
      .toBe('enter');
  } finally {
    await saveSetting(page, 'terminalFinishKey', 'enter');
    await saveSetting(page, 'terminalFinishPhrases', []);
  }
});

test('ACC-TEXT-251-KEY-RECORD: Ctrl+J recorded with Record key in the card is listed, and the phrase sends what the terminal receives for it, a line feed that runs the command', async ({
  page,
  baseURL,
  tmpPath,
  dictation
}) => {
  await load(page, baseURL);
  await saveSetting(page, 'terminalFinishPhrases', ['please execute command']);
  await saveSetting(page, 'terminalFinishContinue', false);
  try {
    await page.locator(GEAR).click();
    const card = page.locator(CARD);
    await card.locator('button.jp-Dictation-keyRecord').click();
    await page.keyboard.press('Control+j');
    const select = card.locator('select[data-setting="terminalFinishKey"]');
    await expect(select).toHaveValue('ctrl+j');
    await expect(select.locator('option:checked')).toHaveText('Ctrl+J');
    await expect
      .poll(() => userSetting(page, 'terminalFinishKey'))
      .toBe('ctrl+j');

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
    await page.evaluate(() => {
      const session = (window as any).jupyterapp.shell.currentWidget.content
        .session;
      const send = session.send.bind(session);
      (window as any).__dictationStdin = [];
      session.send = (message: any) => {
        if (message?.type === 'stdin') {
          (window as any).__dictationStdin.push(message.content[0]);
        }
        return send(message);
      };
    });

    // Started through the command registry, so the terminal keeps the focus.
    await page.evaluate(() =>
      (window as any).jupyterapp.commands.execute('dictation:toggle')
    );
    await expect.poll(() => dictation.received).toEqual([START]);
    const command = 'touch recorded.txt';
    dictation.send({ type: 'text', text: command });
    dictation.send({ type: 'text', text: ' Please execute command.' });
    dictation.send({ type: 'draft', text: '' });
    await expect
      .poll(() => dictation.received)
      .toEqual([START, { type: 'stop' }]);
    // xterm.js makes a line feed of Ctrl+J, which the shell takes as Enter.
    await expect
      .poll(() =>
        page.evaluate(() => (window as any).__dictationStdin as string[])
      )
      .toEqual([command, '\n']);
    await expect
      .poll(() => page.contents.fileExists(`${tmpPath}/recorded.txt`), {
        timeout: 30000
      })
      .toBe(true);
  } finally {
    await saveSetting(page, 'terminalFinishPhrases', []);
    await saveSetting(page, 'terminalFinishKey', 'enter');
    await saveSetting(page, 'terminalFinishContinue', true);
  }
});

test('ACC-TEXT-253-CTRLC-REFUSE: Ctrl+C pressed after Record key is not saved; the key list keeps the previous key and an error says why', async ({
  page,
  baseURL
}) => {
  await load(page, baseURL);
  await saveSetting(page, 'terminalFinishKey', 'shift+enter');
  try {
    await page.locator(GEAR).click();
    const card = page.locator(CARD);
    const select = card.locator('select[data-setting="terminalFinishKey"]');
    await expect(select).toHaveValue('shift+enter');
    await card.locator('button.jp-Dictation-keyRecord').click();
    await page.keyboard.press('Control+c');
    await expect
      .poll(async () =>
        (await page.notifications)
          .filter(notification => notification.type === 'error')
          .map(notification => notification.message)
      )
      .toContain(
        'Ctrl+C cannot be the terminal finishing key because it stops the running command.'
      );
    await expect(select.locator('option')).toHaveText([
      'Enter',
      'Shift+Enter',
      'Ctrl+Enter',
      'Cmd+Enter'
    ]);
    await expect(select).toHaveValue('shift+enter');
    expect(await userSetting(page, 'terminalFinishKey')).toBe('shift+enter');
  } finally {
    await saveSetting(page, 'terminalFinishKey', 'enter');
  }
});

test('ACC-TEXT-240-FINISH-TOGGLE: the enable switch is on by default; clicking it saves false, the reopened panel shows it off, and clicking it back saves true', async ({
  page,
  baseURL
}) => {
  await load(page, baseURL);
  await page.locator(GEAR).click();
  const card = page.locator(CARD);
  const toggle = card.locator(
    'button[role="switch"].jp-Dictation-finishSwitch'
  );
  try {
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute(
      'aria-label',
      'Enable send transcription for execution'
    );
    await expect(toggle).toHaveAttribute('aria-checked', 'true');

    await toggle.click();
    await expect
      .poll(() => userSetting(page, 'terminalFinishEnabled'))
      .toBe(false);
    await expect(toggle).toHaveAttribute('aria-checked', 'false');

    await page.reload();
    await expect(page.locator(MIC)).toBeVisible();
    await page.locator(GEAR).click();
    const reopened = page.locator(
      `${CARD} button[role="switch"].jp-Dictation-finishSwitch`
    );
    await expect(reopened).toHaveAttribute('aria-checked', 'false');

    await reopened.click();
    await expect
      .poll(() => userSetting(page, 'terminalFinishEnabled'))
      .toBe(true);
    await expect(reopened).toHaveAttribute('aria-checked', 'true');
  } finally {
    await saveSetting(page, 'terminalFinishEnabled', true);
    await saveSetting(page, 'terminalFinishPhrases', []);
  }
});

test('ACC-TEXT-241-FINISH-HELP: the card shows the section title and description, labels and controls carry the tooltip title text, labels are associated with controls, and the controls stay inside the card bounds', async ({
  page,
  baseURL
}) => {
  await load(page, baseURL);
  await page.locator(GEAR).click();
  const card = page.locator(CARD);
  await expect(
    card.getByText('Send transcription for execution', { exact: true })
  ).toBeVisible();
  await expect(
    card.getByText(
      'Say this phrase last when dictating into a terminal to run the command. The phrase is not typed.',
      { exact: true }
    )
  ).toBeVisible();

  const phraseTip =
    'The last words you say when dictating into a terminal. The phrase is not typed.';
  const keyTip =
    'Written into the terminal after the command. Enter runs it; Shift+Enter sends a line feed; Ctrl+Enter and Cmd+Enter send Enter.';
  const switchTip =
    'Turn the finishing phrase on or off. Off keeps the phrase saved and types it as ordinary text.';
  const continueTip =
    'When on, dictation continues after the finishing phrase runs the command. Off finishes dictation.';

  const phraseLabel = card
    .locator('.jp-Dictation-finishRow')
    .nth(0)
    .locator('label');
  await expect(phraseLabel).toHaveText('Phrase');
  await expect(phraseLabel).toHaveAttribute('title', phraseTip);
  const phrase = card.locator(PHRASES).first();
  await expect(phrase).toHaveAttribute('title', phraseTip);

  const keyLabel = card
    .locator('.jp-Dictation-finishRow')
    .nth(1)
    .locator('label');
  await expect(keyLabel).toHaveText('Key to send');
  await expect(keyLabel).toHaveAttribute('title', keyTip);
  const key = card.locator('select[data-setting="terminalFinishKey"]');
  await expect(key).toHaveAttribute('title', keyTip);

  const toggle = card.locator(
    'button[role="switch"].jp-Dictation-finishSwitch'
  );
  await expect(toggle).toHaveAttribute('title', switchTip);

  const continueLabel = card
    .locator('.jp-Dictation-finishRow')
    .nth(2)
    .locator('label');
  await expect(continueLabel).toHaveText('Continue after phrase');
  await expect(continueLabel).toHaveAttribute('title', continueTip);
  const continueToggle = card.locator(
    'button[data-setting="terminalFinishContinue"]'
  );
  await expect(continueToggle).toHaveAttribute('title', continueTip);
  await expect(continueToggle).toHaveAttribute(
    'aria-label',
    'Continue transcription after the finishing phrase'
  );

  expect(
    await phrase.evaluate(
      node => (node as HTMLInputElement).labels?.[0]?.textContent
    )
  ).toBe('Phrase');
  expect(
    await key.evaluate(
      node => (node as HTMLSelectElement).labels?.[0]?.textContent
    )
  ).toBe('Key to send');
  expect(
    await continueToggle.evaluate(
      node => (node as HTMLButtonElement).labels?.[0]?.textContent
    )
  ).toBe('Continue after phrase');
  expect(
    await card
      .locator('.jp-Dictation-finish label')
      .evaluateAll(labels => labels.map(label => label.children.length))
  ).toEqual([0, 0, 0]);

  const cardBox = (await card.boundingBox())!;
  for (const control of [phrase, key, toggle, continueToggle]) {
    const box = (await control.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(cardBox.x - 0.5);
    expect(box.x + box.width).toBeLessThanOrEqual(
      cardBox.x + cardBox.width + 0.5
    );
    expect(box.y).toBeGreaterThanOrEqual(cardBox.y - 0.5);
    expect(box.y + box.height).toBeLessThanOrEqual(
      cardBox.y + cardBox.height + 0.5
    );
  }
});

test('ACC-TEXT-243-FINISH-CONTINUE: the continue switch is on by default; clicking it saves false, the reopened panel shows it off, and clicking it back saves true', async ({
  page,
  baseURL
}) => {
  await load(page, baseURL);
  await page.locator(GEAR).click();
  const card = page.locator(CARD);
  const toggle = card.locator('button[data-setting="terminalFinishContinue"]');
  try {
    await expect(toggle).toBeVisible();
    await expect(
      card.locator('.jp-Dictation-finishRow').nth(2).locator('label')
    ).toHaveText('Continue after phrase');
    await expect(toggle).toHaveAttribute('role', 'switch');
    await expect(toggle).toHaveAttribute(
      'aria-label',
      'Continue transcription after the finishing phrase'
    );
    await expect(toggle).toHaveAttribute('aria-checked', 'true');

    await toggle.click();
    await expect
      .poll(() => userSetting(page, 'terminalFinishContinue'))
      .toBe(false);
    await expect(toggle).toHaveAttribute('aria-checked', 'false');

    await page.reload();
    await expect(page.locator(MIC)).toBeVisible();
    await page.locator(GEAR).click();
    const reopened = page.locator(
      `${CARD} button[data-setting="terminalFinishContinue"]`
    );
    await expect(reopened).toHaveAttribute('aria-checked', 'false');

    await reopened.click();
    await expect
      .poll(() => userSetting(page, 'terminalFinishContinue'))
      .toBe(true);
    await expect(reopened).toHaveAttribute('aria-checked', 'true');
  } finally {
    await saveSetting(page, 'terminalFinishContinue', true);
    await saveSetting(page, 'terminalFinishPhrases', []);
  }
});

test('ACC-TEXT-244-FINISH-DISABLED: with the enable switch on the Phrase field, Key to send select and continue switch are enabled; switching it off disables them while the switch stays enabled, and switching it back on enables them', async ({
  page,
  baseURL
}) => {
  await load(page, baseURL);
  await saveSetting(page, 'terminalFinishPhrases', []);
  await saveSetting(page, 'terminalFinishEnabled', true);
  await page.locator(GEAR).click();
  const card = page.locator(CARD);
  const phrase = card.locator(PHRASES);
  const add = card.locator('button.jp-Dictation-phraseAdd');
  const toggle = card.locator(
    'button[role="switch"].jp-Dictation-finishSwitch'
  );
  const key = card.locator('select[data-setting="terminalFinishKey"]');
  const cont = card.locator('button[data-setting="terminalFinishContinue"]');
  try {
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await expect(phrase).toBeEnabled();
    await expect(add).toBeEnabled();
    await expect(key).toBeEnabled();
    await expect(cont).toBeEnabled();

    await toggle.click();
    await expect
      .poll(() => userSetting(page, 'terminalFinishEnabled'))
      .toBe(false);
    await expect(toggle).toBeEnabled();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect(phrase).toBeDisabled();
    await expect(add).toBeDisabled();
    await expect(key).toBeDisabled();
    await expect(cont).toBeDisabled();
    await expect(
      card.locator('.jp-Dictation-finishRow.jp-Dictation-finishRowDisabled')
    ).toHaveCount(3);

    await toggle.click();
    await expect
      .poll(() => userSetting(page, 'terminalFinishEnabled'))
      .toBe(true);
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await expect(phrase).toBeEnabled();
    await expect(add).toBeEnabled();
    await expect(key).toBeEnabled();
    await expect(cont).toBeEnabled();
    await expect(
      card.locator('.jp-Dictation-finishRow.jp-Dictation-finishRowDisabled')
    ).toHaveCount(0);
  } finally {
    await saveSetting(page, 'terminalFinishEnabled', true);
    await saveSetting(page, 'terminalFinishPhrases', []);
  }
});

test('ACC-STATUS-86-LANGUAGE-DROPDOWN DEF-STATUS-7-DROPDOWN-LIST: the Language control is a native dropdown inside the panel and clear of the gear, with room below it for its list; the list opens and closes, its options are readable in both themes, and a pointer choice saves without closing the panel', async ({
  page,
  baseURL,
  dictation
}) => {
  await listSecondLanguage(page, dictation);
  await load(page, baseURL);
  await page.locator(GEAR).click();
  const select = page.locator(LANGUAGE);
  const options = page.locator(OPTION);
  await expect(select).toBeVisible();
  await settle(page);
  // This case sees the control, its options, whether the list is open and the colours the
  // browser draws the options in. It cannot see the open list's box: the browser draws the
  // list of a native select outside the page, below the control where the window has room.
  // A dropdown: one row, one choice.
  expect(
    await select.evaluate((node: HTMLSelectElement) => [
      node.multiple,
      node.size
    ])
  ).toEqual([false, 0]);
  await expect(options).toHaveText(['English', 'Polish']);
  await expect(select).toHaveValue('en');
  expect(await listOpen(page)).toBe(false);

  const control = (await select.boundingBox())!;
  const gear = (await page.locator(GEAR).boundingBox())!;
  const panel = (await page.locator(PANEL).boundingBox())!;
  const viewport = page.viewportSize()!;
  const bottom = control.y + control.height;
  // Fully inside the panel and the screen, and above the gear under the panel.
  expect(control.x).toBeGreaterThanOrEqual(panel.x);
  expect(control.y).toBeGreaterThanOrEqual(panel.y);
  expect(control.x + control.width).toBeLessThanOrEqual(panel.x + panel.width);
  expect(bottom).toBeLessThanOrEqual(panel.y + panel.height);
  expect(control.x + control.width).toBeLessThanOrEqual(viewport.width);
  expect(bottom).toBeLessThanOrEqual(gear.y);
  // Room inside the panel below the control for the whole list, one control height a row
  // (an estimate of the browser's row): the list opens there, clear of the gear.
  expect(panel.y + panel.height - bottom).toBeGreaterThanOrEqual(
    (await options.count()) * control.height
  );

  // A click opens the list; Escape closes it alone, saves nothing (the user's settings hold
  // no language, English is the schema's default), and the panel stays.
  await select.click();
  await expect.poll(() => listOpen(page)).toBe(true);
  await page.keyboard.press('Escape');
  await expect.poll(() => listOpen(page)).toBe(false);
  await expect(page.locator(PANEL)).toBeVisible();
  expect(await languageSetting(page)).toBeUndefined();
  await expect(select).toHaveValue('en');

  // The list follows the theme in both: the options' text against their background, and
  // the select's colour scheme, in which the browser draws the rest of the list.
  let now = await listColours(page);
  expect(contrast(now.background, now.text)).toBeGreaterThanOrEqual(4.5);
  expect(now.scheme).toBe('light');
  await page.theme.setDarkTheme();
  await settle(page);
  now = await listColours(page);
  expect(contrast(now.background, now.text)).toBeGreaterThanOrEqual(4.5);
  expect(now.scheme).toBe('dark');
  await expect(page.locator(PANEL)).toBeVisible();

  // A pointer choice in the browser's list, made here with selectOption, which changes the
  // selection and fires change as the browser does: it saves the setting, and the panel
  // stays open.
  await select.selectOption('pl');
  await expect.poll(() => languageSetting(page)).toBe('pl');
  await expect(select).toHaveValue('pl');
  await expect(page.locator(PANEL)).toBeVisible();
  expect(await listOpen(page)).toBe(false);
});

test('DEF-STATUS-7-DROPDOWN-KEY: the Language list opens by keyboard, Escape closes the list alone, the arrows move the choice and Enter saves it', async ({
  page,
  baseURL,
  dictation
}) => {
  await listSecondLanguage(page, dictation);
  await load(page, baseURL);
  await page.locator(GEAR).click();
  const select = page.locator(LANGUAGE);
  await expect(select).toHaveValue('en');
  // This case sees the list open and close and the choice it saves; where the browser
  // draws the list is outside the page (ACC-STATUS-86-LANGUAGE-DROPDOWN).
  await select.focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => listOpen(page)).toBe(true);

  // Escape closes the open list, saves nothing (the user's settings hold no language) and
  // leaves the panel open.
  await page.keyboard.press('Escape');
  await expect.poll(() => listOpen(page)).toBe(false);
  await expect(page.locator(PANEL)).toBeVisible();
  await expect(select).toBeFocused();
  expect(await languageSetting(page)).toBeUndefined();
  await expect(select).toHaveValue('en');

  // Enter opens, ArrowDown moves to Polish, Enter saves it and closes the list.
  await page.keyboard.press('Enter');
  await expect.poll(() => listOpen(page)).toBe(true);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect.poll(() => languageSetting(page)).toBe('pl');
  await expect(select).toHaveValue('pl');
  await expect.poll(() => listOpen(page)).toBe(false);
  await expect(page.locator(PANEL)).toBeVisible();
});

test('DEF-STATUS-8-CARDSCROLL DEF-STATUS-8-CARDSCROLL-1: the panel body and the Language control draw no false overflow at 1280x900 or 1280x600, where the taller cards scroll by design, and opening the Language list moves neither the scroll position nor the control', async ({
  page,
  baseURL,
  dictation
}) => {
  // Bark with two languages: the card shows the Language control (ACC-STATUS-134).
  await listSecondLanguage(page, dictation);
  await page.setViewportSize({ width: 1280, height: 900 });
  await load(page, baseURL);
  await page.locator(GEAR).click();
  const panel = page.locator(PANEL);
  const body = page.locator(`${PANEL} .jp-AudioSettings-body`);
  const select = page.locator(LANGUAGE);
  await expect(select).toBeVisible();
  await expect(page.locator(`${PANEL} .jp-Dictation-voiceBody`)).toBeVisible();
  await settle(page);

  /**
   * The body's scroll box against the box its layout accounts for: the body's padding, the
   * direct children's heights and the space between them. A scroll container is never
   * shorter than its client height, so the accounted box is the larger of the two. Any
   * pixel beyond it is overflow no element gives the content - the DEF-STATUS-8 false
   * scrollbar.
   */
  const scroll = () =>
    body.evaluate(node => {
      const style = getComputedStyle(node);
      const children = Array.from(node.children) as HTMLElement[];
      const heights = children.reduce(
        (sum, child) => sum + child.offsetHeight,
        0
      );
      // Today the space is the footer's 16px top margin; read from the boxes so a CSS gap,
      // were the body grid or flex, is accounted the same way.
      const rowGap = children.slice(1).reduce((gap, child, index) => {
        const previous = children[index].getBoundingClientRect();
        return gap + child.getBoundingClientRect().top - previous.bottom;
      }, 0);
      return {
        overflowY: style.overflowY,
        clientHeight: node.clientHeight,
        scrollHeight: node.scrollHeight,
        scrollTop: node.scrollTop,
        contentHeight: Math.max(
          node.clientHeight,
          parseFloat(style.paddingTop) +
            heights +
            rowGap +
            parseFloat(style.paddingBottom)
        )
      };
    });

  /** The Language select's own box: DEF-STATUS-8 began as a line box overflowing it. */
  const selectBox = () =>
    select.evaluate(node => ({
      scrollHeight: node.scrollHeight,
      clientHeight: node.clientHeight
    }));

  // The guard (DEF-STATUS-8) is viewport-independent: the card height and the saved-profile
  // count may change, so no fixed content height is asserted. The Language control's line
  // box must stay inside the control, and the body's scroll extent must hold only the
  // layout content. At the tall viewport as at the short one the grown card scrolls; when
  // its content fits, scrollHeight is the client height alone.
  for (const height of [900, 600]) {
    await page.setViewportSize({ width: 1280, height });
    await settle(page);
    const box = await scroll();
    expect(box.overflowY).toBe('auto');
    const host = await selectBox();
    expect(host.scrollHeight).toBe(host.clientHeight);
    expect(Math.abs(box.scrollHeight - box.contentHeight)).toBeLessThanOrEqual(
      1
    );
    if (box.contentHeight > box.clientHeight) {
      expect(box.scrollHeight).toBeGreaterThan(box.clientHeight);
    }

    // The control lies inside the body's width. Bring it into view, centred, so the body
    // has room below it for the whole list, one control height a row (an estimate of the
    // browser's row): the browser opens the list below the control, not over the Model row
    // above it.
    await select.evaluate(node => node.scrollIntoView({ block: 'center' }));
    await settle(page);
    const control = (await select.boundingBox())!;
    const edge = (await body.boundingBox())!;
    expect(control.x).toBeGreaterThanOrEqual(edge.x);
    expect(control.y).toBeGreaterThanOrEqual(edge.y);
    expect(control.x + control.width).toBeLessThanOrEqual(
      edge.x + edge.width + 1
    );
    expect(control.y + control.height).toBeLessThanOrEqual(
      edge.y + edge.height
    );
    expect(
      edge.y + edge.height - (control.y + control.height)
    ).toBeGreaterThanOrEqual(
      (await page.locator(OPTION).count()) * control.height
    );

    // Opening the list, which the browser draws outside the page, changes neither the
    // body's scroll extent nor its scroll position, and does not move the control.
    const before = await scroll();
    await select.click();
    await expect.poll(() => listOpen(page)).toBe(true);
    await settle(page);
    const opened = await scroll();
    expect(opened.scrollHeight).toBe(before.scrollHeight);
    expect(opened.scrollTop).toBe(before.scrollTop);
    expect(await select.boundingBox()).toEqual(control);
    await page.keyboard.press('Escape');
    await expect.poll(() => listOpen(page)).toBe(false);
    await expect(panel).toBeVisible();
  }
});

test('ACC-MODEL-89-LANGFIT ACC-MODEL-90-AUTOLANG ACC-MODEL-91-LANGSWITCH: the card lists the languages of the chosen model, Auto only for the one that detects it; choosing a model without the saved language saves one it has, which the next start sends', async ({
  page,
  baseURL,
  dictation
}) => {
  await listStandIns(page, dictation);
  await load(page, baseURL);
  await page.locator(GEAR).click();
  const select = page.locator(LANGUAGE);
  const options = page.locator(OPTION);
  const choose = (id: string) =>
    page.locator(`${CARD} input[value="${id}"]`).check();
  await expect(options).toHaveText(['English']);
  // A model with one language hides the control, one with more shows it (ACC-STATUS-134).
  await expect(select).toBeHidden();

  await choose('hint');
  await expect(select).toBeVisible();
  await expect(options).toHaveText(['English', 'Polish']);
  await select.selectOption('pl');
  await expect.poll(() => languageSetting(page)).toBe('pl');

  await choose('bark-3.0-clean');
  await expect(select).toBeHidden();
  await expect(options).toHaveText(['English']);
  await expect.poll(() => languageSetting(page)).toBe('en');
  await expect(select).toHaveValue('en');
  await page.locator(STATUS_BUTTON).click();
  await expect.poll(() => dictation.received).toEqual([START]);
  await page.locator(STATUS_BUTTON).click();
  await expect
    .poll(() => dictation.received)
    .toEqual([START, { type: 'stop' }]);

  await choose('detect');
  await expect(options).toHaveText(['Auto', 'German', 'Polish']);
  await expect.poll(() => languageSetting(page)).toBe('auto');
  await expect(select).toHaveValue('auto');
  await page.locator(STATUS_BUTTON).click();
  await expect
    .poll(() => dictation.received)
    .toEqual([
      START,
      { type: 'stop' },
      { type: 'start', model: 'detect', language: 'auto', punctuation: true }
    ]);
});

const KEY = 'Control+Shift+Space';
const DIALOG = '.jp-Dialog';
const SECOND = 'Second Test Model';
const STATE = '.jp-Dictation-modelState';
const ACTION = '.jp-Dictation-modelAction';

test('ACC-STATUS-133-DOWNLOADED-LABEL ACC-STATUS-134-LANG-SELECT: with the shipped English-only models the card shows no Language control and each model reads Downloaded or Not downloaded, never On disk; the next start sends English', async ({
  page,
  baseURL,
  dictation
}) => {
  dictation.uninitialised.add('nemotron-streaming-en-0.6b');
  await load(page, baseURL);
  await page.locator(GEAR).click();
  const card = page.locator(CARD);
  await expect(card.locator(STATE)).toHaveText([
    'Downloaded',
    'Not downloaded'
  ]);
  await expect(card).not.toContainText('on disk', { ignoreCase: true });
  await expect(card.getByText('Language', { exact: true })).toBeHidden();
  await expect(page.locator(LANGUAGE)).toBeHidden();

  await page.locator(STATUS_BUTTON).click();
  await expect.poll(() => dictation.received).toEqual([START]);
});

test('ACC-STATUS-71-DOWNLOAD: a model not on disk has Download, which opens the initialisation dialog for it; the chosen model stays, and after the passed self-test the card shows the model on disk', async ({
  page,
  baseURL,
  dictation
}) => {
  await listSecondModel(page, dictation);
  await listSecondLanguage(page, dictation);
  dictation.uninitialised.add('second-model');
  await load(page, baseURL);
  // Bark has Polish here, the second model does not: an init names no language.
  await languageSetting(page, 'pl');
  await page.locator(GEAR).click();
  const card = page.locator(CARD);
  await expect(card.locator(STATE)).toHaveText([
    'Downloaded',
    'Downloaded',
    'Not downloaded'
  ]);
  await expect(card.locator(ACTION)).toHaveText(['Reset', 'Reset', 'Download']);
  // The state stands under the licence and size, in their column; its 20px button ends at
  // the card's measured content edge, inset by the model row's measured padding - not at a
  // fixed number.
  const facts = (await card
    .locator('.jp-Dictation-modelFacts')
    .last()
    .boundingBox())!;
  const state = (await card.locator(STATE).last().boundingBox())!;
  const button = (await card.locator(ACTION).last().boundingBox())!;
  const cardBox = (await card.boundingBox())!;
  const cardEdge = await card.evaluate(node => {
    const box = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    return (
      box.right -
      parseFloat(style.borderRightWidth) -
      parseFloat(style.paddingRight)
    );
  });
  const rowPadding = await card
    .locator('.jp-Dictation-model')
    .last()
    .evaluate(node => parseFloat(getComputedStyle(node).paddingRight));
  expect(state.y).toBeGreaterThanOrEqual(facts.y + facts.height);
  expect(state.x).toBeCloseTo(facts.x, 0);
  expect(button.x).toBeGreaterThanOrEqual(state.x + state.width);
  expect(button.height).toBeCloseTo(20, 0);
  expect(button.x).toBeGreaterThan(cardBox.x);
  expect(button.x + button.width).toBeCloseTo(cardEdge - rowPadding, 0);

  // Keyboard focus draws the design system's ring, not JupyterLab's 2px inset button ring.
  const download = card.getByRole('button', { name: `Download ${SECOND}` });
  await card.locator('input[value="second-model"]').press('Tab');
  await expect(download).toBeFocused();
  const brand = await page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement('span'));
    probe.style.color = 'var(--jp-brand-color1)';
    const colour = getComputedStyle(probe).color;
    probe.remove();
    return colour;
  });
  await expect(download).toHaveCSS('outline-width', '1px');
  await expect(download).toHaveCSS('outline-offset', '1px');
  await expect(download).toHaveCSS('outline-color', brand);

  await download.click();
  const dialog = page.locator(DIALOG);
  await expect(dialog.locator('.jp-Dialog-header')).toContainText(SECOND);
  await dialog
    .getByRole('button', { name: 'Accept licence and download', exact: true })
    .click();
  await expect
    .poll(() => dictation.received)
    .toEqual([{ type: 'init', model: 'second-model' }]);
  // The dialog is modal over the panel, which is a main-area tab and stays open.
  await expect(page.locator(PANEL)).toBeVisible();

  for (const step of ['download', 'load', 'selftest']) {
    dictation.send({ type: 'step', step, state: 'done', text: 'Heard.' });
  }
  dictation.uninitialised.delete('second-model');
  await expect(dialog.locator('.jp-Dictation-init-result')).toHaveText('Ready');
  // Download is no dictation start: the dialog ends with Close alone.
  await expect(
    dialog.getByRole('button', { name: 'Start dictation', exact: true })
  ).toBeHidden();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dialog).toHaveCount(0);

  await page.locator(GEAR).click();
  await expect(card.locator(STATE)).toHaveText([
    'Downloaded',
    'Downloaded',
    'Downloaded'
  ]);
  await expect(card.locator(ACTION)).toHaveText(['Reset', 'Reset', 'Reset']);
  // Bark is still the chosen model, and nothing started dictation.
  await expect(card.locator('input[value="bark-3.0-clean"]')).toBeChecked();
  expect(await modelSetting(page)).toBeUndefined();
  expect(dictation.received.map(frame => frame.type)).toEqual(['init']);
  expect(dictation.resets).toEqual([]);
});

test('ACC-STATUS-72-RESET: Reset is disabled for the model dictation runs with; Reset on a model on disk shows it as not on disk, and its next start opens the initialisation dialog at the licence step', async ({
  page,
  baseURL,
  dictation
}) => {
  await listSecondModel(page, dictation);
  await load(page, baseURL);
  await page.locator(GEAR).click();
  const card = page.locator(CARD);
  const reset = (name: string) =>
    card.getByRole('button', { name: `Reset ${name}`, exact: true });
  await expect(card.locator(ACTION)).toHaveText(['Reset', 'Reset', 'Reset']);
  await expect(reset('Underdog Bark 3.0 Clean (ONNX)')).toBeEnabled();

  // The dictation key, with the panel open: dictation runs with the chosen model, Bark.
  await page.keyboard.press(KEY);
  await expect.poll(() => dictation.received).toEqual([START]);
  await expect(reset('Underdog Bark 3.0 Clean (ONNX)')).toBeDisabled();
  await expect(reset(SECOND)).toBeEnabled();
  await page.keyboard.press(KEY);
  await expect
    .poll(() => dictation.received)
    .toEqual([START, { type: 'stop' }]);
  await expect(reset('Underdog Bark 3.0 Clean (ONNX)')).toBeEnabled();

  await reset(SECOND).click();
  await expect.poll(() => dictation.resets).toEqual(['second-model']);
  await expect(card.locator(STATE)).toHaveText([
    'Downloaded',
    'Downloaded',
    'Not downloaded'
  ]);
  await expect(card.locator(ACTION)).toHaveText(['Reset', 'Reset', 'Download']);

  // The next use of the reset model: its start opens the dialog at the licence step.
  await card.locator('input[value="second-model"]').check();
  await expect.poll(() => modelSetting(page)).toBe('second-model');
  await page.locator(STATUS_BUTTON).click();
  const dialog = page.locator(DIALOG);
  await expect(dialog.locator('.jp-Dialog-header')).toContainText(SECOND);
  await expect(
    dialog.getByRole('button', {
      name: 'Accept licence and download',
      exact: true
    })
  ).toBeVisible();
  expect(dictation.received).toEqual([START, { type: 'stop' }]);
});

test('ACC-CTRL-101-CARDS: with the dictation plugin disabled the gear panel holds the audio cards alone and no Transcription card', async ({
  page,
  baseURL
}) => {
  await load(page, baseURL, PLUGIN);
  await page.locator(GEAR).click();
  await expect(
    page.locator(`${PANEL} .jp-AudioSettings-cardHeader`)
  ).toHaveText(['Audio system', 'Capture', 'Status bar', 'Panel cards']);
  await expect(page.locator(CARD)).toHaveCount(0);
});
