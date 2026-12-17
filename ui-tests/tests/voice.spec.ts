/**
 * The Voice generation card of the audio settings panel (ACC-VOICE-103 to 132). These specs
 * run the audio extension's real frontend, as statusbar.spec.ts does, and intercept every
 * voice endpoint, so no model downloads, no speech is generated and the player is never
 * called. The status, defaults, profiles, configure, speak and clips answers are the shapes
 * of routes.py and the voice package.
 */
import { IJupyterLabPageFixture } from '@jupyterlab/galata';

import type { Locator, Route } from '@playwright/test';

import path from 'path';

import { expect, test } from './fixtures';

const PANEL = '.jp-AudioSettings';
const CARD = `${PANEL} .jp-Dictation-voiceCard`;
const BOARD = `${PANEL} .jp-AudioSettings-board`;
const CARDS = `${PANEL} .jp-AudioSettings-cards`;
const GEAR = '.jp-Audio-pill [data-vc-control="gear"]';
const MIC = '.jp-Audio-pill [data-vc-control="mic"]';
const PROFILE_LIST = `${CARD} .jp-Dictation-profileList`;
const PROFILE_ROW = `${PROFILE_LIST} > .jp-Dictation-profileRow`;
const EDITOR = `${CARD} .jp-Dictation-profileEditor`;
const SOURCE = `${EDITOR} input[name="jp-dictation-profile-source"]`;
const WAV = path.join(__dirname, 'voice-clip.wav');

const SAMPLE = 'This is a sample of the selected voice.';
const NOTE = 'Picks the nearest library voice; it does not clone.';

// The published package sizes, as the runtime computes them from the file manifest.
const CORE_TOTAL = 615003543;
const ENHANCER_TOTAL = 56533356;
const REFENHANCER_TOTAL = 415482844;

const PLAY = `${CARD} .jp-Dictation-voicePlayRow .jp-Dictation-voicePlay`;

// The server path of the mocked upload, as voice/clips answers it (ACC-VOICE-168).
const UPLOADED = '/srv/voice/clips/clip-1/received.wav';

type Group = 'core' | 'enhancer' | 'refenhancer';

interface IGroup {
  files: number;
  count: number;
  bytes: number;
  total: number;
  state: string;
  usable: boolean;
  done: number;
  error: string | null;
}

interface IStatus {
  core: IGroup;
  enhancer: IGroup;
  refenhancer: IGroup;
  onnxruntime: string;
  licence_accepted: boolean;
  accepted_at: string | null;
  refenhancer_licence_accepted: boolean;
  refenhancer_accepted_at: string | null;
  enhance: boolean;
  usable: boolean;
  /** Each profile's voice preparation since the server started (ACC-VOICE-173). */
  preparation?: Record<
    string,
    { state: string; step: string | null; error: string | null }
  >;
}

interface IConfig {
  source?: string;
  preset?: string;
  clip?: string;
  candidate?: number;
  full?: boolean;
  description?: string;
  /** The style the speech is phrased in (ACC-VOICE-195). */
  style?: string;
  speed: number;
  pitch?: number;
  enhance: boolean;
  normalise?: boolean;
  ref_enhance?: boolean;
  default_profile?: string | null;
}

/** One model group in `state`, with `total` bytes in the package. */
const group = (state: string, total: number): IGroup => ({
  files: state === 'ready' ? 11 : 0,
  count: 11,
  bytes: state === 'ready' ? total : 0,
  total,
  state,
  usable: state === 'ready',
  done: 0,
  error: null
});

/** Every group ready and both licences accepted; Play is enabled and no poll runs. */
const ready = (): IStatus => ({
  core: group('ready', CORE_TOTAL),
  enhancer: group('ready', ENHANCER_TOTAL),
  refenhancer: group('ready', REFENHANCER_TOTAL),
  onnxruntime: '1.32.0',
  licence_accepted: true,
  accepted_at: null,
  refenhancer_licence_accepted: true,
  refenhancer_accepted_at: null,
  enhance: true,
  usable: true
});

/** Nothing downloaded and neither licence accepted yet. */
const absent = (): IStatus => ({
  ...ready(),
  licence_accepted: false,
  refenhancer_licence_accepted: false,
  usable: false,
  core: group('absent', CORE_TOTAL),
  enhancer: group('absent', ENHANCER_TOTAL),
  refenhancer: group('absent', REFENHANCER_TOTAL)
});

/** The core download running at 205 MB of 615 MB, 33 percent. */
const downloading = (): IStatus => ({
  ...ready(),
  usable: false,
  core: {
    files: 3,
    count: 11,
    bytes: 205001181,
    total: CORE_TOTAL,
    state: 'running',
    usable: false,
    done: 205001181,
    error: null
  }
});

/** The status the server computes on read: unconfigured with no voice, or a clip with no part (ACC-VOICE-150). */
const statusOf = (config: IConfig) =>
  !config.source ||
  (config.source === 'clone' && !config.full && config.candidate === undefined)
    ? 'unconfigured'
    : 'ready';

/**
 * The voice endpoints: status, defaults, profiles, profile rename and delete, configure, model
 * reset, speak and clips, with the answer of the card tests. Every call is recorded; none reaches
 * the server.
 */
class VoiceMock {
  status: IStatus = ready();
  defaults: IConfig = {
    source: 'predefined',
    preset: 'anna',
    speed: 1,
    enhance: true,
    normalise: true,
    default_profile: 'setrakian'
  };
  profiles: Record<string, IConfig> = {
    setrakian: {
      source: 'clone',
      clip: 'setrakian-clip',
      candidate: 1,
      speed: 1,
      enhance: true,
      normalise: true,
      ref_enhance: false
    },
    dijkstra: {
      source: 'clone',
      clip: 'dijkstra-clip',
      candidate: 2,
      speed: 1,
      enhance: true,
      normalise: true,
      ref_enhance: false
    },
    avasarala: {
      source: 'predefined',
      preset: 'alba',
      speed: 1.2,
      enhance: false,
      normalise: false
    }
  };
  readonly saved: IConfig[] = [];
  readonly profileSaves: Array<{ name: string; config: IConfig }> = [];
  readonly renames: Array<{ name: string; newName: string }> = [];
  readonly deletes: string[] = [];
  readonly configured: Array<Record<string, unknown>> = [];
  readonly resets: Group[] = [];
  readonly spoken: Array<Record<string, unknown>> = [];
  /** Each upload's answer by clip id, which GET clips/<clip_id> reads back. */
  readonly stored: Record<string, unknown> = {};
  clips = 0;
  /** A step a profile save starts preparing at, which runs until a test ends it; null starts none. */
  prepareStep: string | null = null;
  /** While set, a profile save waits for it, so a test can observe the pending save (ACC-VOICE-218). */
  hold: Promise<void> | null = null;

  /** The profile's voice preparation in the status the card polls. */
  prepare(
    name: string,
    state: string,
    step: string | null,
    error: string | null = null
  ): void {
    this.status = {
      ...this.status,
      preparation: {
        ...this.status.preparation,
        [name]: { state, step, error }
      }
    };
  }

  async attach(page: IJupyterLabPageFixture): Promise<void> {
    const base = '/jupyterlab-dictation-extension/voice/';
    // ServerConnection.makeRequest appends ?no_track_activity=1&<timestamp>, so the path alone
    // is matched, never the URL's query.
    const at = (path: string) => (url: URL) =>
      url.pathname === `${base}${path}`;
    await page.route(at('status'), route =>
      route.fulfill({ json: { voice: this.status, transcription: [] } })
    );
    await page.route(at('defaults'), async route => {
      if (route.request().method() === 'PUT') {
        const config = route.request().postDataJSON() as IConfig;
        this.saved.push(config);
        this.defaults = config;
        await route.fulfill({ json: config });
        return;
      }
      await route.fulfill({ json: this.defaults });
    });
    await page.route(at('profiles'), async route => {
      if (route.request().method() === 'POST') {
        if (this.hold) {
          await this.hold;
        }
        const { name, ...config } = route
          .request()
          .postDataJSON() as IConfig & {
          name: string;
        };
        this.profiles[name] = config;
        this.profileSaves.push({ name, config });
        if (this.prepareStep) {
          this.prepare(name, 'preparing', this.prepareStep);
        }
        await route.fulfill({
          json: { name, ...config, status: statusOf(config) }
        });
        return;
      }
      await route.fulfill({
        json: Object.fromEntries(
          Object.entries(this.profiles).map(([name, config]) => [
            name,
            { ...config, status: statusOf(config) }
          ])
        )
      });
    });
    await page.route(
      url => url.pathname.startsWith(`${base}profiles/`),
      async route => {
        const pathname = new URL(route.request().url()).pathname;
        const name = decodeURIComponent(
          pathname.slice(pathname.lastIndexOf('/') + 1)
        );
        if (route.request().method() === 'PUT') {
          // The server re-keys the profile in place and carries a default under its new
          // name (ACC-VOICE-219).
          const { name: newName } = route.request().postDataJSON() as {
            name: string;
          };
          const config = this.profiles[name];
          this.renames.push({ name, newName });
          this.profiles = Object.fromEntries(
            Object.entries(this.profiles).map(([key, value]) => [
              key === name ? newName : key,
              value
            ])
          );
          if (this.defaults.default_profile === name) {
            this.defaults.default_profile = newName;
          }
          await route.fulfill({
            json: { name: newName, ...config, status: statusOf(config) }
          });
          return;
        }
        this.deletes.push(name);
        const names = Object.keys(this.profiles);
        const index = names.indexOf(name);
        delete this.profiles[name];
        // A deleted default passes to the next profile, or the previous one (ACC-VOICE-166).
        if (this.defaults.default_profile === name) {
          const next = names[index + 1] ?? names[index - 1];
          if (next) {
            this.defaults.default_profile = next;
          } else {
            delete this.defaults.default_profile;
          }
        }
        await route.fulfill({ status: 204 });
      }
    );
    await page.route(at('configure'), async route => {
      const request = route.request().postDataJSON() as {
        model: Group;
        accept_licence: boolean;
      };
      this.configured.push(request);
      // An acceptance covers its own licensor only: VoiceFixer's the reference enhancer,
      // VelvetVoice's the core and the enhancer.
      const flag =
        request.model === 'refenhancer'
          ? 'refenhancer_licence_accepted'
          : 'licence_accepted';
      this.status = {
        ...this.status,
        [request.model]: ready()[request.model],
        [flag]: this.status[flag] || request.accept_licence
      };
      await route.fulfill({ status: 202, json: this.status });
    });
    // DELETE models/<group>: the group's files go, its licence acceptance stays.
    await page.route(
      url => url.pathname.startsWith(`${base}models/`),
      async route => {
        const pathname = new URL(route.request().url()).pathname;
        const name = pathname.slice(pathname.lastIndexOf('/') + 1) as Group;
        this.resets.push(name);
        this.status = {
          ...this.status,
          [name]: group('absent', this.status[name].total)
        };
        await route.fulfill({ status: 204 });
      }
    );
    await page.route(at('speak'), async route => {
      this.spoken.push(
        route.request().postDataJSON() as Record<string, unknown>
      );
      await route.fulfill({
        json: {
          path: '.jupyterlab-dictation-voice/outputs/test.wav',
          seconds: 1.2
        }
      });
    });
    await page.route(at('clips'), async route => {
      this.clips += 1;
      const answer = {
        clip_id: 'clip-1',
        duration: 6.4,
        candidates: [
          { index: 1, start: 0.25, end: 5.25 },
          { index: 2, start: 5.8, end: 10.8 },
          { index: 3, start: 11.2, end: 15.2 }
        ],
        path: UPLOADED
      };
      this.stored[answer.clip_id] = answer;
      await route.fulfill({ json: answer });
    });
    await page.route(
      url => url.pathname.startsWith(`${base}clips/`),
      async route => {
        const pathname = new URL(route.request().url()).pathname;
        const answer =
          this.stored[
            decodeURIComponent(pathname.slice(pathname.lastIndexOf('/') + 1))
          ];
        await route.fulfill(
          answer
            ? { json: answer }
            : { status: 404, json: { message: 'unknown voice clip' } }
        );
      }
    );
  }
}

/**
 * Loads the lab with the audio extension's real frontend on, opens the gear panel and waits
 * for the voice card's body. `galata-disabled` empty keeps the audio frontend on
 * (jupyter_server_test_config.py); the capture and speaker sockets are dropped. Without a
 * mock the card talks to the test server's own voice API.
 */
async function open(
  page: IJupyterLabPageFixture,
  baseURL: string | undefined,
  voice?: VoiceMock
): Promise<void> {
  await page
    .context()
    .addCookies([{ name: 'galata-disabled', value: '', url: baseURL }]);
  await page.routeWebSocket(/\/jupyterlab-audio-extension\//, () => undefined);
  await voice?.attach(page);
  await page.goto();
  await expect(page.locator(MIC)).toBeVisible();
  await page.locator(GEAR).click();
  await expect(page.locator(`${CARD} .jp-Dictation-voiceBody`)).toBeVisible();
}

/** The row of one model group. */
function row(page: IJupyterLabPageFixture, name: Group) {
  return page.locator(`${CARD} .jp-Dictation-voiceModel[data-group="${name}"]`);
}

test.use({ autoGoto: false });

test('ACC-VOICE-103-CARD: the voice card is a sibling of the cards in the Audio Settings board, spans the board width with its 12 px gap, and its model section holds three one-line rows', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const card = page.locator(CARD);
  await expect(card.locator('.jp-AudioSettings-cardHeader')).toHaveText(
    'Voice generation'
  );

  // The transcription card and the voice card are siblings inside the board's cards widget,
  // which display: contents lets the board lay out as its own grid items.
  const cards = page.locator(CARDS);
  await expect(cards.locator(':scope > .jp-Dictation-card')).toHaveCount(1);
  await expect(cards.locator(':scope > .jp-Dictation-voiceCard')).toHaveCount(
    1
  );
  const layout = await card.evaluate(el => {
    const parent = el.parentElement!;
    const board = parent.parentElement!;
    const style = getComputedStyle(el);
    return {
      parentDisplay: getComputedStyle(parent).display,
      columnStart: style.gridColumnStart,
      columnEnd: style.gridColumnEnd,
      rowGap: getComputedStyle(board).rowGap
    };
  });
  expect(layout).toEqual({
    parentDisplay: 'contents',
    columnStart: '1',
    columnEnd: '-1',
    rowGap: '12px'
  });

  // Full width of the board, and one 12 px row gap to the cards above it.
  const [box, boardBox] = await Promise.all([
    card.boundingBox(),
    page.locator(BOARD).boundingBox()
  ]);
  expect(box!.width).toBeCloseTo(boardBox!.width, 0);
  const bottoms = await page
    .locator(`${BOARD} .jp-AudioSettings-card`)
    .evaluateAll(
      (els, top) =>
        els
          .map(el => el.getBoundingClientRect())
          .filter(rect => rect.height > 0 && rect.bottom <= top)
          .map(rect => rect.bottom),
      box!.y
    );
  expect(box!.y - Math.max(...bottoms)).toBeCloseTo(12, 0);

  // Three model rows, each one line: name, licence and size, state and Download on one centre.
  const rows = card.locator('.jp-Dictation-voiceModel');
  await expect(rows).toHaveCount(3);
  await expect(
    row(page, 'core').locator('.jp-Dictation-voiceModelName')
  ).toHaveText('VelvetVoice small');
  await expect(
    row(page, 'enhancer').locator('.jp-Dictation-voiceModelName')
  ).toHaveText('LavaSR enhancer');
  await expect(
    row(page, 'refenhancer').locator('.jp-Dictation-voiceModelName')
  ).toHaveText('VoiceFixer reference enhancer');
  await expect(
    row(page, 'core').locator('.jp-Dictation-voiceModelFacts')
  ).toHaveText('CC BY 4.0 weights · 615.0 MB');
  await expect(
    row(page, 'enhancer').locator('.jp-Dictation-voiceModelFacts')
  ).toHaveText('CC BY 4.0 weights · 56.5 MB · Enable enhancer');
  await expect(
    row(page, 'refenhancer').locator('.jp-Dictation-voiceModelFacts')
  ).toHaveText('CC BY 4.0 weights · 415.5 MB · Enhance reference clip');
  for (const name of ['core', 'enhancer', 'refenhancer'] as const) {
    await expect(
      row(page, name).locator('.jp-Dictation-voiceModelState')
    ).toHaveText('Downloaded');
    await expect(
      row(page, name).locator('.jp-Dictation-modelAction')
    ).toBeVisible();
  }
  // The enhancer enable control moved into the profile editor's Sound group (ACC-VOICE-127).
  await expect(
    page.locator(`${EDITOR} .jp-Dictation-voiceEnhance input`)
  ).toBeChecked();
  for (const index of [0, 1, 2]) {
    const centres = await Promise.all(
      [
        '.jp-Dictation-voiceModelName',
        '.jp-Dictation-voiceModelFacts',
        '.jp-Dictation-voiceModelState',
        '.jp-Dictation-modelAction'
      ].map(async selector => {
        const part = (await rows.nth(index).locator(selector).boundingBox())!;
        return part.y + part.height / 2;
      })
    );
    expect(Math.max(...centres) - Math.min(...centres)).toBeLessThan(6);
    expect((await rows.nth(index).boundingBox())!.height).toBeLessThan(34);
  }
});

