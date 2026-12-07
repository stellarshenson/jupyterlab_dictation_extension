/**
 * The Voice generation card of the audio settings panel (ACC-VOICE-103 to 132). These specs
 * run the audio extension's real frontend, as statusbar.spec.ts does, and intercept every
 * voice endpoint, so no model downloads, no speech is generated and the player is never
 * called. The status, defaults, profiles, configure, speak and clips answers are the shapes
 * of routes.py and the voice package.
 */
import { IJupyterLabPageFixture } from '@jupyterlab/galata';

import type { Route } from '@playwright/test';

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

const SAMPLE =
  'Status report, Star Colonel. This is a sample of the selected voice.';
const NOTE = 'Picks the nearest library voice; it does not clone.';

// The published package sizes, as the runtime computes them from the file manifest.
const CORE_TOTAL = 615003543;
const ENHANCER_TOTAL = 56533356;
const REFENHANCER_TOTAL = 415482844;

const PLAY = `${CARD} .jp-Dictation-voicePlayRow .jp-Dictation-voicePlay`;

type Group = 'core' | 'enhancer' | 'refenhancer';

interface IGroup {
  files: number;
  count: number;
  bytes: number;
  total: number;
  state: string;
  usable: boolean;
}

interface IStatus {
  state: string;
  model: string | null;
  step: string;
  done: number;
  total: number;
  error: string | null;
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
}

interface IConfig {
  source: string;
  preset?: string;
  clip?: string;
  candidate?: number;
  full?: boolean;
  description?: string;
  speed: number;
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
  usable: state === 'ready'
});

/** Every group ready and both licences accepted; Play is enabled and no poll runs. */
const ready = (): IStatus => ({
  state: 'idle',
  model: null,
  step: '',
  done: 0,
  total: 0,
  error: null,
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
  state: 'running',
  model: 'core',
  step: 'core',
  done: 205001181,
  total: CORE_TOTAL,
  usable: false,
  core: {
    files: 3,
    count: 11,
    bytes: 205001181,
    total: CORE_TOTAL,
    state: 'running',
    usable: false
  }
});

/**
 * The voice endpoints: status, defaults, profiles, profile delete, configure, model reset, speak
 * and clips, with the answer of the card tests. Every call is recorded; none reaches the server.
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
  readonly deletes: string[] = [];
  readonly configured: Array<Record<string, unknown>> = [];
  readonly resets: Group[] = [];
  readonly spoken: Array<Record<string, unknown>> = [];
  /** Each upload's answer by clip id, which GET clips/<clip_id> reads back. */
  readonly stored: Record<string, unknown> = {};
  clips = 0;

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
        const { name, ...config } = route
          .request()
          .postDataJSON() as IConfig & {
          name: string;
        };
        this.profiles[name] = config;
        this.profileSaves.push({ name, config });
        await route.fulfill({ json: { name, ...config } });
        return;
      }
      await route.fulfill({ json: this.profiles });
    });
    await page.route(
      url => url.pathname.startsWith(`${base}profiles/`),
      async route => {
        const pathname = new URL(route.request().url()).pathname;
        const name = decodeURIComponent(
          pathname.slice(pathname.lastIndexOf('/') + 1)
        );
        this.deletes.push(name);
        delete this.profiles[name];
        if (this.defaults.default_profile === name) {
          delete this.defaults.default_profile;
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
        ]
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
 * (jupyter_server_test_config.py); the capture and speaker sockets are dropped.
 */
async function open(
  page: IJupyterLabPageFixture,
  baseURL: string | undefined,
  voice: VoiceMock
): Promise<void> {
  await page
    .context()
    .addCookies([{ name: 'galata-disabled', value: '', url: baseURL }]);
  await page.routeWebSocket(/\/jupyterlab-audio-extension\//, () => undefined);
  await voice.attach(page);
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
  ).toHaveText('CC-BY-4.0 weights - 615.0 MB');
  await expect(
    row(page, 'enhancer').locator('.jp-Dictation-voiceModelFacts')
  ).toHaveText('CC-BY-4.0 weights - 56.5 MB');
  await expect(
    row(page, 'refenhancer').locator('.jp-Dictation-voiceModelFacts')
  ).toHaveText('CC-BY-4.0 weights - 415.5 MB');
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

test('ACC-VOICE-104-PRESETS: the predefined picker lists the six entries and the disabled 21 more presets entry, with anna selected', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const preset = page.locator(`${EDITOR} select[aria-label="Preset"]`);
  await expect(preset.locator('option')).toHaveText([
    'anna - female - the voice tried first',
    'alba - female - default preset',
    'bill_boerst - male - deep narrator',
    'caro_davy - female - warm narrator',
    'peter_yearsley - male - measured narrator',
    'stuart_bell - male - gravelly narrator',
    '21 more presets'
  ]);
  await expect(preset.locator('option').nth(6)).toBeDisabled();
  await expect(preset).toHaveValue('anna');
});

test('ACC-VOICE-105-CLONE ACC-VOICE-137-CANDIDATE-SQUARES: an uploaded clip shows numbered candidate squares and no dropdown, with its duration and square 1 marked; clicking 2 marks it and Save posts candidate 2', async ({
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
  ).toHaveText('voice-clip.wav - 6.4 s');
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
          enhance: true,
          normalise: true,
          ref_enhance: false
        }
      }
    ]);
});

