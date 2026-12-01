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
const LANGUAGE = `${CARD} .jp-HTMLSelect select`;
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

test('ACC-STATUS-36-DISABLED: with the dictation plugin disabled the pill holds lamp, microphone, play and pause only', async ({
  page,
  baseURL
}) => {
  await load(page, baseURL, PLUGIN);
  await expect(page.locator(`${PILL} [data-vc-control="play"]`)).toBeVisible();
  await expect(page.locator(STATUS_BUTTON)).toHaveCount(0);
  await expect(page.locator(`${PILL} .jp-Audio-slot`)).toBeHidden();
  // One divider after the lamp, the microphone, pause and before the gear (audio 1.0.22).
  await expect(page.locator(DIVIDER)).toHaveCount(4);
});

test('ACC-STATUS-38-SETTING: the option defaults to enabled; disabling it removes the button and its divider, enabling it brings them back', async ({
  page,
  baseURL
}) => {
  await load(page, baseURL);
  await expect(page.locator(STATUS_BUTTON)).toBeVisible();
  await expect(page.locator(DIVIDER)).toHaveCount(5);

  await setStatusButton(page, false);
  await expect(page.locator(STATUS_BUTTON)).toBeHidden();
  await expect(page.locator(DIVIDER)).toHaveCount(4);

  await setStatusButton(page, true);
  await expect(page.locator(STATUS_BUTTON)).toBeVisible();
  await expect(page.locator(DIVIDER)).toHaveCount(5);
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

test('DEF-STATUS-8-CARDSCROLL: at a short viewport the panel holds the cards without scrolling, the Language control has room below it inside the panel for its list, and opening the list moves neither the control nor the scroll position', async ({
  page,
  baseURL
}) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await load(page, baseURL);
  await page.locator(GEAR).click();
  const panel = page.locator(PANEL);
  const body = page.locator(`${PANEL} .jp-AudioSettings-body`);
  const select = page.locator(LANGUAGE);
  await expect(select).toBeVisible();
  await settle(page);
  // The page head stays and the body scrolls the cards. A scroll container the cards fill:
  // scrollHeight above clientHeight is a scrollbar with nothing to scroll, which a
  // classic-scrollbar browser draws in full (the card overflowed by 2px before the fix,
  // DEF-STATUS-8)
  const scroll = () =>
    body.evaluate(node => ({
      overflowY: getComputedStyle(node).overflowY,
      clientHeight: node.clientHeight,
      scrollHeight: node.scrollHeight,
      scrollTop: node.scrollTop
    }));
  expect((await scroll()).overflowY).toBe('auto');
  let box = await scroll();
  expect(box.scrollHeight).toBe(box.clientHeight);

  // The control lies inside the panel's body with room below it for the whole list, one
  // control height a row (an estimate of the browser's row): the browser opens the list
  // there, below the control, not over the Model row above it.
  const control = (await select.boundingBox())!;
  const edge = (await body.boundingBox())!;
  expect(control.x).toBeGreaterThanOrEqual(edge.x);
  expect(control.y).toBeGreaterThanOrEqual(edge.y);
  expect(control.x + control.width).toBeLessThanOrEqual(
    edge.x + edge.width + 1
  );
  expect(
    edge.y + edge.height - (control.y + control.height)
  ).toBeGreaterThanOrEqual(
    (await page.locator(OPTION).count()) * control.height
  );

  // Opening the list, which the browser draws outside the page, moves neither the control
  // nor the panel's scroll position.
  await select.click();
  await expect.poll(() => listOpen(page)).toBe(true);
  await settle(page);
  box = await scroll();
  expect(box.scrollHeight).toBe(box.clientHeight);
  expect(box.scrollTop).toBe(0);
  expect(await select.boundingBox()).toEqual(control);
  await page.keyboard.press('Escape');
  await expect.poll(() => listOpen(page)).toBe(false);
  await expect(panel).toBeVisible();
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

  await choose('hint');
  await expect(options).toHaveText(['English', 'Polish']);
  await select.selectOption('pl');
  await expect.poll(() => languageSetting(page)).toBe('pl');

  await choose('bark-3.0-clean');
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
    'On disk',
    'On disk',
    'Not on disk'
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
    'On disk',
    'On disk',
    'On disk'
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
    'On disk',
    'On disk',
    'Not on disk'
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