test('ACC-VOICE-103-CARD: at the 320 px board minimum the model rows wrap and keep Download inside the card, on its state line and right of it', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  voice.status = absent();
  await open(page, baseURL, voice);
  // The board's narrowest track is 320px; constraining the browser viewport would squeeze
  // the main area to nothing instead of narrowing the card.
  await page.locator(BOARD).evaluate(node => {
    (node as HTMLElement).style.width = '320px';
  });

  const card = page.locator(CARD);
  for (const name of ['core', 'enhancer', 'refenhancer'] as const) {
    const model = row(page, name);
    await expect(model.locator('.jp-Dictation-voiceModelState')).toHaveText(
      'Not downloaded'
    );
    expect(
      await model.evaluate(node => node.scrollWidth - node.clientWidth)
    ).toBeLessThanOrEqual(1);
    const [action, state, line, box] = await Promise.all([
      model.locator('.jp-Dictation-modelAction').boundingBox(),
      model.locator('.jp-Dictation-voiceModelState').boundingBox(),
      model.boundingBox(),
      card.boundingBox()
    ]);
    expect(action).not.toBeNull();
    expect(action!.x + action!.width).toBeLessThanOrEqual(box!.x + box!.width);
    // State and Download wrap together: one line, Download right of its state, at the right edge.
    expect(
      Math.abs(action!.y + action!.height / 2 - (state!.y + state!.height / 2))
    ).toBeLessThan(6);
    expect(action!.x).toBeGreaterThanOrEqual(state!.x + state!.width);
    expect(line!.x + line!.width - (action!.x + action!.width)).toBeLessThan(
      12
    );
  }
});

test('ACC-VOICE-104-PRESETS: the predefined picker lists the six described entries first, then the other 21 by name, with anna selected', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const preset = page.locator(`${EDITOR} select[aria-label="Preset"]`);
  await expect(preset.locator('option')).toHaveText([
    'Anna - female - female',
    'Alba - female - female',
    'Bill Boerst - male - deep narrator',
    'Caro Davy - female - warm narrator',
    'Peter Yearsley - male - measured narrator',
    'Stuart Bell - male - gravelly narrator',
    'Azelma',
    'Charles',
    'Cosette',
    'Daan',
    'Eponine',
    'Estelle',
    'Eve',
    'Fantine',
    'George',
    'Giovanni',
    'Jane',
    'Javert',
    'Jean',
    'Juergen',
    'Lola',
    'Marius',
    'Mary',
    'Michael',
    'Paul',
    'Rafael',
    'Vera'
  ]);
  await expect(preset).toHaveValue('anna');
});

/** Selects the avasarala preset row, picks `value` in the preset picker and saves it. */
async function savePreset(
  page: IJupyterLabPageFixture,
  value: string
): Promise<void> {
  await page
    .locator(
      `${PROFILE_ROW}[data-profile="avasarala"] .jp-Dictation-profileSelect`
    )
    .click();
  await page
    .locator(`${EDITOR} select[aria-label="Preset"]`)
    .selectOption(value);
  await page.locator(`${EDITOR} .jp-Dictation-profileSave`).click();
}

test('ACC-VOICE-161-ALL-PRESETS DEF-VOICE-32-PRESETS-LOCKED: the picker holds 27 enabled presets and no disabled entry; vera, once locked, is selected and saved', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const options = page.locator(`${EDITOR} select[aria-label="Preset"] option`);
  await expect(options).toHaveCount(27);
  await expect(options.and(page.locator(':disabled'))).toHaveCount(0);

  await savePreset(page, 'vera');

  await expect
    .poll(() => voice.profileSaves)
    .toContainEqual({
      name: 'avasarala',
      config: {
        source: 'predefined',
        preset: 'vera',
        speed: 1.2,
        pitch: 1,
        enhance: false,
        normalise: false
      }
    });
  await expect(
    page.locator(
      `${PROFILE_ROW}[data-profile="avasarala"] .jp-Dictation-profileSummary`
    )
  ).toHaveText('preset Vera - 1.2x - enhancer off - normalise off');
});

test('ACC-VOICE-162-SELECT-FRAME: the preset picker draws no frame around its closed box after a click or around its open list, in the dark and light themes', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  // The editor opens on the default clip profile; a preset profile shows the picker.
  await page
    .locator(
      `${PROFILE_ROW}[data-profile="avasarala"] .jp-Dictation-profileSelect`
    )
    .click();
  const preset = page.locator(`${EDITOR} select[aria-label="Preset"]`);
  // Chromium 135 and later style the open list through ::picker(select); the test browser must.
  expect(
    await page.evaluate(() => CSS.supports('appearance', 'base-select'))
  ).toBe(true);
  const frame = () =>
    preset.evaluate(el => {
      const box = getComputedStyle(el);
      const list = getComputedStyle(el, '::picker(select)');
      return {
        open: el.matches(':open'),
        box: [box.borderStyle, box.outlineStyle],
        list: list.borderStyle
      };
    });

  for (const theme of ['JupyterLab Dark', 'JupyterLab Light']) {
    await page.theme.setTheme(theme);
    await expect(page.locator(EDITOR)).toBeVisible();

    await preset.click();
    expect(await frame()).toEqual({
      open: true,
      box: ['none', 'none'],
      list: 'none'
    });
    await page.keyboard.press('Escape');
    // The closed box keeps focus and matches :focus-visible; no outline frames it.
    await expect(preset).toBeFocused();
    expect(await preset.evaluate(el => el.matches(':focus-visible'))).toBe(
      true
    );
    expect(await frame()).toEqual({
      open: false,
      box: ['none', 'none'],
      list: 'none'
    });
  }
});

test('ACC-VOICE-163-PRESET-NAMES: the picker and the row summary show Caro Davy, and the saved profile keeps caro_davy', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const preset = page.locator(`${EDITOR} select[aria-label="Preset"]`);
  await expect(preset.locator('option[value="caro_davy"]')).toHaveText(
    'Caro Davy - female - warm narrator'
  );

  await savePreset(page, 'caro_davy');

  await expect
    .poll(() => voice.profileSaves.map(save => save.config.preset))
    .toEqual(['caro_davy']);
  await expect(
    page.locator(
      `${PROFILE_ROW}[data-profile="avasarala"] .jp-Dictation-profileSummary`
    )
  ).toHaveText('preset Caro Davy - 1.2x - enhancer off - normalise off');
  await expect(preset.locator('option:checked')).toHaveText(
    'Caro Davy - female - warm narrator'
  );
});

test('ACC-VOICE-105-CLONE ACC-VOICE-137-CANDIDATE-SQUARES: an uploaded clip shows numbered candidate squares and no dropdown, with its path and square 1 marked; clicking 2 marks it and Save posts candidate 2', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const clone = page.locator(`${EDITOR} [data-source-field="clone"]`);
  await expect(clone).toBeVisible();
  await page.locator(`${SOURCE}[value="clone"]`).check();
  await page
    .locator(`${EDITOR} input.jp-Dictation-voiceFile`)
    .setInputFiles(WAV);

  const group = clone.locator(
    '[role="group"][aria-label="Reference candidate"]'
  );
  const squares = group.locator('button');
  const marked = group.locator('button[aria-pressed="true"]');
  await expect(squares).toHaveText(['1', '2', '3']);
  await expect(squares.nth(1)).toHaveAttribute(
    'aria-label',
    'Candidate 2, 5.8-10.8 s'
  );
  await expect(marked).toHaveText(['1']);
  // The Reference select is the clip field's only dropdown.
  await expect(clone.locator('select')).toHaveCount(1);
  await expect(clone.locator('select')).toHaveAttribute(
    'aria-label',
    'Reference'
  );
  await expect(
    page.locator(`${EDITOR} .jp-Dictation-voiceClipName`)
  ).toHaveText(UPLOADED);
  expect(voice.clips).toBe(1);

  // Square buttons, and the marked one drawn apart from the others.
  const box = (await squares.nth(0).boundingBox())!;
  expect(Math.abs(box.width - box.height)).toBeLessThan(1);
  const borders = await squares.evaluateAll(els =>
    els.map(el => getComputedStyle(el).borderColor)
  );
  expect(borders[0]).not.toBe(borders[1]);

  await squares.nth(1).click();
  await expect(marked).toHaveText(['2']);
  await expect(
    page.locator(`${EDITOR} .jp-Dictation-profileDirty`)
  ).toBeVisible();
  await page.locator(`${EDITOR} .jp-Dictation-profileSave`).click();
  await expect
    .poll(() => voice.profileSaves)
    .toEqual([
      {
        name: 'setrakian',
        config: {
          source: 'clone',
          clip: 'clip-1',
          candidate: 2,
          speed: 1,
          pitch: 1,
          enhance: true,
          normalise: true,
          ref_enhance: false
        }
      }
    ]);
});

test('ACC-VOICE-137-CANDIDATE-SQUARES: after a reload, a cloned profile saved with candidate 2 shows a square for every candidate of its clip, with time ranges, and 2 marked', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  await page
    .locator(`${EDITOR} input.jp-Dictation-voiceFile`)
    .setInputFiles(WAV);
  const group = page.locator(
    `${EDITOR} [data-source-field="clone"] [role="group"][aria-label="Reference candidate"]`
  );
  const squares = group.locator('button');
  const marked = group.locator('button[aria-pressed="true"]');
  await expect(squares).toHaveText(['1', '2', '3']);
  await squares.nth(1).click();
  await page.locator(`${EDITOR} .jp-Dictation-profileSave`).click();
  await expect
    .poll(() => voice.profileSaves.map(save => save.config))
    .toEqual([expect.objectContaining({ clip: 'clip-1', candidate: 2 })]);

  await page.reload();
  await expect(page.locator(MIC)).toBeVisible();
  await page.locator(GEAR).click();
  await expect(
    page.locator(`${EDITOR} .jp-Dictation-profileCaption`)
  ).toHaveText('Editing setrakian');
  await expect(squares).toHaveText(['1', '2', '3']);
  await expect(squares.nth(1)).toHaveAttribute(
    'aria-label',
    'Candidate 2, 5.8-10.8 s'
  );
  await expect(squares.nth(2)).toHaveAttribute(
    'aria-label',
    'Candidate 3, 11.2-15.2 s'
  );
  await expect(marked).toHaveText(['2']);
});

/** A described profile, so a switch to Cloned clip has no clip (ACC-VOICE-164). */
const NARRATOR: IConfig = {
  source: 'describe',
  description: 'a calm narrator',
  speed: 1,
  enhance: true,
  normalise: true
};

test('ACC-VOICE-164-NO-CLIP DEF-VOICE-33-CLIP-SWITCH: a switch from Described voice to Cloned clip with no clip shows No clip chosen and Upload clip with no Candidate square, marks only Upload clip, and draws no frame around the clip block', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  voice.profiles = { narrator: { ...NARRATOR } };
  voice.defaults = { ...voice.defaults, default_profile: 'narrator' };
  await open(page, baseURL, voice);
  await expect(page.locator(`${SOURCE}[value="describe"]`)).toBeChecked();
  await page.locator(`${SOURCE}[value="clone"]`).check();

  const clone = page.locator(`${EDITOR} [data-source-field="clone"]`);
  const upload = clone.locator('button', { hasText: 'Upload clip' });
  await expect(clone).toBeVisible();
  await expect(clone.locator('.jp-Dictation-voiceClipName')).toHaveText(
    'No clip chosen'
  );
  await expect(upload).toBeVisible();
  await expect(
    clone.locator('[aria-label="Reference candidate"] button')
  ).toHaveCount(0);
  await expect(
    clone.locator('.jp-Dictation-profileField:has([role="group"])')
  ).toBeHidden();
  // Upload clip alone carries the error outline; the clip block draws none.
  await expect(upload).toHaveAttribute('aria-invalid', 'true');
  await expect(clone.locator('[aria-invalid="true"]')).toHaveCount(1);
  await expect(upload).toHaveCSS('outline-style', 'solid');
  await expect(clone).toHaveCSS('outline-style', 'none');
  await expect(
    page.locator(`${EDITOR} .jp-Dictation-profileSave`)
  ).toBeDisabled();
});

test('ACC-VOICE-165-CANDIDATES-READY: the Candidate squares show only after the upload response lists the candidates; no clip and a failed upload show none, and a pending upload shows the split spinner with no square', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  voice.profiles = { narrator: { ...NARRATOR } };
  voice.defaults = { ...voice.defaults, default_profile: 'narrator' };
  await open(page, baseURL, voice);
  // Registered after the mock's, so it answers first: holds the upload, or fails it.
  const gate: { open?: () => void; fail: boolean } = { fail: false };
  await page.route(
    url => url.pathname === '/jupyterlab-dictation-extension/voice/clips',
    async route => {
      if (gate.fail) {
        await route.fulfill({
          status: 500,
          json: { message: 'the clip is not audio' }
        });
        return;
      }
      await new Promise<void>(resolve => {
        gate.open = resolve;
      });
      await route.fallback();
    }
  );
  await page.locator(`${SOURCE}[value="clone"]`).check();

  const clone = page.locator(`${EDITOR} [data-source-field="clone"]`);
  const clipName = clone.locator('.jp-Dictation-voiceClipName');
  const squares = clone.locator('[aria-label="Reference candidate"] button');
  const label = clone.locator('.jp-Dictation-profileField:has([role="group"])');
  const file = clone.locator('input.jp-Dictation-voiceFile');
  await expect(clipName).toHaveText('No clip chosen');
  await expect(squares).toHaveCount(0);
  await expect(label).toBeHidden();

  await file.setInputFiles(WAV);
  await expect.poll(() => gate.open !== undefined).toBe(true);
  await expect(clipName).toHaveText('voice-clip.wav');
  await expect(squares).toHaveCount(0);
  // The Candidate line shows the split spinner and its text while the upload is processed
  // (ACC-VOICE-175).
  await expect(label).toBeVisible();
  await expect(label.locator('.jp-Dictation-spinner')).toBeVisible();
  await expect(
    label.locator('.jp-Dictation-spinner .jp-Dictation-spinnerText')
  ).toHaveText('Finding parts at silence');

  gate.open!();
  await expect(clipName).toHaveText(UPLOADED);
  await expect(squares).toHaveText(['1', '2', '3']);
  await expect(label).toBeVisible();
  await expect(label.locator('.jp-Dictation-spinner')).toBeHidden();

  // A failed upload names the clip chosen before it again.
  gate.fail = true;
  await file.setInputFiles(WAV);
  await expect(clipName).toHaveText(UPLOADED);
  await expect(squares).toHaveCount(0);
  await expect(label).toBeHidden();
  await expect(label.locator('.jp-Dictation-spinner')).toBeHidden();
});

test('ACC-VOICE-175-UPLOAD-SPINNER DEF-VOICE-35-UPLOAD-PARTS: with a delayed upload the Candidate line shows the spinner and Finding parts at silence, then squares 1 2 3, and a failed upload removes the spinner', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  voice.profiles = { narrator: { ...NARRATOR } };
  voice.defaults = { ...voice.defaults, default_profile: 'narrator' };
  await open(page, baseURL, voice);
  const gate: { open?: () => void } = {};
  await page.route(
    url => url.pathname === '/jupyterlab-dictation-extension/voice/clips',
    async route => {
      await new Promise<void>(resolve => {
        gate.open = resolve;
      });
      await route.fallback();
    }
  );
  await page.locator(`${SOURCE}[value="clone"]`).check();

  const clone = page.locator(`${EDITOR} [data-source-field="clone"]`);
  const candidate = clone.locator(
    '.jp-Dictation-profileField:has([role="group"])'
  );
  const spinner = candidate.locator('.jp-Dictation-spinner');
  const squares = candidate.locator(
    '[aria-label="Reference candidate"] button'
  );
  await clone.locator('input.jp-Dictation-voiceFile').setInputFiles(WAV);
  await expect.poll(() => gate.open !== undefined).toBe(true);

  await expect(spinner).toBeVisible();
  await expect(
    candidate.locator('.jp-Dictation-spinner .jp-Dictation-spinnerText')
  ).toHaveText('Finding parts at silence');
  await expect(squares).toHaveCount(0);

  gate.open!();
  await expect(squares).toHaveText(['1', '2', '3']);
  await expect(spinner).toBeHidden();

  // A failed upload removes the spinner and shows the error, which the notification centre holds.
  await page.route(
    url => url.pathname === '/jupyterlab-dictation-extension/voice/clips',
    route =>
      route.fulfill({ status: 500, json: { message: 'the clip is not audio' } })
  );
  await clone.locator('input.jp-Dictation-voiceFile').setInputFiles(WAV);
  await expect(spinner).toBeHidden();
  await expect(candidate).toBeHidden();
});

test('DEF-VOICE-36-NO-PARTS: an upload the server splits into no part says so on the Candidate line, picks the full clip, disables Part at silence and saves full true', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  const answer = {
    clip_id: 'clip-whole',
    duration: 60,
    candidates: [],
    path: '/srv/voice/clips/clip-whole/received.mp3'
  };
  voice.stored[answer.clip_id] = answer;
  await open(page, baseURL, voice);
  await page.route(
    url => url.pathname === '/jupyterlab-dictation-extension/voice/clips',
    route => route.fulfill({ json: answer })
  );
  await page.locator(`${SOURCE}[value="clone"]`).check();

  const clone = page.locator(`${EDITOR} [data-source-field="clone"]`);
  await clone.locator('input.jp-Dictation-voiceFile').setInputFiles(WAV);

  const reference = clone.locator('select[aria-label="Reference"]');
  await expect(reference).toHaveValue('full');
  await expect(clone.locator('.jp-Dictation-voiceProblem')).toHaveText(
    'No part found at silence; using the full clip.'
  );
  await expect(
    clone.locator('[aria-label="Reference candidate"] button')
  ).toHaveCount(0);
  await expect(reference.locator('option[value="part"]')).toBeDisabled();

  await page.locator(`${EDITOR} .jp-Dictation-profileSave`).click();
  await expect
    .poll(() => voice.profileSaves.map(save => save.config))
    .toEqual([expect.objectContaining({ clip: 'clip-whole', full: true })]);
});