test('ACC-VOICE-109-LICENCE: Download opens the licence dialog first, Accept stays disabled until the checkbox, and accepting sends accept_licence true', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  voice.status = absent();
  await open(page, baseURL, voice);
  await row(page, 'core').locator('.jp-Dictation-modelAction').click();

  const dialog = page.locator(`${CARD} .jp-Dictation-voiceDialog`);
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('VelvetVoice small');
  await expect(dialog).toContainText('Apache-2.0');
  await expect(dialog).toContainText('CC-BY-4.0');
  await expect(dialog.locator('.jp-Dictation-voiceChip')).toHaveText(
    'weights not MIT or Apache'
  );
  // No download is asked for before the acceptance.
  expect(voice.configured).toEqual([]);

  const accept = dialog.locator('.jp-Dictation-voicePlay');
  await expect(accept).toBeDisabled();
  await dialog.locator('.jp-Dictation-voiceAgree input').check();
  await expect(accept).toBeEnabled();
  await accept.click();
  await expect
    .poll(() => voice.configured)
    .toEqual([{ model: 'core', accept_licence: true }]);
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
  ).toHaveText('Play setrakian');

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

test('ACC-VOICE-139-PLAY-NAME: selecting assistant shows Play assistant and speaks profile assistant; a long name ends in an ellipsis inside the card', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  const long = 'assistant-with-a-very-long-profile-name-'.repeat(4);
  voice.profiles.assistant = voice.profiles.avasarala;
  voice.profiles[long] = voice.profiles.avasarala;
  await open(page, baseURL, voice);

  await page
    .locator(
      `${PROFILE_ROW}[data-profile="assistant"] .jp-Dictation-profileSelect`
    )
    .click();
  await expect(page.locator(PLAY)).toHaveText('Play assistant');
  await page.locator(PLAY).click();
  await expect
    .poll(() => voice.spoken)
    .toEqual([{ text: SAMPLE, profile: 'assistant' }]);

  await page
    .locator(
      `${PROFILE_ROW}[data-profile="${long}"] .jp-Dictation-profileSelect`
    )
    .click();
  await expect(page.locator(PLAY)).toHaveAttribute('title', `Play ${long}`);
  const [area, fit] = await Promise.all([
    page.locator(`${CARD} textarea[aria-label="Text to speak"]`).boundingBox(),
    page.locator(PLAY).evaluate(el => ({
      right: el.getBoundingClientRect().right,
      clipped: el.scrollWidth > el.clientWidth,
      overflow: getComputedStyle(el).textOverflow
    }))
  ]);
  expect(fit.right).toBeLessThanOrEqual(area!.x + area!.width + 1);
  expect(fit.clipped).toBe(true);
  expect(fit.overflow).toBe('ellipsis');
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
    .toEqual([{ text: SAMPLE, profile: 'avasarala' }]);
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
    'CC-BY-4.0 weights - 56.5 MB'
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
    'preset alba - 1.2x - enhancer off - normalise off'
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

test('ACC-VOICE-126-PROFILE-EDIT: Edit loads the profile into the editor and focuses its first source control', async ({
  page,
  baseURL
}) => {
  const voice = new VoiceMock();
  await open(page, baseURL, voice);
  const profiled = page.locator(`${PROFILE_ROW}[data-profile="avasarala"]`);
  await profiled
    .locator('.jp-Dictation-profileAction', { hasText: 'Edit' })
    .click();
  await expect(
    page.locator(`${EDITOR} .jp-Dictation-profileCaption`)
  ).toHaveText('Editing avasarala');
  await expect(profiled).toHaveClass(/jp-mod-selected/);

  const first = page.locator(SOURCE).first();
  await expect(first).toHaveValue('predefined');
  await expect(first).toBeChecked();
  await expect(first).toBeFocused();
  await expect(
    page.locator(`${EDITOR} .jp-Dictation-voiceSpeedInput`)
  ).toHaveValue('1.2');
});

test('ACC-VOICE-124-PROFILE-ROWS: Enter on a row button selects the row and keeps focus in the profile list', async ({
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
  await expect(target).toBeFocused();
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
          enhance: false,
          normalise: false
        }
      }
    ]);
  await expect(profiled.locator('.jp-Dictation-profileSummary')).toHaveText(
    'preset alba - 1.5x - enhancer off - normalise off'
  );
  await expect(dirty).toBeHidden();
  await expect(save).toBeDisabled();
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