test('ACC-VOICE-177-LONG-CLIPS: a several-minute MP3 upload shows the split spinner and then its numbered squares', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  voice.profiles = { narrator: { ...NARRATOR } };
  voice.defaults = { ...voice.defaults, default_profile: 'narrator' };
  await open(page, baseURL, voice);
  const gate: { open?: () => void } = {};
  const long = {
    clip_id: 'clip-long',
    duration: 180,
    candidates: Array.from({ length: 10 }, (_, at) => ({
      index: at + 1,
      start: at * 9,
      end: at * 9 + 8
    })),
    path: '/srv/voice/clips/clip-long/received.mp3'
  };
  voice.stored[long.clip_id] = long;
  await page.route(
    url => url.pathname === '/jupyterlab-dictation-extension/voice/clips',
    async route => {
      await new Promise<void>(resolve => {
        gate.open = resolve;
      });
      await route.fulfill({ json: long });
    }
  );
  await page.locator(`${SOURCE}[value="clone"]`).check();
  const clone = page.locator(`${EDITOR} [data-source-field="clone"]`);
  await clone.locator('input.jp-Dictation-voiceFile').setInputFiles(WAV);
  await expect.poll(() => gate.open !== undefined).toBe(true);

  // The split of a long clip is visible while it runs, and every part is numbered.
  await expect(
    clone.locator('.jp-Dictation-spinner .jp-Dictation-spinnerText')
  ).toHaveText('Finding parts at silence');
  gate.open!();
  await expect(
    clone.locator('[aria-label="Reference candidate"] button')
  ).toHaveText(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
});

test('DEF-VOICE-38-FULL-CAPACITY: with Full clip the hint states any length is accepted and the full clip cut to fit, and Save keeps full true for Play', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  await page.locator(`${SOURCE}[value="clone"]`).check();
  const clone = page.locator(`${EDITOR} [data-source-field="clone"]`);
  await clone.locator('input.jp-Dictation-voiceFile').setInputFiles(WAV);
  await expect(
    clone.locator('[aria-label="Reference candidate"] button')
  ).toHaveText(['1', '2', '3']);
  await clone.locator('select[aria-label="Reference"]').selectOption('full');

  await expect(clone.locator('.jp-Dictation-voiceNote')).toHaveText(
    '4-10 s parts; Full clip cut to fit the model.'
  );
  await page.locator(`${EDITOR} .jp-Dictation-profileSave`).click();
  await expect
    .poll(() => voice.profileSaves.map(save => save.config))
    .toEqual([expect.objectContaining({ clip: 'clip-1', full: true })]);

  await page.locator(PLAY).click();
  await expect.poll(() => voice.spoken.length).toBe(1);
});

/** setrakian's stored clip with three candidates, as GET clips/<clip_id> answers it. */
const storedClip = (path: string) => ({
  clip_id: 'setrakian-clip',
  duration: 16,
  candidates: [
    { index: 1, start: 0.5, end: 5.5 },
    { index: 2, start: 5.8, end: 10.8 },
    { index: 3, start: 11.2, end: 15.2 }
  ],
  path
});

test('ACC-VOICE-168-CLIP-PATH: the clip block shows the path of a saved and of a newly uploaded clip with the whole path in its title, a path wider than the row keeps its end visible behind a leading ellipsis, and no clip shows no path', async ({
  page,
  baseURL
}) => {
  // Wider than any row of the card.
  const saved = `/srv/${'voice-data/'.repeat(20)}clips/setrakian-clip/received.mp3`;
  const voice = new VoiceMock();
  voice.stored['setrakian-clip'] = storedClip(saved);
  await open(page, baseURL, voice);
  const clone = page.locator(`${EDITOR} [data-source-field="clone"]`);
  const clipName = clone.locator('.jp-Dictation-voiceClipName');
  await expect(clipName).toHaveText(saved);
  await expect(clipName).toHaveAttribute('title', saved);

  const cut = await clipName.evaluate(el => {
    const box = el.getBoundingClientRect();
    const card = el.closest('.jp-Dictation-voiceCard')!.getBoundingClientRect();
    const text = el.firstChild as Text;
    const range = document.createRange();
    const rect = (start: number) => {
      range.setStart(text, start);
      range.setEnd(text, start === 0 ? 1 : text.length);
      return range.getBoundingClientRect();
    };
    const name = rect(text.length - 'received.mp3'.length);
    const style = getComputedStyle(el);
    return {
      overflows: el.scrollWidth > el.clientWidth,
      inCard: box.right <= card.right,
      // The cut is at the start: the first character lies left of the box, the file name inside it.
      startCut: rect(0).left < box.left,
      endInside: name.left >= box.left - 0.5 && name.right <= box.right + 0.5,
      ellipsis: [style.textOverflow, style.direction]
    };
  });
  expect(cut).toEqual({
    overflows: true,
    inCard: true,
    startCut: true,
    endInside: true,
    ellipsis: ['ellipsis', 'rtl']
  });

  // A profile with no clip shows no path; its upload then shows the uploaded clip's path.
  await page
    .locator(
      `${PROFILE_ROW}[data-profile="avasarala"] .jp-Dictation-profileSelect`
    )
    .click();
  await page.locator(`${SOURCE}[value="clone"]`).check();
  await expect(clipName).toHaveText('No clip chosen');
  await expect(clipName).not.toHaveAttribute('title', /./);
  await clone.locator('input.jp-Dictation-voiceFile').setInputFiles(WAV);
  await expect(clipName).toHaveText(UPLOADED);
  await expect(clipName).toHaveAttribute('title', UPLOADED);
});

test('ACC-VOICE-169-CLIP-LAYOUT: with a clip and its candidates, in the dark and light themes, Clip, Reference and Candidate share one label style, the select, squares and Upload clip match the profile name field in height and font size, each row shares one centre line with equal gaps, and the hint starts under the Clip label', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  voice.stored['setrakian-clip'] = storedClip(
    '/srv/voice/clips/setrakian-clip/received.wav'
  );
  await open(page, baseURL, voice);
  const clone = page.locator(`${EDITOR} [data-source-field="clone"]`);
  await expect(
    clone.locator('[aria-label="Reference candidate"] button')
  ).toHaveText(['1', '2', '3']);
  const addRow = page.locator(`${CARD} .jp-Dictation-profileAdd`);
  const input = page.locator(`${CARD} .jp-Dictation-profileInput`);
  const setrakian = page.locator(
    `${PROFILE_ROW}[data-profile="setrakian"] .jp-Dictation-profileSelect`
  );

  for (const theme of ['JupyterLab Dark', 'JupyterLab Light']) {
    await page.theme.setTheme(theme);
    // New profile opens the name row on the fresh predefined editor; measure it in this theme.
    await page.locator(`${CARD} .jp-Dictation-profileNew`).click();
    await expect(addRow).toBeVisible();
    await expect(input).toBeVisible();
    const nameField = await input.evaluate(el => ({
      height: el.getBoundingClientRect().height,
      size: getComputedStyle(el).fontSize
    }));
    // The setrakian row loads the clone editor and hides the name row.
    await setrakian.click();
    await expect(addRow).toBeHidden();
    await expect(input).toBeHidden();
    await expect(clone).toBeVisible();
    await expect(
      clone.locator('[aria-label="Reference candidate"] button')
    ).toHaveText(['1', '2', '3']);
    const m = await clone.evaluate(field => {
      const box = (el: Element) => el.getBoundingClientRect();
      // A label's own text, apart from the control inside it.
      const text = (el: Element) => {
        const range = document.createRange();
        range.selectNodeContents(el.firstChild!);
        return range.getBoundingClientRect();
      };
      const centre = (rect: DOMRect) => rect.top + rect.height / 2;
      const clip = field.querySelector('.jp-Dictation-profileClipLine')!;
      const path = field.querySelector('.jp-Dictation-voiceClipName')!;
      const reference = field.querySelector(
        'label.jp-Dictation-profileField:has(select)'
      )!;
      const candidate = field.querySelector(
        '.jp-Dictation-profileField:has([role="group"])'
      )!;
      const select = reference.querySelector('select')!;
      const squares = Array.from(
        candidate.querySelectorAll('[role="group"] button')
      );
      const upload = Array.from(field.querySelectorAll(':scope > button')).find(
        el => el.textContent === 'Upload clip'
      )!;
      const hint = field.querySelector('.jp-Dictation-voiceNote')!;
      const style = (el: Element) => {
        const computed = getComputedStyle(el);
        return [computed.fontSize, computed.color, computed.fontWeight];
      };
      const [clipText, referenceText, candidateText] = [
        clip,
        reference,
        candidate
      ].map(text);
      const last = squares[squares.length - 1];
      const control = (el: Element) => ({
        height: box(el).height,
        size: getComputedStyle(el).fontSize
      });
      return {
        labels: [clip, reference, candidate].map(style),
        controls: [select, ...squares, upload].map(control),
        clipRow: [centre(clipText), centre(box(path))],
        controlRow: [
          centre(referenceText),
          centre(box(select)),
          centre(candidateText),
          ...squares.map(el => centre(box(el))),
          centre(box(upload))
        ],
        // Each label to its control, then each control to the next label or button.
        labelGaps: [
          box(path).left - clipText.right,
          box(select).left - referenceText.right,
          box(squares[0]).left - candidateText.right
        ],
        fieldGaps: [
          candidateText.left - box(select).right,
          box(upload).left - box(last).right
        ],
        lefts: [clipText.left, referenceText.left, box(hint).left]
      };
    });
    const spread = (values: number[]) =>
      Math.max(...values) - Math.min(...values);

    expect(new Set(m.labels.map(entry => entry.join())).size, theme).toBe(1);
    for (const { height, size } of m.controls) {
      expect(size, theme).toBe(nameField.size);
      expect(Math.abs(height - nameField.height), theme).toBeLessThan(1);
    }
    expect(spread(m.clipRow), theme).toBeLessThanOrEqual(1);
    expect(spread(m.controlRow), theme).toBeLessThanOrEqual(1);
    expect(spread(m.labelGaps), theme).toBeLessThanOrEqual(1);
    expect(spread(m.fieldGaps), theme).toBeLessThanOrEqual(1);
    expect(spread(m.lefts), theme).toBeLessThanOrEqual(1);
  }
});

test('ACC-VOICE-172-REFERENCE-FRAME: with a clip and its candidates, in the dark and light themes, the Reference select draws the border of Upload clip, a click on it adds no focus ring, and the preset picker keeps no frame', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  voice.stored['setrakian-clip'] = storedClip(
    '/srv/voice/clips/setrakian-clip/received.wav'
  );
  await open(page, baseURL, voice);
  const clone = page.locator(`${EDITOR} [data-source-field="clone"]`);
  await expect(
    clone.locator('[aria-label="Reference candidate"] button')
  ).toHaveText(['1', '2', '3']);
  const reference = clone.locator('select[aria-label="Reference"]');
  const upload = clone.getByRole('button', {
    name: 'Upload clip',
    exact: true
  });
  const preset = page.locator(`${EDITOR} select[aria-label="Preset"]`);
  const frame = (control: Locator) =>
    control.evaluate(el => {
      const css = getComputedStyle(el);
      return {
        width: css.borderWidth,
        style: css.borderStyle,
        color: css.borderColor,
        radius: css.borderRadius,
        outline: css.outlineStyle
      };
    });

  for (const theme of ['JupyterLab Dark', 'JupyterLab Light']) {
    await page.theme.setTheme(theme);
    await expect(reference).toBeVisible();
    const button = await frame(upload);
    expect(button, theme).toMatchObject({
      width: '1px',
      style: 'solid',
      outline: 'none'
    });
    expect(await frame(reference), theme).toEqual(button);

    // A mouse click makes the closed select match :focus-visible; no ring joins its frame.
    await reference.click();
    await page.keyboard.press('Escape');
    await expect(reference).toBeFocused();
    expect(await reference.evaluate(el => el.matches(':focus-visible'))).toBe(
      true
    );
    expect(await frame(reference), theme).toEqual(button);

    // The preset picker of the same editor, hidden behind Cloned clip, stays frameless.
    expect(
      await preset.evaluate(el => getComputedStyle(el).borderStyle),
      theme
    ).toBe('none');
  }
});

test('ACC-VOICE-106-REFMODE: the reference select offers Part at silence - 4-10 s, the default, and Full clip - slower', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  await page.locator(`${SOURCE}[value="clone"]`).check();
  const reference = page.locator(`${EDITOR} select[aria-label="Reference"]`);
  await expect(reference.locator('option')).toHaveText([
    'Part at silence - 4-10 s',
    'Full clip - slower'
  ]);
  await expect(reference).toHaveValue('part');
});

test('ACC-VOICE-107-DESCRIBE: the describe field takes a description and the card states that it matches the nearest library voice, not a clone', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  await page.locator(`${SOURCE}[value="describe"]`).check();
  const description = page.locator(
    `${EDITOR} textarea[aria-label="Description"]`
  );
  await expect(description).toBeVisible();
  await description.fill('a calm narrator');
  const note = page.locator(
    `${EDITOR} [data-source-field="describe"] .jp-Dictation-voiceNote`
  );
  await expect(note).toBeVisible();
  await expect(note).toHaveText(NOTE);
});

test('ACC-VOICE-108-SPEED: the speed field is a number field showing 1.0 and accepts 1.5, saved with the selected profile', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const speed = page.locator(`${EDITOR} .jp-Dictation-voiceSpeedInput`);
  await expect(speed).toHaveAttribute('type', 'number');
  await expect(speed).toHaveValue('1.0');
  await speed.fill('1.5');
  await speed.blur();
  await expect(speed).toHaveValue('1.5');
  await expect(
    page.locator(`${EDITOR} .jp-Dictation-profileDirty`)
  ).toBeVisible();
  await page.locator(`${EDITOR} .jp-Dictation-profileSave`).click();
  await expect
    .poll(() => voice.profileSaves)
    .toEqual([
      {
        name: 'setrakian',
        config: {
          source: 'clone',
          clip: 'setrakian-clip',
          candidate: 1,
          speed: 1.5,
          pitch: 1,
          enhance: true,
          normalise: true,
          ref_enhance: false
        }
      }
    ]);
});

test('ACC-VOICE-170-PITCH: the Pitch field next to Speed shows 1.0 for a profile saved without pitch, accepts 0.85, saves it with the profile on Save and shows 0.85 after a reload', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  expect(voice.profiles.setrakian.pitch).toBeUndefined();
  await open(page, baseURL, voice);
  const pitch = page.locator(`${EDITOR} .jp-Dictation-voicePitchInput`);
  await expect(pitch).toHaveAttribute('type', 'number');
  await expect(pitch).toHaveAttribute('min', '0.5');
  await expect(pitch).toHaveAttribute('max', '2.0');
  await expect(pitch).toHaveAttribute('step', '0.01');
  await expect(pitch).toHaveValue('1.0');
  // Pitch is the field right after Speed in the Sound group.
  await expect(
    page.locator(
      `${EDITOR} .jp-Dictation-profileField:has(.jp-Dictation-voiceSpeedInput) + .jp-Dictation-profileField`
    )
  ).toContainText('Pitch');
  const dirty = page.locator(`${EDITOR} .jp-Dictation-profileDirty`);
  await expect(dirty).toBeHidden();

  await pitch.fill('0.85');
  await pitch.blur();
  await expect(dirty).toBeVisible();
  expect(voice.profileSaves).toEqual([]);
  await page.locator(`${EDITOR} .jp-Dictation-profileSave`).click();
  await expect
    .poll(() => voice.profileSaves)
    .toEqual([
      {
        name: 'setrakian',
        config: {
          source: 'clone',
          clip: 'setrakian-clip',
          candidate: 1,
          speed: 1,
          pitch: 0.85,
          enhance: true,
          normalise: true,
          ref_enhance: false
        }
      }
    ]);
  await expect(dirty).toBeHidden();

  await page.reload();
  await expect(page.locator(MIC)).toBeVisible();
  await page.locator(GEAR).click();
  await expect(page.locator(`${CARD} .jp-Dictation-voiceBody`)).toBeVisible();
  await expect(
    page.locator(`${EDITOR} .jp-Dictation-profileCaption`)
  ).toHaveText('Editing setrakian');
  await expect(
    page.locator(`${EDITOR} .jp-Dictation-voicePitchInput`)
  ).toHaveValue('0.85');
  await expect(dirty).toBeHidden();
});

test('ACC-VOICE-109-LICENCE: Download opens the licence dialog first, Accept stays disabled until the checkbox, and accepting sends accept_licence true', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  voice.status = absent();
  await open(page, baseURL, voice);
  await row(page, 'core').locator('.jp-Dictation-modelAction').click();

  const dialog = page.locator('.jp-Dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('VelvetVoice small');
  await expect(dialog).toContainText('Apache-2.0');
  await expect(dialog).toContainText('CC-BY-4.0');
  await expect(dialog.locator('.jp-Dictation-voiceChip')).toHaveText(
    'weights not MIT or Apache'
  );
  // No download is asked for before the acceptance.
  expect(voice.configured).toEqual([]);

  const accept = dialog.locator('.jp-mod-accept');
  await expect(accept).toBeDisabled();
  await dialog.locator('.jp-Dictation-voiceAgree input').check();
  await expect(accept).toBeEnabled();
  await accept.click();
  await expect
    .poll(() => voice.configured)
    .toEqual([{ model: 'core', accept_licence: true }]);
});

test('ACC-VOICE-188-LICENCE-DIALOG: Download opens a .jp-Dialog with the tick and Accept, and no in-card overlay remains', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  voice.status = absent();
  await open(page, baseURL, voice);
  await row(page, 'core').locator('.jp-Dictation-modelAction').click();

  const dialog = page.locator('.jp-Dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.jp-Dictation-voiceAgree input')).toBeVisible();
  const accept = dialog.locator('.jp-mod-accept');
  await expect(accept).toHaveText('Accept and download');
  await expect(accept).toBeDisabled();
  await dialog.locator('.jp-Dictation-voiceAgree input').check();
  await expect(accept).toBeEnabled();
  // The in-card overlay and its scrim are gone.
  await expect(page.locator(`${CARD} .jp-Dictation-voiceDialog`)).toHaveCount(
    0
  );
  await expect(page.locator(`${CARD} .jp-Dictation-voiceScrim`)).toHaveCount(0);
});

test('ACC-VOICE-110-DOWNLOAD: a downloading status shows done, total and percent and disables Play; the ready status enables it', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  voice.status = downloading();
  await open(page, baseURL, voice);

  const core = row(page, 'core');
  await expect(core.locator('.jp-Dictation-voiceModelState')).toHaveText(
    '205.0 MB / 615.0 MB - 33%'
  );
  await expect(core.locator('.jp-Dictation-voiceTrack')).toBeVisible();
  await expect(core.locator('.jp-Dictation-voiceFill')).toHaveCSS(
    'width',
    /\d+px/
  );
  const play = page.locator(
    `${CARD} .jp-Dictation-voicePlayRow .jp-Dictation-voicePlay`
  );
  await expect(play).toBeDisabled();

  voice.status = ready();
  await expect(core.locator('.jp-Dictation-voiceModelState')).toHaveText(
    'Downloaded',
    {
      timeout: 10000
    }
  );
  await expect(play).toBeEnabled();
});

test('ACC-VOICE-147-PARALLEL-DOWNLOAD: while core downloads the enhancer Download stays enabled and starts its download alongside; the running core Download stays disabled', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  voice.status = { ...absent(), licence_accepted: true };
  await open(page, baseURL, voice);
  // Registered after the mock's own, so it answers first: the group starts running, not ready.
  await page.route(
    url => url.pathname === '/jupyterlab-dictation-extension/voice/configure',
    async route => {
      const request = route.request().postDataJSON() as {
        model: Group;
        accept_licence: boolean;
      };
      voice.configured.push(request);
      voice.status = {
        ...voice.status,
        [request.model]: { ...voice.status[request.model], state: 'running' }
      };
      await route.fulfill({ status: 202, json: voice.status });
    }
  );
  const core = row(page, 'core');
  const enhancer = row(page, 'enhancer');

  await core.locator('.jp-Dictation-modelAction').click();
  await expect(core.locator('.jp-Dictation-voiceModelState')).toHaveText(
    '0.0 MB / 615.0 MB - 0%'
  );
  await expect(core.locator('.jp-Dictation-modelAction')).toBeDisabled();
  await expect(enhancer.locator('.jp-Dictation-modelAction')).toBeEnabled();

  await enhancer.locator('.jp-Dictation-modelAction').click();
  await expect
    .poll(() => voice.configured)
    .toEqual([
      { model: 'core', accept_licence: false },
      { model: 'enhancer', accept_licence: false }
    ]);
  await expect(enhancer.locator('.jp-Dictation-voiceModelState')).toHaveText(
    '0.0 MB / 56.5 MB - 0%'
  );
  await expect(core.locator('.jp-Dictation-voiceModelState')).toHaveText(
    '0.0 MB / 615.0 MB - 0%'
  );
  await expect(core.locator('.jp-Dictation-modelAction')).toBeDisabled();
  await expect(enhancer.locator('.jp-Dictation-modelAction')).toBeDisabled();
});

test('ACC-VOICE-148-ROW-PROGRESS: with core and enhancer downloading, each row shows its own done bytes, total bytes, percent and bar', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  voice.status = downloading();
  voice.status.enhancer = {
    ...group('running', ENHANCER_TOTAL),
    done: 42400017
  };
  await open(page, baseURL, voice);

  const core = row(page, 'core');
  const enhancer = row(page, 'enhancer');
  await expect(core.locator('.jp-Dictation-voiceModelState')).toHaveText(
    '205.0 MB / 615.0 MB - 33%'
  );
  await expect(enhancer.locator('.jp-Dictation-voiceModelState')).toHaveText(
    '42.4 MB / 56.5 MB - 75%'
  );
  const fill = (name: Group) =>
    row(page, name)
      .locator('.jp-Dictation-voiceFill')
      .evaluate(element => (element as HTMLElement).style.width);
  expect(await fill('core')).toBe('33%');
  expect(await fill('enhancer')).toBe('75%');
  await expect(core.locator('.jp-Dictation-voiceTrack')).toBeVisible();
  await expect(enhancer.locator('.jp-Dictation-voiceTrack')).toBeVisible();
  await expect(
    row(page, 'refenhancer').locator('.jp-Dictation-voiceModelState')
  ).toHaveText('Downloaded');
});

test('ACC-VOICE-149-FAIL-ALONE: a failed enhancer download reads Download failed on its row and names LavaSR enhancer once, while the core download goes on', async ({
  page,
  baseURL
}) => {
  const failure =
    'The LavaSR enhancer download failed: HTTP Error 404: Not Found';
  const shown = async () =>
    (await page.notifications)
      .filter(notification => notification.type === 'error')
      .map(notification => notification.message)
      .filter(message => message === failure).length;
  const voice = new VoiceMock();
  voice.status = downloading();
  voice.status.enhancer = {
    ...group('running', ENHANCER_TOTAL),
    done: 14133339
  };
  await open(page, baseURL, voice);
  const core = row(page, 'core');
  const enhancer = row(page, 'enhancer');
  await expect(enhancer.locator('.jp-Dictation-voiceModelState')).toHaveText(
    '14.1 MB / 56.5 MB - 25%'
  );

  voice.status = {
    ...voice.status,
    enhancer: {
      ...voice.status.enhancer,
      state: 'failed',
      error: 'HTTP Error 404: Not Found'
    }
  };
  await expect(enhancer.locator('.jp-Dictation-voiceModelState')).toHaveText(
    'Download failed',
    { timeout: 10000 }
  );
  await expect(enhancer.locator('.jp-Dictation-voiceTrack')).toBeHidden();
  await expect(enhancer.locator('.jp-Dictation-modelAction')).toHaveText(
    'Download'
  );
  await expect(enhancer.locator('.jp-Dictation-modelAction')).toBeEnabled();
  await expect(core.locator('.jp-Dictation-voiceModelState')).toHaveText(
    '205.0 MB / 615.0 MB - 33%'
  );
  await expect(core.locator('.jp-Dictation-modelAction')).toBeDisabled();
  await expect.poll(shown).toBe(1);

  // The core download goes on: the card keeps polling and shows its next bytes.
  voice.status = {
    ...voice.status,
    core: { ...voice.status.core, bytes: 410002362, done: 410002362 }
  };
  await expect(core.locator('.jp-Dictation-voiceModelState')).toHaveText(
    '410.0 MB / 615.0 MB - 66%',
    { timeout: 10000 }
  );
  await expect(enhancer.locator('.jp-Dictation-voiceModelState')).toHaveText(
    'Download failed'
  );
  expect(await shown()).toBe(1);
});

test('ACC-VOICE-140-ROW-RESET: a downloaded row reads Downloaded with a red-outlined Reset, and Reset turns it Not downloaded with Download', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);

  for (const name of ['core', 'enhancer', 'refenhancer'] as const) {
    await expect(
      row(page, name).locator('.jp-Dictation-voiceModelState')
    ).toHaveText('Downloaded');
    await expect(
      row(page, name).locator('.jp-Dictation-modelAction')
    ).toHaveText('Reset');
  }
  const core = row(page, 'core');
  const action = core.locator('.jp-Dictation-modelAction');
  await expect(action).toHaveClass(/jp-mod-danger/);
  // The Transcription card's Reset style: text and outline in the theme's error colour.
  const colours = await action.evaluate(button => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--jp-error-color1)';
    button.parentElement!.append(probe);
    const expected = getComputedStyle(probe).color;
    probe.remove();
    const style = getComputedStyle(button);
    return { expected, color: style.color, border: style.borderTopColor };
  });
  expect(colours.color).toBe(colours.expected);
  expect(colours.border).toBe(colours.expected);

  await action.click();
  await expect.poll(() => voice.resets).toEqual(['core']);
  await expect(core.locator('.jp-Dictation-voiceModelState')).toHaveText(
    'Not downloaded'
  );
  await expect(action).toHaveText('Download');
  await expect(action).not.toHaveClass(/jp-mod-danger/);
  await expect(action).toBeEnabled();
  await expect(
    row(page, 'enhancer').locator('.jp-Dictation-voiceModelState')
  ).toHaveText('Downloaded');
  // Reset starts no download.
  expect(voice.configured).toEqual([]);
});

test('ACC-VOICE-111-PLAYBACK: the playback row offers the Audio extension player entry and the card opens no audio stream of its own', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const playback = page.locator(`${CARD} .jp-AudioSettings-row`, {
    hasText: 'Playback'
  });
  await expect(playback.locator('.jp-AudioSettings-value')).toHaveText(
    'Audio extension player'
  );
  await expect(page.locator(`${CARD} audio, ${CARD} video`)).toHaveCount(0);
});

test('ACC-VOICE-112-TEXT: the textarea holds the sample text, the Play row is directly under it, right-aligned, with no help line and no footer', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const card = page.locator(CARD);
  const text = page.locator(`${CARD} textarea[aria-label="Text to speak"]`);
  await expect(text).toHaveValue(SAMPLE);
  await expect(
    page.locator(`${CARD} .jp-Dictation-voicePlayRow button`)
  ).toHaveText('Play');

  // The play row is the textarea's next sibling and the last row of its field.
  const structure = await text.evaluate(el => {
    const next = el.nextElementSibling as HTMLElement | null;
    const field = el.parentElement!;
    return {
      next: next?.className ?? '',
      afterNext: next?.nextElementSibling ? 1 : 0,
      help: field.querySelectorAll('.jp-Dictation-voiceNote').length
    };
  });
  expect(structure.next).toContain('jp-Dictation-voicePlayRow');
  expect(structure.afterNext).toBe(0);
  expect(structure.help).toBe(0);
  await expect(
    card.locator('.jp-AudioSettings-footer, .jp-Dictation-voiceFooter')
  ).toHaveCount(0);

  // Right-aligned: the button's right edge is the textarea's right edge, on the right half.
  const [area, button] = await Promise.all([
    text.boundingBox(),
    page
      .locator(`${CARD} .jp-Dictation-voicePlayRow .jp-Dictation-voicePlay`)
      .boundingBox()
  ]);
  expect(
    Math.abs(button!.x + button!.width - (area!.x + area!.width))
  ).toBeLessThan(2);
  expect(button!.x).toBeGreaterThan(area!.x + area!.width / 2);
});

test('ACC-VOICE-176-DEFAULT-TEXT: a Text to speak field emptied or holding only spaces returns to the standard line when the focus leaves it, and Play speaks that line', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const text = page.locator(`${CARD} textarea[aria-label="Text to speak"]`);
  const standard = await text.inputValue();
  // The standard line is the neutral one (ACC-VOICE-193).
  expect(standard).toBe(SAMPLE);

  await text.fill('');
  await page.locator(`${CARD} .jp-AudioSettings-cardHeader`).click();
  await expect(text).toHaveValue(standard);

  await text.fill('   ');
  await page.locator(`${CARD} .jp-AudioSettings-cardHeader`).click();
  await expect(text).toHaveValue(standard);

  await text.fill('');
  await page.locator(PLAY).click();
  await expect
    .poll(() => voice.spoken)
    .toEqual([
      {
        text: standard,
        profile: 'setrakian',
        clip: 'setrakian-clip',
        candidate: 1,
        ref_enhance: false,
        speed: 1,
        pitch: 1,
        enhance: true,
        normalise: true
      }
    ]);
});

test('DEF-VOICE-37-TOAST-HIDDEN: a failed Save and a failed Play show their message in the card while the panel is open, and the notification centre still records them', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const failure = page.locator(`${CARD} .jp-Dictation-voiceFailure`);
  await expect(failure).toBeHidden();

  // The server refuses the save; the card must say so on screen, not only in the centre.
  let failSave = true;
  await page.route(
    url => url.pathname === '/jupyterlab-dictation-extension/voice/profiles',
    route =>
      route.request().method() !== 'POST' || !failSave
        ? route.fallback()
        : route.fulfill({
            status: 500,
            json: { message: 'the profile save failed' }
          })
  );
  await page.locator(`${EDITOR} input[aria-label="Speed"]`).fill('1.1');
  await page.locator(`${EDITOR} .jp-Dictation-profileSave`).click();
  await expect(failure).toBeVisible();
  await expect(failure).toHaveText(
    'The voice request to profiles failed: the profile save failed'
  );
  await expect
    .poll(async () => (await page.notifications).map(entry => entry.message))
    .toContain('The voice request to profiles failed: the profile save failed');

  // A Save that works clears the line.
  failSave = false;
  await page.locator(`${EDITOR} .jp-Dictation-profileSave`).click();
  await expect(failure).toBeHidden();

  let failSpeak = true;
  await page.route(
    url => url.pathname === '/jupyterlab-dictation-extension/voice/speak',
    route =>
      failSpeak
        ? route.fulfill({ status: 500, json: { message: 'the speech failed' } })
        : route.fallback()
  );
  await page.locator(PLAY).click();
  await expect(failure).toBeVisible();
  await expect(failure).toHaveText(
    'The voice request to speak failed: the speech failed'
  );

  // A Play that works clears the line.
  failSpeak = false;
  await page.locator(PLAY).click();
  await expect(failure).toBeHidden();
  await expect.poll(() => voice.spoken.length).toBe(1);
});

test('ACC-VOICE-145-PLAY-LABEL: with assistant selected Play reads Play, names no profile in its title, and speaks profile assistant', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  voice.profiles.assistant = voice.profiles.avasarala;
  await open(page, baseURL, voice);
  await expect(page.locator(PLAY)).toHaveText('Play');

  await page
    .locator(
      `${PROFILE_ROW}[data-profile="assistant"] .jp-Dictation-profileSelect`
    )
    .click();
  await expect(
    page.locator(`${PROFILE_ROW}[data-profile="assistant"]`)
  ).toHaveClass(/jp-mod-selected/);
  await expect(page.locator(PLAY)).toHaveText('Play');
  await expect(page.locator(PLAY)).not.toHaveAttribute('title', /assistant/);
  await page.locator(PLAY).click();
  await expect
    .poll(() => voice.spoken)
    .toEqual([
      {
        text: SAMPLE,
        profile: 'assistant',
        preset: 'alba',
        speed: 1.2,
        pitch: 1,
        enhance: false,
        normalise: false
      }
    ]);
});

test('ACC-VOICE-146-SELECTED-LINE: the muted line left of Play reads Selected profile: assistant, a long name ends in an ellipsis inside the card with the full name in its title, and no profile reads Selected profile: none', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  const long = 'assistant-with-a-very-long-profile-name-'.repeat(4);
  voice.profiles.assistant = voice.profiles.avasarala;
  voice.profiles[long] = voice.profiles.avasarala;
  await open(page, baseURL, voice);
  const line = page.locator(
    `${CARD} .jp-Dictation-voicePlayRow .jp-Dictation-voiceSelected`
  );

  await page
    .locator(
      `${PROFILE_ROW}[data-profile="assistant"] .jp-Dictation-profileSelect`
    )
    .click();
  await expect(line).toHaveText('Selected profile: assistant');
  await page.locator(PLAY).click();
  await expect
    .poll(() => voice.spoken)
    .toEqual([
      {
        text: SAMPLE,
        profile: 'assistant',
        preset: 'alba',
        speed: 1.2,
        pitch: 1,
        enhance: false,
        normalise: false
      }
    ]);

  // Muted like the card's other secondary text, and on the left of Play in the same row.
  const [muted, note, lineBox, playBox] = await Promise.all([
    line.evaluate(el => getComputedStyle(el).color),
    page
      .locator(`${CARD} .jp-Dictation-voiceModelState`)
      .first()
      .evaluate(el => getComputedStyle(el).color),
    line.boundingBox(),
    page.locator(PLAY).boundingBox()
  ]);
  expect(muted).toBe(note);
  expect(lineBox!.x + lineBox!.width).toBeLessThanOrEqual(playBox!.x);
  expect(
    Math.abs(
      lineBox!.y + lineBox!.height / 2 - (playBox!.y + playBox!.height / 2)
    )
  ).toBeLessThan(2);

  await page
    .locator(
      `${PROFILE_ROW}[data-profile="${long}"] .jp-Dictation-profileSelect`
    )
    .click();
  await expect(line).toHaveAttribute('title', `Selected profile: ${long}`);
  await expect(page.locator(PLAY)).toHaveText('Play');
  const [area, fit] = await Promise.all([
    page.locator(`${CARD} textarea[aria-label="Text to speak"]`).boundingBox(),
    line.evaluate(el => ({
      right: el.getBoundingClientRect().right,
      clipped: el.scrollWidth > el.clientWidth,
      overflow: getComputedStyle(el).textOverflow
    }))
  ]);
  expect(fit.right).toBeLessThanOrEqual(area!.x + area!.width + 1);
  expect(fit.clipped).toBe(true);
  expect(fit.overflow).toBe('ellipsis');

  // With no profile, the line says none.
  voice.profiles = {};
  delete voice.defaults.default_profile;
  await page.reload();
  await expect(page.locator(MIC)).toBeVisible();
  await page.locator(GEAR).click();
  await expect(page.locator(`${CARD} .jp-Dictation-voiceBody`)).toBeVisible();
  await expect(line).toHaveText('Selected profile: none');
});