test('ACC-VOICE-124-PROFILE-ROWS: a long profile name ellipsises clear of the row actions at 320 px', async ({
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
  const [name, actions] = await Promise.all([
    profiled.locator('.jp-Dictation-profileName').boundingBox(),
    profiled.locator('.jp-Dictation-profileActions').boundingBox()
  ]);
  expect(name).not.toBeNull();
  expect(actions).not.toBeNull();
  // The name shrinks and ellipsises; it stops at or before the actions, and the row holds.
  expect(name!.x + name!.width).toBeLessThanOrEqual(actions!.x + 1);
  expect(
    await profiled.evaluate(node => node.scrollWidth - node.clientWidth)
  ).toBeLessThanOrEqual(1);
});

test('ACC-VOICE-124-PROFILE-ROWS: New profile saves the editor settings under the typed name and adds its row', async ({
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
          source: 'clone',
          clip: 'setrakian-clip',
          candidate: 1,
          speed: 1,
          enhance: true,
          normalise: true,
          ref_enhance: false
        }
      }
    ]);

  await expect(rows).toHaveCount(4);
  const added = page.locator(`${PROFILE_ROW}[data-profile="lucinia"]`);
  await expect(added).toHaveClass(/jp-mod-selected/);
  await expect(added.locator('.jp-Dictation-profileSummary')).toHaveText(
    'cloned clip - 1.0x - enhancer on'
  );
  await expect(
    page.locator(`${EDITOR} .jp-Dictation-profileCaption`)
  ).toHaveText('Editing lucinia');
  await expect(page.locator(`${CARD} .jp-Dictation-profileCount`)).toHaveText(
    '4'
  );
  await expect(addRow).toBeHidden();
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

test('ACC-VOICE-130-REFENHANCE-GATE: Play on a profile with reference enhancement and no VoiceFixer opens its licence dialog, speaks nothing, and Accept sends the reference enhancer acceptance', async ({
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
  const dialog = page.locator(`${CARD} .jp-Dictation-voiceDialog`);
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

  const accept = dialog.locator('.jp-Dictation-voicePlay');
  await expect(accept).toBeDisabled();
  await dialog.locator('.jp-Dictation-voiceAgree input').check();
  await accept.click();
  await expect
    .poll(() => voice.configured)
    .toEqual([{ model: 'refenhancer', accept_licence: true }]);
  expect(voice.spoken).toEqual([]);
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
  await expect.poll(() => voice.spoken).toEqual([{ text: SAMPLE }]);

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