test('ACC-VOICE-178-PLAY-EDITOR: a Speed change without Save is what Play speaks, and Play saves nothing', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);

  await page.locator(`${EDITOR} .jp-Dictation-voiceSpeedInput`).fill('1.5');
  await expect(
    page.locator(`${EDITOR} .jp-Dictation-profileDirty`)
  ).toBeVisible();
  await page.locator(PLAY).click();

  // The speak request carries the unsaved speed, its pitch and its three options.
  await expect
    .poll(() => voice.spoken)
    .toEqual([
      {
        text: SAMPLE,
        profile: 'setrakian',
        clip: 'setrakian-clip',
        candidate: 1,
        ref_enhance: false,
        speed: 1.5,
        pitch: 1,
        enhance: true,
        normalise: true
      }
    ]);
  // Nothing is saved: no profile POST and no defaults PUT.
  expect(voice.profileSaves).toEqual([]);
  expect(voice.saved).toEqual([]);
});

test('ACC-VOICE-180-PLAY-DOWNLOADS: with core and enhancer missing and Enable enhancer on, one Play and one Accept start both downloads and the card speaks once they finish', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  voice.status = {
    ...ready(),
    usable: false,
    licence_accepted: false,
    core: group('absent', CORE_TOTAL),
    enhancer: group('absent', ENHANCER_TOTAL)
  };
  await open(page, baseURL, voice);

  await page.locator(PLAY).click();
  const dialog = page.locator('.jp-Dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.jp-Dictation-voiceDialogModel')).toHaveText(
    'VelvetVoice small by Yatharth Sharma'
  );
  // One licence dialog covers both groups; nothing downloads before Accept.
  expect(voice.configured).toEqual([]);

  await dialog.locator('.jp-Dictation-voiceAgree input').check();
  await dialog.locator('.jp-mod-accept').click();
  await expect.poll(() => voice.configured.length).toBe(2);
  expect(voice.configured).toEqual(
    expect.arrayContaining([
      { model: 'core', accept_licence: true },
      { model: 'enhancer', accept_licence: true }
    ])
  );
  await expect(dialog).toBeHidden();

  // No second press: the card speaks the voice once the downloads finish.
  await expect
    .poll(() => voice.spoken)
    .toEqual([
      {
        text: SAMPLE,
        profile: 'setrakian',
        clip: 'setrakian-clip',
        candidate: 1,
        ref_enhance: false,
        speed: 1,
        pitch: 1,
        enhance: true,
        normalise: true
      }
    ]);
});

test('ACC-VOICE-181-PLAY-REASON: an unconfigured profile, a pending speak and a running download each name their reason after the profile on the Selected profile line', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  voice.status = downloading();
  voice.profiles.partless = {
    source: 'clone',
    clip: 'partless-clip',
    speed: 1,
    enhance: true,
    normalise: true,
    ref_enhance: false
  };
  await open(page, baseURL, voice);
  const line = page.locator(
    `${CARD} .jp-Dictation-voicePlayRow .jp-Dictation-voiceSelected`
  );
  const play = page.locator(PLAY);

  // A running download the spoken voice needs names the model.
  await expect(line).toHaveText(
    'Selected profile: setrakian - downloading VelvetVoice small'
  );
  await expect(play).toHaveAttribute('aria-disabled', 'true');
  voice.status = ready();
  await expect(line).toHaveText('Selected profile: setrakian', {
    timeout: 10000
  });
  await expect(play).toHaveAttribute('aria-disabled', 'false');

  // A pending speak.
  let release!: () => void;
  const held = new Promise<void>(resolve => (release = resolve));
  await page.route(
    url => url.pathname === '/jupyterlab-dictation-extension/voice/speak',
    async route => {
      await held;
      await route.fulfill({
        json: {
          path: '.jupyterlab-dictation-voice/outputs/test.wav',
          seconds: 1.2
        }
      });
    }
  );
  await play.click();
  await expect(line).toHaveText(
    'Selected profile: setrakian - generating speech'
  );
  await expect(play).toHaveAttribute('aria-disabled', 'true');
  release();
  await expect(line).toHaveText('Selected profile: setrakian');

  // An unconfigured profile.
  await page
    .locator(
      `${PROFILE_ROW}[data-profile="partless"] .jp-Dictation-profileSelect`
    )
    .click();
  await expect(line).toHaveText('Selected profile: partless - unconfigured');
  await expect(play).toHaveAttribute('aria-disabled', 'true');
});

test('ACC-VOICE-113-DEFAULTS: a saved profile change and the default profile survive a reload, and Play speaks the default profile by name', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);

  // setrakian is the default clone, whose editor hides the preset field.
  await page
    .locator(
      `${PROFILE_ROW}[data-profile="avasarala"] .jp-Dictation-profileSelect`
    )
    .click();
  const preset = page.locator(`${EDITOR} select[aria-label="Preset"]`);
  await preset.selectOption('bill_boerst');
  await page.locator(`${EDITOR} .jp-Dictation-profileSave`).click();
  await expect
    .poll(() => voice.profileSaves)
    .toContainEqual({
      name: 'avasarala',
      config: {
        source: 'predefined',
        preset: 'bill_boerst',
        speed: 1.2,
        pitch: 1,
        enhance: false,
        normalise: false
      }
    });

  // Make avasarala the default, so the reload selects it.
  await page
    .locator(
      `${PROFILE_ROW}[data-profile="avasarala"] .jp-Dictation-profileDefault input`
    )
    .check();
  await expect
    .poll(() => voice.saved[voice.saved.length - 1])
    .toEqual({
      source: 'predefined',
      preset: 'anna',
      speed: 1,
      enhance: true,
      normalise: true,
      default_profile: 'avasarala'
    });

  await page.reload();
  await expect(page.locator(MIC)).toBeVisible();
  await page.locator(GEAR).click();
  await expect(page.locator(`${CARD} .jp-Dictation-voiceBody`)).toBeVisible();
  await expect(
    page.locator(`${EDITOR} .jp-Dictation-profileCaption`)
  ).toHaveText('Editing avasarala');
  await expect(
    page.locator(`${EDITOR} select[aria-label="Preset"]`)
  ).toHaveValue('bill_boerst');
  await expect(
    page.locator(
      `${PROFILE_ROW}[data-profile="avasarala"] .jp-Dictation-profileDefault input`
    )
  ).toBeChecked();

  await page
    .locator(`${CARD} .jp-Dictation-voicePlayRow .jp-Dictation-voicePlay`)
    .click();
  await expect
    .poll(() => voice.spoken)
    .toEqual([
      {
        text: SAMPLE,
        profile: 'avasarala',
        preset: 'bill_boerst',
        speed: 1.2,
        pitch: 1,
        enhance: false,
        normalise: false
      }
    ]);
});

test('ACC-VOICE-122-ENHANCER: the enhancer row carries its size, state and Download, and the profile editor saves the enhancer flag', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const enhancer = row(page, 'enhancer');
  await expect(enhancer.locator('.jp-Dictation-voiceModelName')).toHaveText(
    'LavaSR enhancer'
  );
  await expect(enhancer.locator('.jp-Dictation-voiceModelFacts')).toHaveText(
    'CC BY 4.0 weights · 56.5 MB · Enable enhancer'
  );
  await expect(enhancer.locator('.jp-Dictation-voiceModelState')).toHaveText(
    'Downloaded'
  );
  await expect(enhancer.locator('.jp-Dictation-modelAction')).toBeVisible();

  const toggle = page.locator(`${EDITOR} .jp-Dictation-voiceEnhance input`);
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  const save = page.locator(`${EDITOR} .jp-Dictation-profileSave`);
  await expect(save).toBeEnabled();
  await save.click();
  await expect
    .poll(() => voice.profileSaves)
    .toEqual([
      {
        name: 'setrakian',
        config: {
          source: 'clone',
          clip: 'setrakian-clip',
          candidate: 1,
          speed: 1,
          pitch: 1,
          enhance: false,
          normalise: true,
          ref_enhance: false
        }
      }
    ]);
});

test('ACC-VOICE-124-PROFILE-ROWS: the saved profiles are rows with a name and summary, odd rows striped and the default row tinted', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const rows = page.locator(PROFILE_ROW);
  await expect(rows).toHaveCount(3);
  await expect(page.locator(`${CARD} .jp-Dictation-profileCount`)).toHaveText(
    '3'
  );
  await expect(rows.locator('.jp-Dictation-profileName')).toHaveText([
    'setrakian',
    'dijkstra',
    'avasarala'
  ]);
  await expect(rows.locator('.jp-Dictation-profileSummary')).toHaveText([
    'cloned clip - 1.0x - enhancer on',
    'cloned clip - 1.0x - enhancer on',
    'preset Alba - 1.2x - enhancer off - normalise off'
  ]);

  // Row 2 is plain, row 3 carries the odd stripe, and row 1, the selected default, carries the
  // brand tint over its stripe, so all three computed backgrounds differ.
  const [tinted, plain, striped] = await rows.evaluateAll(els =>
    els.map(el => getComputedStyle(el).backgroundColor)
  );
  expect(tinted).not.toBe(plain);
  expect(striped).not.toBe(plain);
  expect(tinted).not.toBe(striped);
  await expect(rows.nth(0)).toHaveClass(/jp-mod-selected/);
  await expect(
    rows.nth(0).locator('.jp-Dictation-profileDefault input')
  ).toBeChecked();
  await expect(
    rows.nth(1).locator('.jp-Dictation-profileDefault input')
  ).not.toBeChecked();
});

test('ACC-VOICE-126-PROFILE-EDIT: selecting a row loads the profile into the editor and focuses its checked source control', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const profiled = page.locator(`${PROFILE_ROW}[data-profile="avasarala"]`);
  await profiled.locator('.jp-Dictation-profileSelect').click();
  await expect(
    page.locator(`${EDITOR} .jp-Dictation-profileCaption`)
  ).toHaveText('Editing avasarala');
  await expect(profiled).toHaveClass(/jp-mod-selected/);

  const first = page.locator(`${SOURCE}[value="predefined"]`);
  await expect(first).toHaveValue('predefined');
  await expect(first).toBeChecked();
  await expect(first).toBeFocused();
  await expect(
    page.locator(`${EDITOR} .jp-Dictation-voiceSpeedInput`)
  ).toHaveValue('1.2');
});

test('ACC-VOICE-210-ROW-SELECT: a row click selects it and focuses its checked source control, and no row offers an Edit action', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  voice.profiles.described = {
    source: 'describe',
    description: 'a calm narrator',
    speed: 1,
    enhance: true,
    normalise: true
  };
  await open(page, baseURL, voice);
  await expect(
    page.locator(`${CARD} .jp-Dictation-profileRow button`, {
      hasText: 'Edit'
    })
  ).toHaveCount(0);
  await page
    .locator(
      `${PROFILE_ROW}[data-profile="described"] .jp-Dictation-profileSelect`
    )
    .click();
  await expect(
    page.locator(`${EDITOR} .jp-Dictation-profileCaption`)
  ).toHaveText('Editing described');
  const described = page.locator(`${SOURCE}[value="describe"]`);
  await expect(described).toBeChecked();
  await expect(described).toBeFocused();
  await expect(page.locator(`${SOURCE}[value="predefined"]`)).not.toBeFocused();
});

test('ACC-VOICE-124-PROFILE-ROWS: Enter on a row button selects the row and puts focus on its checked source control', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const target = page.locator(
    `${PROFILE_ROW}[data-profile="avasarala"] .jp-Dictation-profileSelect`
  );

  await target.focus();
  await expect(target).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(
    page.locator(`${EDITOR} .jp-Dictation-profileCaption`)
  ).toHaveText('Editing avasarala');
  await expect(page.locator(`${SOURCE}[value="predefined"]`)).toBeFocused();
});

test('ACC-VOICE-126-PROFILE-EDIT: a change shows Unsaved changes and Save updates the row summary under the same name', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const profiled = page.locator(`${PROFILE_ROW}[data-profile="avasarala"]`);
  await profiled.locator('.jp-Dictation-profileSelect').click();
  const dirty = page.locator(`${EDITOR} .jp-Dictation-profileDirty`);
  const save = page.locator(`${EDITOR} .jp-Dictation-profileSave`);
  await expect(dirty).toBeHidden();
  await expect(save).toBeDisabled();
  await expect(
    page.locator(`${EDITOR} .jp-Dictation-profileEditorActions button`)
  ).toHaveCount(1);

  await page.locator(`${EDITOR} .jp-Dictation-voiceSpeedInput`).fill('1.5');
  await expect(dirty).toBeVisible();
  await expect(dirty).toHaveText('Unsaved changes');
  await expect(save).toBeEnabled();
  await save.click();
  await expect
    .poll(() => voice.profileSaves)
    .toEqual([
      {
        name: 'avasarala',
        config: {
          source: 'predefined',
          preset: 'alba',
          speed: 1.5,
          pitch: 1,
          enhance: false,
          normalise: false
        }
      }
    ]);
  await expect(profiled.locator('.jp-Dictation-profileSummary')).toHaveText(
    'preset Alba - 1.5x - enhancer off - normalise off'
  );
  await expect(dirty).toBeHidden();
  await expect(save).toBeDisabled();
});

test('ACC-VOICE-160-NO-RING DEF-VOICE-31-ROW-RING: a row select button has no outline and no border after a row select then Save and after Tab, keyboard focus shows as the row hover background, and the Default radio keeps its focus ring', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const ring = (target: Locator) =>
    target.evaluate(el => {
      const style = getComputedStyle(el);
      return [style.outlineStyle, style.borderStyle];
    });
  const background = (target: Locator) =>
    target.evaluate(el => getComputedStyle(el).backgroundColor);

  const avasarala = page.locator(`${PROFILE_ROW}[data-profile="avasarala"]`);
  await avasarala.locator('.jp-Dictation-profileSelect').click();
  await page.locator(`${EDITOR} .jp-Dictation-voiceSpeedInput`).fill('1.5');
  await page.locator(`${EDITOR} .jp-Dictation-profileSave`).click();
  await expect.poll(() => voice.profileSaves.length).toBe(1);
  const saved = avasarala.locator('.jp-Dictation-profileSelect');
  await expect(saved).toBeFocused();
  expect(await ring(saved)).toEqual(['none', 'none']);

  // Tab from New profile lands on the first row, setrakian, which is not selected.
  const newButton = page.locator(`${CARD} .jp-Dictation-profileNew`);
  const setrakian = page.locator(`${PROFILE_ROW}[data-profile="setrakian"]`);
  const select = setrakian.locator('.jp-Dictation-profileSelect');
  await page.mouse.move(0, 0);
  const resting = await background(setrakian);
  await newButton.focus();
  await page.keyboard.press('Tab');
  await expect(select).toBeFocused();
  expect(await ring(select)).toEqual(['none', 'none']);
  const focused = await background(setrakian);

  await newButton.focus();
  await setrakian.hover();
  const hovered = await background(setrakian);
  expect(focused).toBe(hovered);
  expect(hovered).not.toBe(resting);

  // The ring goes from the row only: the next control, the Default radio, keeps its own.
  await page.mouse.move(0, 0);
  await select.focus();
  await page.keyboard.press('Tab');
  const radio = setrakian.locator('.jp-Dictation-profileDefault input');
  await expect(radio).toBeFocused();
  expect((await ring(radio))[0]).toBe('solid');
});

test('ACC-VOICE-125-DEFAULT-PROFILE: the Default radio marks one profile and PUTs the saved defaults with default_profile', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const setrakian = page.locator(
    `${PROFILE_ROW}[data-profile="setrakian"] .jp-Dictation-profileDefault input`
  );
  const avasarala = page.locator(
    `${PROFILE_ROW}[data-profile="avasarala"] .jp-Dictation-profileDefault input`
  );
  await expect(setrakian).toBeChecked();
  await expect(avasarala).not.toBeChecked();

  await avasarala.check();
  await expect
    .poll(() => voice.saved)
    .toEqual([
      {
        source: 'predefined',
        preset: 'anna',
        speed: 1,
        enhance: true,
        normalise: true,
        default_profile: 'avasarala'
      }
    ]);
  await expect(avasarala).toBeChecked();
  await expect(setrakian).not.toBeChecked();
});

test('ACC-VOICE-183-DEFAULT-READY: the unconfigured row radio is disabled and a click sends no request', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  voice.profiles.partless = {
    source: 'clone',
    clip: 'partless-clip',
    speed: 1,
    enhance: true,
    normalise: true,
    ref_enhance: false
  };
  await open(page, baseURL, voice);
  const radio = page.locator(
    `${PROFILE_ROW}[data-profile="partless"] .jp-Dictation-profileDefault input`
  );
  await expect(radio).toBeDisabled();
  // A configured row keeps the choice.
  await expect(
    page.locator(
      `${PROFILE_ROW}[data-profile="setrakian"] .jp-Dictation-profileDefault input`
    )
  ).toBeEnabled();

  // force: Playwright treats a label with a disabled control as disabled and would wait forever.
  await page
    .locator(
      `${PROFILE_ROW}[data-profile="partless"] .jp-Dictation-profileDefault`
    )
    .click({ force: true });
  await expect(radio).not.toBeChecked();
  await page.waitForTimeout(250);
  expect(voice.saved).toEqual([]);
});

/** The status chip of a profile row (ACC-VOICE-152). */
const statusChip = (page: IJupyterLabPageFixture, name: string) =>
  page.locator(
    `${PROFILE_ROW}[data-profile="${name}"] .jp-Dictation-profileStatus`
  );

test('ACC-VOICE-150-PROFILE-STATUS: profiles listed by the test server show a ready and an unconfigured chip', async ({
  page,
  baseURL
}) => {
  const profiles = `${baseURL}/jupyterlab-dictation-extension/voice/profiles`;
  try {
    for (const data of [
      { name: 'status-ready', preset: 'anna' },
      { name: 'status-bare' }
    ]) {
      expect((await page.request.post(profiles, { data })).ok()).toBe(true);
    }
    const listed = await (await page.request.get(profiles)).json();
    expect(listed['status-ready'].status).toBe('ready');
    expect(listed['status-bare'].status).toBe('unconfigured');

    await open(page, baseURL);

    await expect(statusChip(page, 'status-ready')).toHaveText('ready');
    await expect(statusChip(page, 'status-ready')).toHaveAttribute(
      'data-status',
      'ready'
    );
    await expect(statusChip(page, 'status-bare')).toHaveText('unconfigured');
    await expect(statusChip(page, 'status-bare')).toHaveAttribute(
      'data-status',
      'unconfigured'
    );
  } finally {
    for (const name of ['status-ready', 'status-bare']) {
      await page.request.delete(`${profiles}/${name}`);
    }
  }
});

test('ACC-VOICE-151-UNCONFIGURED-REFUSED: selecting an unconfigured row disables Play, and a click on Play speaks nothing', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  voice.profiles.partless = {
    source: 'clone',
    clip: 'partless-clip',
    speed: 1,
    enhance: true,
    normalise: true,
    ref_enhance: false
  };
  await open(page, baseURL, voice);
  await expect(page.locator(PLAY)).toHaveAttribute('aria-disabled', 'false');

  await page
    .locator(
      `${PROFILE_ROW}[data-profile="partless"] .jp-Dictation-profileSelect`
    )
    .click();

  await expect(page.locator(`${CARD} .jp-Dictation-voiceSelected`)).toHaveText(
    'Selected profile: partless - unconfigured'
  );
  await expect(page.locator(PLAY)).toHaveAttribute('aria-disabled', 'true');
  // force: Playwright waits for an aria-disabled button to become enabled before a click.
  await page.locator(PLAY).click({ force: true });
  await page.waitForTimeout(500);
  expect(voice.spoken).toEqual([]);
});

test('ACC-VOICE-152-UNCONFIGURED-ROW: each row shows its ready or unconfigured status chip', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  voice.profiles.bare = { speed: 1, enhance: true, normalise: true };
  await open(page, baseURL, voice);

  for (const name of ['setrakian', 'dijkstra', 'avasarala']) {
    await expect(statusChip(page, name)).toHaveText('ready');
    await expect(statusChip(page, name)).toHaveAttribute(
      'data-status',
      'ready'
    );
  }
  await expect(statusChip(page, 'bare')).toHaveText('unconfigured');
  await expect(statusChip(page, 'bare')).toHaveAttribute(
    'data-status',
    'unconfigured'
  );
});

test('ACC-VOICE-254-STATUS-FIRST: the status chip is the first element of the row tail, left of the Default radio', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const profiled = page.locator(`${PROFILE_ROW}[data-profile="avasarala"]`);
  const head = profiled.locator('.jp-Dictation-profileHead');
  const tail = profiled.locator('.jp-Dictation-profileTail');
  const radio = profiled.locator('.jp-Dictation-profileDefault input');
  await expect(head.locator(':scope > *').last()).toHaveClass(
    'jp-Dictation-profileTail'
  );
  await expect(tail.locator(':scope > *').first()).toHaveClass(
    'jp-Dictation-profileStatus'
  );

  const [defaultRadio, chip] = await Promise.all([
    radio.boundingBox(),
    statusChip(page, 'avasarala').boundingBox()
  ]);
  expect(defaultRadio).not.toBeNull();
  expect(chip).not.toBeNull();
  expect(chip!.x + chip!.width).toBeLessThanOrEqual(defaultRadio!.x);

  // At the 320 px card minimum the tail wraps below the select, the chip still left of
  // the actions and on their line.
  await page.locator(BOARD).evaluate(node => {
    (node as HTMLElement).style.width = '320px';
  });
  await profiled.scrollIntoViewIfNeeded();
  const [select, narrowActions, narrowChip] = await Promise.all([
    profiled.locator('.jp-Dictation-profileSelect').boundingBox(),
    profiled.locator('.jp-Dictation-profileActions').boundingBox(),
    statusChip(page, 'avasarala').boundingBox()
  ]);
  expect(select).not.toBeNull();
  expect(narrowActions).not.toBeNull();
  expect(narrowChip).not.toBeNull();
  expect(narrowActions!.y).toBeGreaterThanOrEqual(
    select!.y + select!.height - 1
  );
  expect(narrowChip!.x + narrowChip!.width).toBeLessThanOrEqual(
    narrowActions!.x
  );
  expect(narrowChip!.y).toBeLessThan(narrowActions!.y + narrowActions!.height);
  expect(narrowActions!.y).toBeLessThan(narrowChip!.y + narrowChip!.height);
});

test('ACC-VOICE-212-SOFT-CHIP: the status is a soft chip - state-colour text on a 15% fill, no uppercase, no border, 11px with a 6px dot', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  voice.profiles.bare = { speed: 1, enhance: true, normalise: true };
  await open(page, baseURL, voice);

  const style = (name: string) =>
    statusChip(page, name).evaluate(el => {
      const css = getComputedStyle(el);
      // A theme variable resolved to the colour it computes to beside the chip.
      const resolve = (variable: string) => {
        const probe = document.createElement('span');
        probe.style.color = `var(${variable})`;
        el.parentElement!.appendChild(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
      };
      // The chip's own fill declaration, computed by the browser beside it.
      const fill = (variable: string) => {
        const probe = document.createElement('span');
        probe.style.background = `color-mix(in srgb, var(${variable}) 15%, transparent)`;
        el.parentElement!.appendChild(probe);
        const color = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return color;
      };
      const dot = el.querySelector<HTMLElement>(
        '.jp-Dictation-profileStatusDot'
      )!;
      const dotCss = getComputedStyle(dot);
      return {
        background: css.backgroundColor,
        color: css.color,
        transform: css.textTransform,
        border: css.borderTopWidth,
        size: css.fontSize,
        radius: css.borderTopLeftRadius,
        dotWidth: dotCss.width,
        dotHeight: dotCss.height,
        dotBackground: dotCss.backgroundColor,
        success: resolve('--jp-success-color1'),
        warn: resolve('--jp-warn-color1'),
        successFill: fill('--jp-success-color1'),
        warnFill: fill('--jp-warn-color1')
      };
    });

  const ready = await style('setrakian');
  const bare = await style('bare');
  for (const chip of [ready, bare]) {
    expect(chip.transform).toBe('none');
    expect(chip.border).toBe('0px');
    expect(chip.size).toBe('11px');
    expect(chip.radius).toBe('2px');
    expect(chip.dotWidth).toBe('6px');
    expect(chip.dotHeight).toBe('6px');
    expect(chip.dotBackground).toBe(chip.color);
  }
  expect(ready.color).toBe(ready.success);
  expect(ready.background).toBe(ready.successFill);
  expect(bare.color).toBe(bare.warn);
  expect(bare.background).toBe(bare.warnFill);
  expect(ready.success).not.toBe(ready.warn);
});

test('ACC-VOICE-174-SAVE-SPINNER: with a mocked slow preparation, Save shows the turning spinner and its step on the saved row and disables Play; a failure gives way to the error; once ready the spinner goes and Play enables', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  voice.prepareStep = 'Loading the voice models';
  await open(page, baseURL, voice);
  const profiled = page.locator(`${PROFILE_ROW}[data-profile="avasarala"]`);
  const spinner = profiled.locator('.jp-Dictation-spinner');
  const ring = spinner.locator('.jp-Dictation-spinnerRing');
  const speed = page.locator(`${EDITOR} .jp-Dictation-voiceSpeedInput`);
  const save = page.locator(`${EDITOR} .jp-Dictation-profileSave`);
  await profiled.locator('.jp-Dictation-profileSelect').click();
  await expect(spinner).toBeHidden();
  await expect(page.locator(PLAY)).toHaveAttribute('aria-disabled', 'false');

  await speed.fill('1.5');
  await save.click();

  await expect(spinner).toBeVisible();
  await expect(spinner).toHaveText('Loading the voice models');
  await expect(spinner).toHaveAttribute('role', 'status');
  await expect(ring).toBeVisible();
  await expect(ring).toHaveCSS('animation-name', 'jp-dictation-spin');
  await expect(ring).toHaveCSS('width', '14px');
  // The step and the profile name show whole: the spinner never cuts them.
  const whole = (locator: Locator) =>
    locator.evaluate(el => el.scrollWidth <= el.clientWidth);
  const words = spinner.locator('.jp-Dictation-spinnerText');
  expect(await whole(words)).toBe(true);
  expect(await whole(profiled.locator('.jp-Dictation-profileName'))).toBe(true);
  await expect(
    page.locator(
      `${PROFILE_ROW}[data-profile="setrakian"] .jp-Dictation-spinner`
    )
  ).toBeHidden();
  await expect(page.locator(PLAY)).toHaveAttribute('aria-disabled', 'true');
  // force: Playwright waits for an aria-disabled button to become enabled before a click.
  await page.locator(PLAY).click({ force: true });
  await page.waitForTimeout(500);
  expect(voice.spoken).toEqual([]);

  voice.prepare('avasarala', 'failed', null, 'the voice worker exited');
  await expect(spinner).toHaveText(
    'Voice preparation failed: the voice worker exited'
  );
  expect(await whole(words)).toBe(true);
  await expect(ring).toBeHidden();
  await expect(page.locator(PLAY)).toHaveAttribute('aria-disabled', 'false');

  // A new Save prepares again; once ready the spinner goes and Play speaks the profile.
  await speed.fill('1.6');
  await save.click();
  await expect(spinner).toHaveText('Loading the voice models');
  await expect(page.locator(PLAY)).toHaveAttribute('aria-disabled', 'true');
  voice.prepare('avasarala', 'ready', null);
  await expect(spinner).toBeHidden();
  await expect(page.locator(PLAY)).toHaveAttribute('aria-disabled', 'false');
  await page.locator(PLAY).click();
  await expect
    .poll(() => voice.spoken)
    .toEqual([
      {
        text: SAMPLE,
        profile: 'avasarala',
        preset: 'alba',
        speed: 1.6,
        pitch: 1,
        enhance: false,
        normalise: false
      }
    ]);
});

test('ACC-VOICE-217-UNSAVED-MARK: the mark is visible in the list and clears after Save', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const profiled = page.locator(`${PROFILE_ROW}[data-profile="avasarala"]`);
  const mark = profiled.locator('.jp-Dictation-profileUnsaved');
  await expect(mark).toBeHidden();

  await profiled.locator('.jp-Dictation-profileSelect').click();
  await page.locator(`${EDITOR} .jp-Dictation-voiceSpeedInput`).fill('1.5');
  await expect(mark).toBeVisible();
  await expect(mark).toHaveText('Unsaved changes');
  // The mark belongs to the selected row alone.
  await expect(
    page.locator(
      `${PROFILE_ROW}[data-profile="setrakian"] .jp-Dictation-profileUnsaved`
    )
  ).toBeHidden();

  await page.locator(`${EDITOR} .jp-Dictation-profileSave`).click();
  await expect.poll(() => voice.profileSaves.length).toBe(1);
  await expect(mark).toBeHidden();
});

test('ACC-VOICE-218-PROCESS-SPINNER: the spinner shows in the list while processing', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const profiled = page.locator(`${PROFILE_ROW}[data-profile="avasarala"]`);
  const spinner = profiled.locator('.jp-Dictation-spinner');
  const save = page.locator(`${EDITOR} .jp-Dictation-profileSave`);
  await profiled.locator('.jp-Dictation-profileSelect').click();
  await expect(spinner).toBeHidden();

  let release: () => void = () => undefined;
  voice.hold = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.locator(`${EDITOR} .jp-Dictation-voiceSpeedInput`).fill('1.5');
  await save.click();

  // The request is still in flight, so the row shows the save itself.
  await expect(spinner).toBeVisible();
  await expect(spinner).toHaveText('Saving the profile');

  // Once the save answers, its preparation step shows.
  voice.prepareStep = 'Cleaning the reference clip';
  release();
  await expect(spinner).toHaveText('Cleaning the reference clip');

  voice.prepare('avasarala', 'ready', null);
  await expect(spinner).toBeHidden();
});

test('ACC-VOICE-219-RENAME: the list shows the new name after a rename', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  await page
    .locator(
      `${PROFILE_ROW}[data-profile="avasarala"] .jp-Dictation-profileSelect`
    )
    .click();
  await page.locator(`${EDITOR} .jp-Dictation-profileRename`).click();

  const rename = page.locator(`${EDITOR} .jp-Dictation-profileRenameInput`);
  await expect(rename).toBeVisible();
  await expect(rename).toHaveAttribute('aria-label', 'Rename profile to');
  await rename.fill('avasarala-two');
  await rename.press('Enter');

  await expect(
    page.locator(`${PROFILE_ROW}[data-profile="avasarala-two"]`)
  ).toBeVisible();
  await expect(
    page.locator(`${PROFILE_ROW}[data-profile="avasarala"]`)
  ).toHaveCount(0);
  await expect(
    page.locator(`${EDITOR} .jp-Dictation-profileCaption`)
  ).toHaveText('Editing avasarala-two');
  await expect
    .poll(() => voice.renames)
    .toEqual([{ name: 'avasarala', newName: 'avasarala-two' }]);
});

test('ACC-VOICE-166-ALWAYS-DEFAULT: deleting the marked default marks the next row default without a reload', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const radio = (name: string) =>
    page.locator(
      `${PROFILE_ROW}[data-profile="${name}"] .jp-Dictation-profileDefault input`
    );
  await expect(radio('setrakian')).toBeChecked();
  const remove = page.locator(
    `${PROFILE_ROW}[data-profile="setrakian"] .jp-Dictation-profileDelete`
  );

  await remove.click();
  // The card ignores a second click inside the double-click guard, so wait it out.
  await page.waitForTimeout(700);
  await remove.click();

  await expect.poll(() => voice.deletes).toEqual(['setrakian']);
  await expect(radio('dijkstra')).toBeChecked();
  await expect(radio('avasarala')).not.toBeChecked();
  expect(voice.defaults.default_profile).toBe('dijkstra');
});

test('ACC-VOICE-124-PROFILE-ROWS: Delete arms to Confirm and removes the profile on the second click', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const rows = page.locator(PROFILE_ROW);
  const remove = page.locator(
    `${PROFILE_ROW}[data-profile="dijkstra"] .jp-Dictation-profileDelete`
  );
  await remove.click();
  await expect(remove).toHaveText('Confirm');
  await expect(remove).toHaveClass(/jp-mod-confirm/);
  await expect(remove).toHaveAttribute(
    'aria-label',
    'Confirm deleting profile dijkstra'
  );
  await expect(rows).toHaveCount(3);

  // The card ignores a second click inside the double-click guard, so wait it out.
  await page.waitForTimeout(700);
  await remove.click();
  await expect.poll(() => voice.deletes).toEqual(['dijkstra']);
  await expect(rows).toHaveCount(2);
  await expect(
    page.locator(`${PROFILE_ROW}[data-profile="dijkstra"]`)
  ).toHaveCount(0);
  await expect(page.locator(`${CARD} .jp-Dictation-profileCount`)).toHaveText(
    '2'
  );
});

test('ACC-VOICE-213-DELETE-ICON: Delete is a 24px ghost icon button showing the stock delete icon at rest and the word Confirm when armed', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const remove = page.locator(
    `${PROFILE_ROW}[data-profile="dijkstra"] .jp-Dictation-profileDelete`
  );
  await expect(remove.locator('svg')).toHaveCount(1);
  await expect(remove).toHaveAttribute('aria-label', 'Delete profile dijkstra');
  const [width, height, background, border] = await remove.evaluate(el => {
    const style = getComputedStyle(el);
    return [
      style.width,
      style.height,
      style.backgroundColor,
      style.borderTopWidth
    ];
  });
  expect(width).toBe('24px');
  expect(height).toBe('24px');
  expect(background).toBe('rgba(0, 0, 0, 0)');
  expect(border).toBe('0px');

  await remove.click();
  await expect(remove).toHaveText('Confirm');
  await expect(remove.locator('svg')).toHaveCount(0);
});

test('ACC-VOICE-124-PROFILE-ROWS: a long profile name ellipsises inside the row at 320 px and the actions wrap below it', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  const longName = 'a-very-long-profile-name-that-does-not-fit-the-row';
  voice.profiles[longName] = {
    source: 'predefined',
    preset: 'anna',
    speed: 1,
    enhance: true,
    normalise: true
  };
  voice.defaults.default_profile = longName;
  await open(page, baseURL, voice);
  // The board's narrowest track is 320px; constraining the browser viewport would squeeze
  // the main area to nothing instead of narrowing the card.
  await page.locator(BOARD).evaluate(node => {
    (node as HTMLElement).style.width = '320px';
  });

  const profiled = page.locator(`${PROFILE_ROW}[data-profile="${longName}"]`);
  await profiled.scrollIntoViewIfNeeded();
  const [name, actions, select] = await Promise.all([
    profiled.locator('.jp-Dictation-profileName').boundingBox(),
    profiled.locator('.jp-Dictation-profileActions').boundingBox(),
    profiled.locator('.jp-Dictation-profileSelect').boundingBox()
  ]);
  expect(name).not.toBeNull();
  expect(actions).not.toBeNull();
  // The name is cut inside its select; the actions sit on the second line under it.
  expect(name!.x + name!.width).toBeLessThanOrEqual(
    select!.x + select!.width + 1
  );
  expect(actions!.y).toBeGreaterThanOrEqual(select!.y + select!.height - 1);
  expect(
    await profiled.evaluate(node => node.scrollWidth - node.clientWidth)
  ).toBeLessThanOrEqual(1);
});

test('ACC-VOICE-179-NARROW-ROWS: at the 320 px card minimum every name keeps its first 8 characters, the actions move to a second line and no chip overlaps a radio', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  voice.profiles['a-very-long-profile-name-that-does-not-fit-the-row'] = {
    source: 'predefined',
    preset: 'anna',
    speed: 1,
    enhance: true,
    normalise: true
  };
  voice.profiles.partless = {
    source: 'clone',
    clip: 'partless-clip',
    speed: 1,
    enhance: true,
    normalise: true,
    ref_enhance: false
  };
  await open(page, baseURL, voice);
  await page.locator(BOARD).evaluate(node => {
    (node as HTMLElement).style.width = '320px';
  });

  const rows = page.locator(PROFILE_ROW);
  const count = await rows.count();
  expect(count).toBe(5);
  for (let index = 0; index < count; index++) {
    const profiled = rows.nth(index);
    await profiled.scrollIntoViewIfNeeded();
    const layout = await profiled.evaluate(row => {
      const name = row.querySelector<HTMLElement>('.jp-Dictation-profileName')!;
      const actions = row.querySelector<HTMLElement>(
        '.jp-Dictation-profileActions'
      )!;
      const select = row.querySelector<HTMLElement>(
        '.jp-Dictation-profileSelect'
      )!;
      const chip = row.querySelector<HTMLElement>(
        '.jp-Dictation-profileStatus'
      )!;
      // The readable width of the first 8 characters, in the name's own rendered font.
      const text = name.firstChild as Text;
      const range = document.createRange();
      range.setStart(text, 0);
      range.setEnd(text, Math.min(8, text.length));
      const first8 = range.getBoundingClientRect().width;
      // No status chip of any row may cover any Default radio.
      const chipBox = chip.getBoundingClientRect();
      const overlaps = Array.from(
        document.querySelectorAll<HTMLElement>(
          '.jp-Dictation-profileDefault input'
        )
      ).some(radio => {
        const box = radio.getBoundingClientRect();
        return !(
          chipBox.right <= box.left ||
          chipBox.left >= box.right ||
          chipBox.bottom <= box.top ||
          chipBox.top >= box.bottom
        );
      });
      return {
        whole: name.scrollWidth <= name.clientWidth + 1,
        width: name.getBoundingClientRect().width,
        first8,
        wrapped:
          actions.getBoundingClientRect().top >=
          select.getBoundingClientRect().bottom - 1,
        overlaps,
        overflow: row.scrollWidth - row.clientWidth
      };
    });
    // The name is whole, or cut no shorter than its first 8 characters.
    expect(layout.whole || layout.width >= layout.first8).toBe(true);
    // The actions are on a second line under the name instead of squeezing it.
    expect(layout.wrapped).toBe(true);
    expect(layout.overlaps).toBe(false);
    expect(layout.overflow).toBeLessThanOrEqual(1);
  }
});

test('ACC-VOICE-124-PROFILE-ROWS: New profile saves the saved defaults under the typed name and adds its row', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const rows = page.locator(PROFILE_ROW);
  await page.locator(`${CARD} .jp-Dictation-profileNew`).click();
  const addRow = page.locator(`${CARD} .jp-Dictation-profileAdd`);
  await expect(addRow).toBeVisible();
  const nameInput = addRow.locator('input');
  await expect(nameInput).toBeFocused();
  await nameInput.fill('lucinia');
  await addRow.locator('button').click();
  await expect
    .poll(() => voice.profileSaves)
    .toEqual([
      {
        name: 'lucinia',
        config: {
          source: 'predefined',
          preset: 'anna',
          speed: 1,
          pitch: 1,
          enhance: true,
          normalise: true
        }
      }
    ]);

  await expect(rows).toHaveCount(4);
  const added = page.locator(`${PROFILE_ROW}[data-profile="lucinia"]`);
  await expect(added).toHaveClass(/jp-mod-selected/);
  await expect(added.locator('.jp-Dictation-profileSummary')).toHaveText(
    'preset Anna - 1.0x - enhancer on'
  );
  await expect(
    page.locator(`${EDITOR} .jp-Dictation-profileCaption`)
  ).toHaveText('Editing lucinia');
  await expect(page.locator(`${CARD} .jp-Dictation-profileCount`)).toHaveText(
    '4'
  );
  await expect(addRow).toBeHidden();
});

test('ACC-VOICE-255-NEW-FRESH: with a styled profile selected, New profile clears the editor and style hint to the saved defaults, and Add saves the fresh config', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  voice.profiles.avasarala.pitch = 0.85;
  voice.profiles.avasarala.style = 'dry and precise';
  await open(page, baseURL, voice);
  const style = page.locator(`${EDITOR} textarea[aria-label="Style hint"]`);
  const preset = page.locator(`${EDITOR} select[aria-label="Preset"]`);
  const speed = page.locator(`${EDITOR} .jp-Dictation-voiceSpeedInput`);
  const pitch = page.locator(`${EDITOR} .jp-Dictation-voicePitchInput`);
  const enhance = page.locator(`${EDITOR} .jp-Dictation-voiceEnhance input`);
  const normalise = page
    .locator(`${EDITOR} label`, { hasText: 'Normalise' })
    .locator('input');
  const avasarala = page.locator(`${PROFILE_ROW}[data-profile="avasarala"]`);

  await avasarala.locator('.jp-Dictation-profileSelect').click();
  await expect(style).toHaveValue('dry and precise');
  await expect(preset).toHaveValue('alba');
  await expect(speed).toHaveValue('1.2');
  await expect(pitch).toHaveValue('0.85');
  await expect(enhance).not.toBeChecked();
  await expect(normalise).not.toBeChecked();

  await page.locator(`${CARD} .jp-Dictation-profileNew`).click();
  const addRow = page.locator(`${CARD} .jp-Dictation-profileAdd`);
  const nameInput = addRow.locator('input');
  await expect(addRow).toBeVisible();
  await expect(nameInput).toBeFocused();
  await expect(nameInput).toHaveValue('');
  await expect(
    page.locator(`${EDITOR} .jp-Dictation-profileCaption`)
  ).toHaveText('Editing new voice');
  await expect(style).toHaveValue('');
  await expect(page.locator(`${SOURCE}[value="predefined"]`)).toBeChecked();
  await expect(preset).toHaveValue('anna');
  await expect(speed).toHaveValue('1.0');
  await expect(pitch).toHaveValue('1.0');
  await expect(enhance).toBeChecked();
  await expect(normalise).toBeChecked();
  await expect(avasarala).not.toHaveClass(/jp-mod-selected/);
  expect(voice.profiles.avasarala.style).toBe('dry and precise');

  await nameInput.fill('fresh');
  await addRow.locator('button').click();
  await expect
    .poll(() => voice.profileSaves)
    .toEqual([
      {
        name: 'fresh',
        config: {
          source: 'predefined',
          preset: 'anna',
          speed: 1,
          pitch: 1,
          enhance: true,
          normalise: true
        }
      }
    ]);
  const added = page.locator(`${PROFILE_ROW}[data-profile="fresh"]`);
  await expect(added).toHaveClass(/jp-mod-selected/);
  await expect(added.locator('.jp-Dictation-profileSummary')).toHaveText(
    'preset Anna - 1.0x - enhancer on'
  );
  await expect(
    page.locator(`${EDITOR} .jp-Dictation-profileCaption`)
  ).toHaveText('Editing fresh');
  // The previously selected profile keeps its stored style hint.
  await avasarala.locator('.jp-Dictation-profileSelect').click();
  await expect(style).toHaveValue('dry and precise');
});

test('ACC-VOICE-255-NEW-FRESH: clicking a profile row from a clean fresh draft switches at once and hides the name row', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const caption = page.locator(`${EDITOR} .jp-Dictation-profileCaption`);
  const prompt = page.locator(`${CARD} .jp-Dictation-profilePrompt`);
  const addRow = page.locator(`${CARD} .jp-Dictation-profileAdd`);
  const nameInput = addRow.locator('input');
  const avasarala = page.locator(`${PROFILE_ROW}[data-profile="avasarala"]`);

  await expect(caption).toHaveText('Editing setrakian');
  await page.locator(`${CARD} .jp-Dictation-profileNew`).click();
  await expect(addRow).toBeVisible();
  await nameInput.fill('copy');
  await avasarala.locator('.jp-Dictation-profileSelect').click();
  await expect(prompt).toBeHidden();
  await expect(caption).toHaveText('Editing avasarala');
  await expect(avasarala).toHaveClass(/jp-mod-selected/);
  await expect(addRow).toBeHidden();
  await expect(
    page.locator(`${EDITOR} .jp-Dictation-voiceSpeedInput`)
  ).toHaveValue('1.2');
  expect(voice.profileSaves).toEqual([]);
});

test('ACC-VOICE-128-REFENHANCE ACC-VOICE-129-OPTIONS-SAVE: Enhance reference shows for a cloned profile only, takes effect on Save with ref_enhance, and a reload shows it saved', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const option = page.locator(`${EDITOR} .jp-Dictation-voiceRefEnhance`);
  const toggle = option.locator('input');
  const dirty = page.locator(`${EDITOR} .jp-Dictation-profileDirty`);
  const save = page.locator(`${EDITOR} .jp-Dictation-profileSave`);

  // setrakian, the selected default, clones a clip.
  await expect(option).toBeVisible();
  await expect(option).toHaveText('Enhance reference clip (VoiceFixer)');
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await expect(dirty).toBeVisible();
  await expect(dirty).toHaveText('Unsaved changes');
  await expect(save).toBeEnabled();
  // Nothing is saved before Save.
  expect(voice.profileSaves).toEqual([]);
  await save.click();
  await expect
    .poll(() => voice.profileSaves)
    .toEqual([
      {
        name: 'setrakian',
        config: {
          source: 'clone',
          clip: 'setrakian-clip',
          candidate: 1,
          speed: 1,
          pitch: 1,
          enhance: true,
          normalise: true,
          ref_enhance: true
        }
      }
    ]);
  await expect(dirty).toBeHidden();

  await page.reload();
  await expect(page.locator(MIC)).toBeVisible();
  await page.locator(GEAR).click();
  await expect(page.locator(`${CARD} .jp-Dictation-voiceBody`)).toBeVisible();
  await expect(
    page.locator(`${EDITOR} .jp-Dictation-profileCaption`)
  ).toHaveText('Editing setrakian');
  await expect(toggle).toBeChecked();
  await expect(dirty).toBeHidden();

  // avasarala speaks a preset, which has no reference clip to enhance.
  await page
    .locator(
      `${PROFILE_ROW}[data-profile="avasarala"] .jp-Dictation-profileSelect`
    )
    .click();
  await expect(
    page.locator(`${EDITOR} .jp-Dictation-profileCaption`)
  ).toHaveText('Editing avasarala');
  await expect(option).toBeHidden();
});

test('ACC-VOICE-130-REFENHANCE-GATE: Play on a profile with reference enhancement and no VoiceFixer opens its licence dialog and speaks nothing until Accept and the download finish', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  voice.profiles.setrakian.ref_enhance = true;
  voice.status = {
    ...ready(),
    refenhancer: group('absent', REFENHANCER_TOTAL),
    refenhancer_licence_accepted: false
  };
  await open(page, baseURL, voice);
  await expect(
    row(page, 'refenhancer').locator('.jp-Dictation-voiceModelState')
  ).toHaveText('Not downloaded');

  await page.locator(PLAY).click();
  const dialog = page.locator('.jp-Dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.jp-Dictation-voiceDialogModel')).toHaveText(
    'VoiceFixer reference enhancer by Haohe Liu'
  );
  await expect(dialog.locator('.jp-Dictation-voiceCode')).toHaveText('MIT');
  await expect(dialog.locator('.jp-Dictation-voiceWeights')).toHaveText(
    'CC-BY-4.0'
  );
  // Refused with the dialog: no download and no speech before the acceptance.
  expect(voice.configured).toEqual([]);
  expect(voice.spoken).toEqual([]);

  const accept = dialog.locator('.jp-mod-accept');
  await expect(accept).toBeDisabled();
  await dialog.locator('.jp-Dictation-voiceAgree input').check();
  await accept.click();
  await expect
    .poll(() => voice.configured)
    .toEqual([{ model: 'refenhancer', accept_licence: true }]);
  // The download finishes and the Play speaks, with no second press (ACC-VOICE-180).
  await expect
    .poll(() => voice.spoken)
    .toEqual([
      {
        text: SAMPLE,
        profile: 'setrakian',
        clip: 'setrakian-clip',
        candidate: 1,
        ref_enhance: true,
        speed: 1,
        pitch: 1,
        enhance: true,
        normalise: true
      }
    ]);
});

test('ACC-VOICE-131-DISCARD-PROMPT: a row switch with unsaved edits asks first; Keep editing keeps the edits and the selection, Discard changes loads the other row', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const caption = page.locator(`${EDITOR} .jp-Dictation-profileCaption`);
  const speed = page.locator(`${EDITOR} .jp-Dictation-voiceSpeedInput`);
  const dirty = page.locator(`${EDITOR} .jp-Dictation-profileDirty`);
  const prompt = page.locator(`${CARD} .jp-Dictation-profilePrompt`);
  const setrakian = page.locator(`${PROFILE_ROW}[data-profile="setrakian"]`);
  const avasarala = page.locator(`${PROFILE_ROW}[data-profile="avasarala"]`);

  await expect(caption).toHaveText('Editing setrakian');
  await speed.fill('1.5');
  await expect(dirty).toBeVisible();
  await avasarala.locator('.jp-Dictation-profileSelect').click();
  await expect(prompt).toBeVisible();
  await expect(prompt.locator('.jp-Dictation-profilePromptText')).toHaveText(
    'Unsaved changes to setrakian.'
  );

  await prompt.getByRole('button', { name: 'Keep editing' }).click();
  await expect(prompt).toBeHidden();
  await expect(caption).toHaveText('Editing setrakian');
  await expect(setrakian).toHaveClass(/jp-mod-selected/);
  await expect(avasarala).not.toHaveClass(/jp-mod-selected/);
  await expect(speed).toHaveValue('1.5');
  await expect(dirty).toBeVisible();

  await avasarala.locator('.jp-Dictation-profileSelect').click();
  await expect(prompt).toBeVisible();
  await prompt.getByRole('button', { name: 'Discard changes' }).click();
  await expect(prompt).toBeHidden();
  await expect(caption).toHaveText('Editing avasarala');
  await expect(avasarala).toHaveClass(/jp-mod-selected/);
  await expect(speed).toHaveValue('1.2');
  await expect(dirty).toBeHidden();
  expect(voice.profileSaves).toEqual([]);
});

test('ACC-VOICE-131-DISCARD-PROMPT: a dirty fresh New profile draft asks before a row switch or another New profile click, Keep editing keeps it, and Discard resets it and clears the old row mark', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const caption = page.locator(`${EDITOR} .jp-Dictation-profileCaption`);
  const dirty = page.locator(`${EDITOR} .jp-Dictation-profileDirty`);
  const prompt = page.locator(`${CARD} .jp-Dictation-profilePrompt`);
  const promptText = prompt.locator('.jp-Dictation-profilePromptText');
  const speed = page.locator(`${EDITOR} .jp-Dictation-voiceSpeedInput`);
  const style = page.locator(`${EDITOR} textarea[aria-label="Style hint"]`);
  const newProfile = page.locator(`${CARD} .jp-Dictation-profileNew`);
  const addRow = page.locator(`${CARD} .jp-Dictation-profileAdd`);
  const nameInput = addRow.locator('input');
  const avasarala = page.locator(`${PROFILE_ROW}[data-profile="avasarala"]`);
  const setrakian = page.locator(`${PROFILE_ROW}[data-profile="setrakian"]`);
  const avasaralaMark = avasarala.locator('.jp-Dictation-profileUnsaved');

  await expect(caption).toHaveText('Editing setrakian');
  await avasarala.locator('.jp-Dictation-profileSelect').click();
  await expect(caption).toHaveText('Editing avasarala');
  await speed.fill('1.5');
  await expect(dirty).toBeVisible();
  await expect(avasaralaMark).toBeVisible();

  // Discarding an edited profile through New profile opens the fresh editor and clears the mark.
  await newProfile.click();
  await expect(prompt).toBeVisible();
  await expect(promptText).toHaveText('Unsaved changes to avasarala.');
  await prompt.getByRole('button', { name: 'Discard changes' }).click();
  await expect(prompt).toBeHidden();
  await expect(addRow).toBeVisible();
  await expect(nameInput).toBeFocused();
  await expect(caption).toHaveText('Editing new voice');
  await expect(dirty).toBeHidden();
  await expect(avasaralaMark).toBeHidden();

  // Editing the fresh draft is an unsaved change, and switching to a row asks first.
  await style.fill('dry and precise');
  await nameInput.fill('fresh');
  await expect(dirty).toBeVisible();
  await setrakian.locator('.jp-Dictation-profileSelect').click();
  await expect(prompt).toBeVisible();
  await expect(promptText).toHaveText('Unsaved changes to new voice.');
  await expect(
    prompt.getByRole('button', { name: 'Keep editing' })
  ).toBeFocused();
  await expect(addRow).toBeVisible();
  await expect(caption).toHaveText('Editing new voice');

  await prompt.getByRole('button', { name: 'Keep editing' }).click();
  await expect(prompt).toBeHidden();
  await expect(addRow).toBeVisible();
  await expect(nameInput).toHaveValue('fresh');
  await expect(style).toHaveValue('dry and precise');
  await expect(caption).toHaveText('Editing new voice');
  await expect(dirty).toBeVisible();
  await expect(setrakian).not.toHaveClass(/jp-mod-selected/);

  // Discard on a row click loads the clicked row and hides the name row.
  await setrakian.locator('.jp-Dictation-profileSelect').click();
  await expect(prompt).toBeVisible();
  await expect(promptText).toHaveText('Unsaved changes to new voice.');
  await prompt.getByRole('button', { name: 'Discard changes' }).click();
  await expect(prompt).toBeHidden();
  await expect(caption).toHaveText('Editing setrakian');
  await expect(setrakian).toHaveClass(/jp-mod-selected/);
  await expect(addRow).toBeHidden();
  await expect(dirty).toBeHidden();

  // A second New profile click while the fresh draft is dirty asks and Discard resets it.
  await newProfile.click();
  await expect(addRow).toBeVisible();
  await expect(nameInput).toHaveValue('');
  await expect(caption).toHaveText('Editing new voice');
  await nameInput.fill('fresh');
  await speed.fill('1.5');
  await expect(dirty).toBeVisible();
  await newProfile.click();
  await expect(prompt).toBeVisible();
  await expect(promptText).toHaveText('Unsaved changes to new voice.');
  await prompt.getByRole('button', { name: 'Discard changes' }).click();
  await expect(prompt).toBeHidden();
  await expect(addRow).toBeVisible();
  await expect(nameInput).toHaveValue('');
  await expect(nameInput).toBeFocused();
  await expect(style).toHaveValue('');
  await expect(speed).toHaveValue('1.0');
  await expect(caption).toHaveText('Editing new voice');
  await expect(dirty).toBeHidden();
  expect(voice.profileSaves).toEqual([]);
});

test('ACC-VOICE-132-EMPTY-STATE: with no profiles the editor is live on the saved defaults, Play speaks the server default, and New profile saves the chosen source as the new row', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  voice.profiles = {};
  delete voice.defaults.default_profile;
  await open(page, baseURL, voice);
  await expect(page.locator(PROFILE_ROW)).toHaveCount(0);
  await expect(
    page.locator(
      `${CARD} .jp-Dictation-voiceProfiles > .jp-Dictation-voiceNote`
    )
  ).toHaveText('Set the voice, then save it with New profile.');
  for (const control of await page.locator(SOURCE).all()) {
    await expect(control).toBeEnabled();
  }
  await expect(page.locator(`${SOURCE}[value="predefined"]`)).toBeChecked();
  await expect(
    page.locator(`${EDITOR} select[aria-label="Preset"]`)
  ).toHaveValue('anna');
  // New profile saves the editor; Save has no profile to write to and is hidden.
  const save = page.locator(`${EDITOR} .jp-Dictation-profileSave`);
  await expect(save).toBeHidden();

  await page.locator(`${SOURCE}[value="describe"]`).check();
  await page
    .locator(`${EDITOR} textarea[aria-label="Description"]`)
    .fill('a calm narrator');
  await page.locator(PLAY).click();
  await expect
    .poll(() => voice.spoken)
    .toEqual([
      {
        text: SAMPLE,
        describe: 'a calm narrator',
        speed: 1,
        pitch: 1,
        enhance: true,
        normalise: true
      }
    ]);

  await page.locator(`${CARD} .jp-Dictation-profileNew`).click();
  const addRow = page.locator(`${CARD} .jp-Dictation-profileAdd`);
  await addRow.locator('input').fill('naomi');
  await addRow.locator('button').click();
  await expect
    .poll(() => voice.profileSaves)
    .toEqual([
      {
        name: 'naomi',
        config: {
          source: 'describe',
          description: 'a calm narrator',
          speed: 1,
          pitch: 1,
          enhance: true,
          normalise: true
        }
      }
    ]);
  const added = page.locator(`${PROFILE_ROW}[data-profile="naomi"]`);
  await expect(page.locator(PROFILE_ROW)).toHaveCount(1);
  await expect(added).toHaveClass(/jp-mod-selected/);
  await expect(added.locator('.jp-Dictation-profileSummary')).toHaveText(
    'described voice - 1.0x - enhancer on'
  );
  await expect(
    page.locator(`${EDITOR} .jp-Dictation-profileCaption`)
  ).toHaveText('Editing naomi');
  await expect(save).toBeVisible();
});

test('ACC-VOICE-184-CALM-STATES: in both themes Unsaved changes uses the normal text colour at 4.5:1, the discard prompt the warn colour and the needed Upload clip mark the brand colour, and the aria-invalid mark stays', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  // A described profile with no clip makes the switch to Cloned clip the marked next step.
  voice.profiles = { ...voice.profiles, narrator: { ...NARRATOR } };
  voice.defaults = { ...voice.defaults, default_profile: 'narrator' };
  await open(page, baseURL, voice);
  const dirty = page.locator(`${EDITOR} .jp-Dictation-profileDirty`);
  const prompt = page.locator(`${CARD} .jp-Dictation-profilePrompt`);
  const upload = page
    .locator(`${EDITOR} [data-source-field="clone"] button`)
    .filter({ hasText: 'Upload clip' });

  // A normal edit, and the next-step mark of a Cloned clip with no clip.
  await page.locator(`${EDITOR} .jp-Dictation-voiceEnhance input`).uncheck();
  await page.locator(`${SOURCE}[value="clone"]`).check();
  await expect(dirty).toBeVisible();
  await expect(upload).toHaveAttribute('aria-invalid', 'true');

  for (const theme of ['JupyterLab Dark', 'JupyterLab Light']) {
    await page.theme.setTheme(theme);
    await expect(dirty).toBeVisible();

    // The label's colour, and its contrast against the first painted surface behind it.
    const label = await dirty.evaluate(element => {
      const probe = (variable: string) => {
        const span = document.createElement('span');
        span.style.color = `var(${variable})`;
        element.parentElement!.appendChild(span);
        const colour = getComputedStyle(span).color;
        span.remove();
        return colour;
      };
      const rgb = (colour: string) =>
        colour
          .match(/[\d.]+/g)!
          .slice(0, 3)
          .map(Number);
      const luminance = (colour: number[]) => {
        const [r, g, b] = colour.map(value => {
          const channel = value / 255;
          return channel <= 0.03928
            ? channel / 12.92
            : Math.pow((channel + 0.055) / 1.055, 2.4);
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      let node: Element | null = element;
      let surface = 'rgba(0, 0, 0, 0)';
      while (node && surface === 'rgba(0, 0, 0, 0)') {
        surface = getComputedStyle(node).backgroundColor;
        node = node.parentElement;
      }
      const [light, dark] = [
        luminance(rgb(getComputedStyle(element).color)),
        luminance(rgb(surface))
      ].sort((a, b) => b - a);
      return {
        colour: getComputedStyle(element).color,
        normal: probe('--jp-ui-font-color1'),
        contrast: (light + 0.05) / (dark + 0.05)
      };
    });
    expect(label.colour, theme).toBe(label.normal);
    expect(label.contrast, theme).toBeGreaterThanOrEqual(4.5);

    // A row switch with unsaved edits asks first; the prompt warns.
    await page
      .locator(
        `${PROFILE_ROW}[data-profile="avasarala"] .jp-Dictation-profileSelect`
      )
      .click();
    await expect(prompt).toBeVisible();
    const warning = await prompt.evaluate(element => {
      const probe = (variable: string) => {
        const span = document.createElement('span');
        span.style.color = `var(${variable})`;
        element.parentElement!.appendChild(span);
        const colour = getComputedStyle(span).color;
        span.remove();
        return colour;
      };
      return {
        border: getComputedStyle(element).borderLeftColor,
        warn: probe('--jp-warn-color1')
      };
    });
    expect(warning.border, theme).toBe(warning.warn);
    await prompt.getByRole('button', { name: 'Keep editing' }).click();
    await expect(prompt).toBeHidden();

    const mark = await upload.evaluate(element => {
      const probe = (variable: string) => {
        const span = document.createElement('span');
        span.style.color = `var(${variable})`;
        element.parentElement!.appendChild(span);
        const colour = getComputedStyle(span).color;
        span.remove();
        return colour;
      };
      return {
        border: getComputedStyle(element).borderTopColor,
        brand: probe('--jp-brand-color1')
      };
    });
    expect(mark.border, theme).toBe(mark.brand);
  }
});

test('ACC-VOICE-185-ONE-PRIMARY: Save is outlined like New profile while Play alone is filled with the brand colour, in both themes', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const save = page.locator(`${EDITOR} .jp-Dictation-profileSave`);
  const play = page.locator(PLAY);
  const newProfile = page.locator(`${CARD} .jp-Dictation-profileNew`);
  const read = (locator: typeof save) =>
    locator.evaluate(element => {
      const probe = (variable: string) => {
        const span = document.createElement('span');
        span.style.color = `var(${variable})`;
        element.parentElement!.appendChild(span);
        const colour = getComputedStyle(span).color;
        span.remove();
        return colour;
      };
      return {
        background: getComputedStyle(element).backgroundColor,
        brand: probe('--jp-brand-color1')
      };
    });

  for (const theme of ['JupyterLab Dark', 'JupyterLab Light']) {
    await page.theme.setTheme(theme);
    const [saveStyle, playStyle, newStyle] = await Promise.all([
      read(save),
      read(play),
      read(newProfile)
    ]);
    expect(saveStyle.background, theme).toBe(newStyle.background);
    expect(saveStyle.background, theme).not.toBe(saveStyle.brand);
    expect(playStyle.background, theme).toBe(playStyle.brand);
  }
});

test('ACC-VOICE-186-PRESET-WORDS: the Anna and Alba picker entries read female and carry no history words', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const preset = page.locator(`${EDITOR} select[aria-label="Preset"]`);

  await expect(preset.locator('option[value="anna"]')).toHaveText(
    'Anna - female - female'
  );
  await expect(preset.locator('option[value="alba"]')).toHaveText(
    'Alba - female - female'
  );
});

test('ACC-VOICE-187-MODEL-FACTS: each row reads licence and size in the transcription form, and LavaSR and VoiceFixer name the option that needs them', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);

  await expect(
    row(page, 'core').locator('.jp-Dictation-voiceModelFacts')
  ).toHaveText('CC BY 4.0 weights · 615.0 MB');
  await expect(
    row(page, 'enhancer').locator('.jp-Dictation-voiceModelFacts')
  ).toHaveText('CC BY 4.0 weights · 56.5 MB · Enable enhancer');
  await expect(
    row(page, 'refenhancer').locator('.jp-Dictation-voiceModelFacts')
  ).toHaveText('CC BY 4.0 weights · 415.5 MB · Enhance reference clip');
});

test('ACC-VOICE-189-DARK-DIVIDERS: the row dividers and the line above the editor use the layout step that stays visible in both themes', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);

  for (const theme of ['JupyterLab Dark', 'JupyterLab Light']) {
    await page.theme.setTheme(theme);
    const divider = await page.evaluate(
      ({ card, editor }) => {
        const probe = (element: Element, variable: string) => {
          const span = document.createElement('span');
          span.style.color = `var(${variable})`;
          element.parentElement!.appendChild(span);
          const colour = getComputedStyle(span).color;
          span.remove();
          return colour;
        };
        const surface = document.querySelector(card)!;
        const row = document.querySelector(
          `${card} .jp-Dictation-voiceModel[data-group="enhancer"]`
        )!;
        const line = document.querySelector(editor)!;
        return {
          row: getComputedStyle(row).borderTopColor,
          editor: getComputedStyle(line).borderTopColor,
          layout2: probe(surface, '--jp-layout-color2'),
          border3: probe(surface, '--jp-border-color3'),
          background: getComputedStyle(surface).backgroundColor
        };
      },
      { card: CARD, editor: EDITOR }
    );
    expect(divider.row, theme).toBe(divider.layout2);
    expect(divider.editor, theme).toBe(divider.layout2);
    if (theme === 'JupyterLab Dark') {
      expect(divider.layout2, theme).not.toBe(divider.background);
    } else {
      // Light keeps the previous colour.
      expect(divider.layout2, theme).toBe(divider.border3);
    }
  }
});

test('ACC-VOICE-190-CANDIDATE-TIP: each candidate square shows its time range on hover as the title, equal to its accessible label', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  await page
    .locator(`${EDITOR} input.jp-Dictation-voiceFile`)
    .setInputFiles(WAV);
  const squares = page.locator(
    `${EDITOR} [data-source-field="clone"] [role="group"][aria-label="Reference candidate"] button`
  );
  await expect(squares).toHaveCount(3);

  const pairs = await squares.evaluateAll(elements =>
    elements.map(element => ({
      title: element.getAttribute('title'),
      label: element.getAttribute('aria-label')
    }))
  );
  for (const pair of pairs) {
    expect(pair.title).toMatch(/^Candidate \d, [\d.]+-[\d.]+ s$/);
    expect(pair.title).toBe(pair.label);
  }
});

test('ACC-VOICE-192-DOWNLOAD-BARS: each bar is a labelled progressbar with its value, and parallel bars start at the same x', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  voice.status = downloading();
  voice.status.enhancer = {
    ...group('running', ENHANCER_TOTAL),
    done: 42400017
  };
  await open(page, baseURL, voice);

  const core = row(page, 'core').locator('.jp-Dictation-voiceTrack');
  const enhancer = row(page, 'enhancer').locator('.jp-Dictation-voiceTrack');
  await expect(core).toHaveAttribute('role', 'progressbar');
  await expect(core).toHaveAttribute(
    'aria-label',
    'VelvetVoice small download'
  );
  await expect(core).toHaveAttribute('aria-valuenow', '33');
  await expect(enhancer).toHaveAttribute(
    'aria-label',
    'LavaSR enhancer download'
  );
  await expect(enhancer).toHaveAttribute('aria-valuenow', '75');

  const [one, other] = await Promise.all([
    core.boundingBox(),
    enhancer.boundingBox()
  ]);
  expect(one).not.toBeNull();
  expect(other).not.toBeNull();
  expect(Math.abs(one!.x - other!.x)).toBeLessThanOrEqual(1);
});

test('ACC-VOICE-193-SAMPLE-LINE: the standard speech line is neutral, and the field returns to it when emptied', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const text = page.locator(`${CARD} textarea[aria-label="Text to speak"]`);
  await expect(text).toHaveValue('This is a sample of the selected voice.');

  await text.fill('   ');
  await page.locator(`${CARD} .jp-AudioSettings-cardHeader`).click();
  await expect(text).toHaveValue('This is a sample of the selected voice.');
});

test('ACC-VOICE-194-NEW-VOICE: with no profile the editor caption reads Editing new voice', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  voice.profiles = {};
  await open(page, baseURL, voice);

  await expect(
    page.locator(`${EDITOR} .jp-Dictation-profileCaption`)
  ).toHaveText('Editing new voice');
});

test('ACC-VOICE-195-STYLE-PROFILE: the editor shows the style hint with a live word count, blocks Save over 100 words, and a saved hint reads back after a reload', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const style = page.locator(`${EDITOR} textarea[aria-label="Style hint"]`);
  const count = page.locator(`${EDITOR} .jp-Dictation-styleCount`);
  const save = page.locator(`${EDITOR} .jp-Dictation-profileSave`);
  await expect(style).toHaveValue('');
  await expect(count).toHaveText('0 / 100 words');

  await style.fill('warm, measured and slow');
  await expect(count).toHaveText('4 / 100 words');
  await expect(save).toBeEnabled();
  await save.click();
  await expect
    .poll(() => voice.profileSaves)
    .toEqual([
      {
        name: 'setrakian',
        config: {
          source: 'clone',
          clip: 'setrakian-clip',
          candidate: 1,
          speed: 1,
          pitch: 1,
          enhance: true,
          normalise: true,
          ref_enhance: false,
          style: 'warm, measured and slow'
        }
      }
    ]);

  await page.reload();
  await expect(page.locator(MIC)).toBeVisible();
  await page.locator(GEAR).click();
  await expect(page.locator(`${CARD} .jp-Dictation-voiceBody`)).toBeVisible();
  await expect(style).toHaveValue('warm, measured and slow');
  await expect(count).toHaveText('4 / 100 words');

  await style.fill(
    Array.from({ length: 101 }, (_, index) => `w${index}`).join(' ')
  );
  await expect(count).toHaveText('101 / 100 words');
  await expect(style).toHaveAttribute('aria-invalid', 'true');
  await expect(save).toBeDisabled();
  expect(voice.profileSaves).toHaveLength(1);
});

test('ACC-VOICE-196-STYLE-SPEAK: the card recommends the selected profile style, neutral when none, and Play sends it', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  voice.profiles.avasarala.style = 'dry and precise';
  await open(page, baseURL, voice);
  await expect(page.locator(`${EDITOR} .jp-Dictation-styleNote`)).toHaveText(
    'The hint only instructs the agent; it is not used to generate the speech.'
  );
  const recommended = page.locator(`${EDITOR} .jp-Dictation-styleApplied`);

  // The default selection, setrakian, stores no hint: neutral.
  await expect(recommended).toHaveText('Recommended style: neutral');

  await page
    .locator(
      `${PROFILE_ROW}[data-profile="avasarala"] .jp-Dictation-profileSelect`
    )
    .click();
  await expect(recommended).toHaveText('Recommended style: dry and precise');

  // Play sends the stored hint with the speak request.
  await page.locator(PLAY).click();
  await expect
    .poll(() => voice.spoken)
    .toEqual([
      {
        text: SAMPLE,
        profile: 'avasarala',
        preset: 'alba',
        speed: 1.2,
        pitch: 1,
        enhance: false,
        normalise: false,
        style: 'dry and precise'
      }
    ]);

  // An unsaved hint is the style the next Play carries.
  await page
    .locator(`${EDITOR} textarea[aria-label="Style hint"]`)
    .fill('warm and measured');
  await expect(recommended).toHaveText('Recommended style: warm and measured');
  await page.locator(PLAY).click();
  await expect.poll(() => voice.spoken.length).toBe(2);
  expect(voice.spoken[1].style).toBe('warm and measured');
});
