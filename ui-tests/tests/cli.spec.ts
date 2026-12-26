/**
 * jupyterlab-dictation start, stop and config (cli.py) as the open tabs see them. start and stop
 * are the test server's own route, which tells the tabs through the server's event bus; the
 * dictation socket is the fixtures' stand-in, so the server never sees a dictation run: its start
 * waits for one until the route gives up, and its stop answers "no dictation runs" while it still
 * tells the tabs. The audio extension's real frontend runs, as in statusbar.spec.ts, so the
 * status section button shows. The voice profile and clip cases run the real CLI of this working
 * tree as a child process against the test server and read the result on the Voice generation
 * card and through the server's voice API.
 */
import { execFile } from 'child_process';
import { writeFileSync } from 'fs';
import path from 'path';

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
  // The second tab opens without Galata's goto, so this waits for its whole start.
  await expect(page.locator(MIC)).toBeVisible({ timeout: 30000 });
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
      // The user settings folder serves every later test on this server.
      await page.request.put(`${baseURL}/${SETTINGS}`, {
        data: { raw: '{}' }
      });
    }
  });
});

/* The voice profile and clip commands, run as a process (ACC-VOICE-153 to ACC-VOICE-159). */

const ROOT = path.resolve(__dirname, '..', '..');
const VOICE = 'jupyterlab-dictation-extension/voice';
const GEAR = `${PILL} [data-vc-control="gear"]`;
const CARD = '.jp-AudioSettings .jp-Dictation-voiceCard';
const PROFILE_ROW = `${CARD} .jp-Dictation-profileList > .jp-Dictation-profileRow`;
const EDITOR = `${CARD} .jp-Dictation-profileEditor`;

interface IRun {
  code: number;
  out: string;
  err: string;
}

/**
 * Runs `python -m jupyterlab_dictation_extension.cli` of this working tree. The CLI finds the lab
 * as it does in a JupyterLab terminal: `jupyter server list` and JUPYTER_SERVER_URL, here the
 * test server's URL; the variables that name the developer's own lab and its tokens are dropped.
 */
function cli(baseURL: string | undefined, ...args: string[]): Promise<IRun> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    // The inherited PYTHONPATH carries the vendored wheels; CI installs the declared dependencies.
    PYTHONPATH: [ROOT, process.env.PYTHONPATH]
      .filter(Boolean)
      .join(path.delimiter),
    JUPYTER_SERVER_URL: `${baseURL}/`
  };
  for (const name of [
    'JUPYTER_SERVER_ROOT',
    'JUPYTERHUB_SERVICE_PREFIX',
    'JUPYTER_PORT',
    'JUPYTERHUB_API_TOKEN',
    'JPY_API_TOKEN',
    'JUPYTER_TOKEN'
  ]) {
    delete env[name];
  }
  return new Promise(resolve => {
    execFile(
      'python',
      ['-m', 'jupyterlab_dictation_extension.cli', ...args],
      { env, cwd: ROOT, timeout: 60_000 },
      (error, out, err) => {
        const code = error
          ? typeof error.code === 'number'
            ? error.code
            : -1
          : 0;
        resolve({ code, out, err });
      }
    );
  });
}

/** A 48 kHz mono WAV of two 5 s tones between pauses: the server cuts candidates 1 and 2 from it. */
function twoPartWav(file: string): string {
  const rate = 48000;
  const parts: Array<[number, boolean]> = [
    [0.5, false],
    [5, true],
    [0.5, false],
    [5, true],
    [0.5, false]
  ];
  const count = parts.reduce(
    (sum, [seconds]) => sum + Math.round(seconds * rate),
    0
  );
  const wav = Buffer.alloc(44 + count * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + count * 2, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22); // mono
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(count * 2, 40);
  let at = 44;
  for (const [seconds, voiced] of parts) {
    for (let index = 0; index < Math.round(seconds * rate); index += 1) {
      const sample = voiced
        ? Math.trunc(0.3 * 32767 * Math.sin((2 * Math.PI * 440 * index) / rate))
        : 0;
      wav.writeInt16LE(sample, at);
      at += 2;
    }
  }
  writeFileSync(file, wav);
  return file;
}

/** The clip id the CLI's clip upload prints for the two-part WAV. */
async function uploadTwoPart(
  baseURL: string | undefined,
  file: string
): Promise<string> {
  const upload = await cli(
    baseURL,
    'voice',
    'clip',
    'upload',
    twoPartWav(file),
    '--json'
  );
  expect(upload.code, upload.err).toBe(0);
  return JSON.parse(upload.out).clip_id;
}

/** The profiles the test server lists, each with its status. */
async function listed(
  page: Page,
  baseURL: string | undefined
): Promise<Record<string, Record<string, unknown>>> {
  return (await page.request.get(`${baseURL}/${VOICE}/profiles`)).json();
}

/** Deletes the named profiles from the test server, which later tests use too. */
async function removeProfiles(
  page: Page,
  baseURL: string | undefined,
  names: string[]
): Promise<void> {
  for (const name of names) {
    await page.request.delete(`${baseURL}/${VOICE}/profiles/${name}`);
  }
}

/** Loads the lab and opens the gear panel with its Voice generation card on the test server's API. */
async function openCard(
  page: IJupyterLabPageFixture,
  baseURL: string | undefined
): Promise<void> {
  await load(page, baseURL, () => page.goto());
  await page.locator(GEAR).click();
  await expect(page.locator(`${CARD} .jp-Dictation-voiceBody`)).toBeVisible();
}

const chip = (page: Page, name: string) =>
  page.locator(
    `${PROFILE_ROW}[data-profile="${name}"] .jp-Dictation-profileStatus`
  );

/** Selects a profile row, so the editor shows it. */
async function selectRow(page: Page, name: string): Promise<void> {
  await page
    .locator(
      `${PROFILE_ROW}[data-profile="${name}"] .jp-Dictation-profileSelect`
    )
    .click();
  await expect(
    page.locator(`${EDITOR} .jp-Dictation-profileCaption`)
  ).toHaveText(`Editing ${name}`);
}

test.describe('the voice profile and clip commands of the CLI against the test server', () => {
  test('ACC-VOICE-153-CLI-ADD: the real CLI adds a profile with no voice, unconfigured, and one with --voice anna, ready, and the card shows both rows with their chips', async ({
    page,
    baseURL
  }) => {
    const names = ['cli-add-anna', 'cli-add-bare'];
    try {
      const anna = await cli(
        baseURL,
        'voice',
        'profile',
        'add',
        'cli-add-anna',
        '--voice',
        'anna'
      );
      expect(anna.code, anna.err).toBe(0);
      expect(anna.out).toMatch(/^voice profile cli-add-anna: ready - /);
      const bare = await cli(
        baseURL,
        'voice',
        'profile',
        'add',
        'cli-add-bare'
      );
      expect(bare.code, bare.err).toBe(0);
      expect(bare.out).toMatch(/^voice profile cli-add-bare: unconfigured - /);

      await openCard(page, baseURL);

      await expect(chip(page, 'cli-add-anna')).toHaveText('ready');
      await expect(chip(page, 'cli-add-bare')).toHaveText('unconfigured');
    } finally {
      await removeProfiles(page, baseURL, names);
    }
  });

  test('ACC-VOICE-154-CLI-SET: the real CLI sets --speed 1.2 on a cloned profile, and the card editor shows 1.2 with the clip, the candidate and the flags unchanged', async ({
    page,
    baseURL
  }, testInfo) => {
    try {
      const clip = await uploadTwoPart(
        baseURL,
        testInfo.outputPath('two-part.wav')
      );
      const add = await cli(
        baseURL,
        'voice',
        'profile',
        'add',
        'cli-set',
        '--clip-id',
        clip,
        '--candidate',
        '2',
        '--no-enhancer'
      );
      expect(add.code, add.err).toBe(0);
      const before = (await listed(page, baseURL))['cli-set'];

      const set = await cli(
        baseURL,
        'voice',
        'profile',
        'set',
        'cli-set',
        '--speed',
        '1.2'
      );

      expect(set.code, set.err).toBe(0);
      expect((await listed(page, baseURL))['cli-set']).toEqual({
        ...before,
        speed: 1.2
      });
      await openCard(page, baseURL);
      await selectRow(page, 'cli-set');
      await expect(
        page.locator(`${EDITOR} .jp-Dictation-voiceSpeedInput`)
      ).toHaveValue('1.2');
      await expect(
        page.locator(`${EDITOR} input[value="clone"]`)
      ).toBeChecked();
      await expect(
        page.locator(`${EDITOR} .jp-Dictation-voiceEnhance input`)
      ).not.toBeChecked();
      await expect(
        page.locator(
          `${EDITOR} .jp-Dictation-voiceCandidates button[aria-pressed="true"]`
        )
      ).toHaveText(['2']);
      await expect(
        page.locator(`${EDITOR} .jp-Dictation-profileDirty`)
      ).toBeHidden();

      const unknown = await cli(
        baseURL,
        'voice',
        'profile',
        'set',
        'cli-missing',
        '--speed',
        '1.2'
      );
      expect(unknown.code).toBe(1);
      expect(unknown.err).toContain(
        "there is no voice profile 'cli-missing' - the profiles are: "
      );
      expect(unknown.err).toContain('cli-set');
    } finally {
      await removeProfiles(page, baseURL, ['cli-set']);
    }
  });

  test('ACC-VOICE-171-CLI-PITCH: the real CLI adds a profile at pitch 1.0, sets --pitch 0.85 with every other option kept, the listing prints the pitch, the card editor shows 0.85, and --pitch 0 is refused', async ({
    page,
    baseURL
  }) => {
    try {
      const add = await cli(
        baseURL,
        'voice',
        'profile',
        'add',
        'cli-pitch',
        '--voice',
        'alba',
        '--speed',
        '1.2'
      );
      expect(add.code, add.err).toBe(0);
      const before = (await listed(page, baseURL))['cli-pitch'];
      expect(before.pitch).toBe(1);

      const set = await cli(
        baseURL,
        'voice',
        'profile',
        'set',
        'cli-pitch',
        '--pitch',
        '0.85'
      );

      expect(set.code, set.err).toBe(0);
      expect((await listed(page, baseURL))['cli-pitch']).toEqual({
        ...before,
        pitch: 0.85
      });
      const list = await cli(baseURL, 'voice', 'profile', 'list');
      expect(list.code, list.err).toBe(0);
      expect(list.out).toMatch(/^cli-pitch: .*"pitch": 0\.85/m);

      await openCard(page, baseURL);
      await selectRow(page, 'cli-pitch');
      await expect(
        page.locator(`${EDITOR} .jp-Dictation-voicePitchInput`)
      ).toHaveValue('0.85');
      await expect(
        page.locator(`${EDITOR} .jp-Dictation-voiceSpeedInput`)
      ).toHaveValue('1.2');
      await expect(
        page.locator(`${EDITOR} .jp-Dictation-profileDirty`)
      ).toBeHidden();

      const zero = await cli(
        baseURL,
        'voice',
        'profile',
        'set',
        'cli-pitch',
        '--pitch',
        '0'
      );
      expect(zero.code).toBe(1);
      expect(zero.err).toContain('pitch must be a positive number');
      expect((await listed(page, baseURL))['cli-pitch'].pitch).toBe(0.85);
    } finally {
      await removeProfiles(page, baseURL, ['cli-pitch']);
    }
  });

  test('ACC-VOICE-155-CLI-DEFAULT: the real CLI marks a profile default and the card marks that row; an unconfigured profile is refused', async ({
    page,
    baseURL
  }) => {
    const names = [
      'cli-default-first',
      'cli-default-second',
      'cli-default-bare'
    ];
    try {
      for (const args of [
        ['cli-default-first', '--voice', 'anna'],
        ['cli-default-second', '--voice', 'alba'],
        ['cli-default-bare']
      ]) {
        const add = await cli(baseURL, 'voice', 'profile', 'add', ...args);
        expect(add.code, add.err).toBe(0);
      }

      const marked = await cli(
        baseURL,
        'voice',
        'profile',
        'default',
        'cli-default-second'
      );

      expect(marked.code, marked.err).toBe(0);
      expect(marked.out).toBe(
        'voice profile cli-default-second is the default\n'
      );
      const list = await cli(baseURL, 'voice', 'profile', 'list');
      expect(list.out).toContain('cli-default-second: ready, default - ');
      const refused = await cli(
        baseURL,
        'voice',
        'profile',
        'default',
        'cli-default-bare'
      );
      expect(refused.code).toBe(1);
      expect(refused.err).toContain(
        "voice profile 'cli-default-bare' is unconfigured"
      );

      await openCard(page, baseURL);
      await expect(
        page.locator(
          `${PROFILE_ROW}[data-profile="cli-default-second"] .jp-Dictation-profileDefault input`
        )
      ).toBeChecked();
      await expect(
        page.locator(
          `${PROFILE_ROW}[data-profile="cli-default-first"] .jp-Dictation-profileDefault input`
        )
      ).not.toBeChecked();
    } finally {
      await removeProfiles(page, baseURL, names);
    }
  });

  test('ACC-VOICE-156-CLI-SUBCLIP: the real CLI sets --clip-id with candidate 2, the card editor marks square 2, and a candidate the clip does not list is refused', async ({
    page,
    baseURL
  }, testInfo) => {
    try {
      const clip = await uploadTwoPart(
        baseURL,
        testInfo.outputPath('two-part.wav')
      );
      const add = await cli(baseURL, 'voice', 'profile', 'add', 'cli-subclip');
      expect(add.code, add.err).toBe(0);

      const set = await cli(
        baseURL,
        'voice',
        'profile',
        'set',
        'cli-subclip',
        '--clip-id',
        clip,
        '--candidate',
        '2'
      );

      expect(set.code, set.err).toBe(0);
      expect(set.out).toMatch(/^voice profile cli-subclip: ready - /);
      expect((await listed(page, baseURL))['cli-subclip']).toMatchObject({
        clip,
        candidate: 2,
        status: 'ready'
      });
      const outside = await cli(
        baseURL,
        'voice',
        'profile',
        'set',
        'cli-subclip',
        '--candidate',
        '9'
      );
      expect(outside.code).toBe(1);
      expect(outside.err).toContain(`clip ${clip} has candidates 1, 2`);

      await openCard(page, baseURL);
      await expect(chip(page, 'cli-subclip')).toHaveText('ready');
      await selectRow(page, 'cli-subclip');
      const squares = page.locator(
        `${EDITOR} .jp-Dictation-voiceCandidates button`
      );
      await expect(squares).toHaveText(['1', '2']);
      await expect(
        page.locator(
          `${EDITOR} .jp-Dictation-voiceCandidates button[aria-pressed="true"]`
        )
      ).toHaveText(['2']);
    } finally {
      await removeProfiles(page, baseURL, ['cli-subclip']);
    }
  });

  test('ACC-VOICE-157-CLI-HELP: the help of voice profile and voice clip, run as a process, names add, clip upload, set with --clip-id and --candidate or --full-ref, default, delete and the ready and unconfigured statuses', async ({
    baseURL
  }) => {
    const profile = await cli(baseURL, 'voice', 'profile', '--help');
    const clip = await cli(baseURL, 'voice', 'clip', '--help');
    expect(profile.code, profile.err).toBe(0);
    expect(clip.code, clip.err).toBe(0);
    for (const term of [
      'voice profile add',
      'voice clip upload',
      'voice profile set',
      '--clip-id',
      '--candidate',
      '--full-ref',
      'voice profile default',
      'voice profile delete',
      'ready',
      'unconfigured'
    ]) {
      expect(profile.out, term).toContain(term);
    }
    for (const term of [
      'voice clip upload',
      'voice profile set',
      '--clip-id',
      '--candidate',
      '--full-ref',
      'ready',
      'unconfigured'
    ]) {
      expect(clip.out, term).toContain(term);
    }
  });

  test('ACC-VOICE-158-CLIP-UPLOAD: the real CLI uploads a two-part clip to the test server and prints its id and its candidates with their seconds, and --json the same', async ({
    page,
    baseURL
  }, testInfo) => {
    const file = twoPartWav(testInfo.outputPath('two-part.wav'));

    const upload = await cli(baseURL, 'voice', 'clip', 'upload', file);

    expect(upload.code, upload.err).toBe(0);
    const lines = upload.out.split('\n');
    const id = /^clip ([0-9a-f]{32}): 11.5 s$/.exec(lines[0])![1];
    const stored = await (
      await page.request.get(`${baseURL}/${VOICE}/clips/${id}`)
    ).json();
    expect(
      stored.candidates.map((entry: { index: number }) => entry.index)
    ).toEqual([1, 2]);
    // Numbers, not text: Python prints 6.0 where JavaScript prints 6.
    const printedLines = lines.slice(1, 3).map(line => {
      const [, index, start, end] =
        /^ {2}candidate (\d+): ([\d.]+)-([\d.]+) s$/.exec(line)!;
      return { index: Number(index), start: Number(start), end: Number(end) };
    });
    expect(printedLines).toEqual(
      stored.candidates.map(
        (entry: { index: number; start: number; end: number }) => ({
          index: entry.index,
          start: entry.start,
          end: entry.end
        })
      )
    );
    const json = await cli(baseURL, 'voice', 'clip', 'upload', file, '--json');
    expect(json.code, json.err).toBe(0);
    const printed = JSON.parse(json.out);
    expect(printed.candidates).toEqual(stored.candidates);
    expect(printed.duration).toBe(stored.duration);
  });

  test('ACC-VOICE-159-FULL-REF: the real CLI sets --full-ref and the card editor shows Full clip; --full-ref with --candidate is refused', async ({
    page,
    baseURL
  }, testInfo) => {
    try {
      const clip = await uploadTwoPart(
        baseURL,
        testInfo.outputPath('two-part.wav')
      );
      const add = await cli(
        baseURL,
        'voice',
        'profile',
        'add',
        'cli-full',
        '--clip-id',
        clip,
        '--candidate',
        '1'
      );
      expect(add.code, add.err).toBe(0);

      const set = await cli(
        baseURL,
        'voice',
        'profile',
        'set',
        'cli-full',
        '--full-ref'
      );

      expect(set.code, set.err).toBe(0);
      const profile = (await listed(page, baseURL))['cli-full'];
      expect(profile).toMatchObject({ clip, full: true, status: 'ready' });
      expect(profile).not.toHaveProperty('candidate');
      const both = await cli(
        baseURL,
        'voice',
        'profile',
        'set',
        'cli-full',
        '--full-ref',
        '--candidate',
        '1'
      );
      expect(both.code).toBe(2);
      expect(both.err).toContain('not allowed with argument');

      await openCard(page, baseURL);
      await selectRow(page, 'cli-full');
      const reference = page.locator(
        `${EDITOR} [data-source-field="clone"] select`
      );
      await expect(reference).toHaveValue('full');
      await expect(reference.locator('option:checked')).toHaveText(
        'Full clip - slower'
      );
    } finally {
      await removeProfiles(page, baseURL, ['cli-full']);
    }
  });

  test('ACC-VOICE-161-ALL-PRESETS ACC-VOICE-163-PRESET-NAMES: the real CLI adds profiles with --voice vera, once locked, and --voice caro_davy; the CLI and the API keep the ids and the card rows read Vera and Caro Davy', async ({
    page,
    baseURL
  }) => {
    const presets: Record<string, [string, string]> = {
      'cli-preset-vera': ['vera', 'Vera'],
      'cli-preset-caro': ['caro_davy', 'Caro Davy']
    };
    try {
      for (const [name, [id]] of Object.entries(presets)) {
        const add = await cli(
          baseURL,
          'voice',
          'profile',
          'add',
          name,
          '--voice',
          id
        );
        expect(add.code, add.err).toBe(0);
        expect(add.out).toContain(`"preset": "${id}"`);
      }
      const profiles = await listed(page, baseURL);

      await openCard(page, baseURL);

      for (const [name, [id, label]] of Object.entries(presets)) {
        expect(profiles[name]).toMatchObject({
          source: 'predefined',
          preset: id,
          status: 'ready'
        });
        await expect(
          page.locator(
            `${PROFILE_ROW}[data-profile="${name}"] .jp-Dictation-profileSummary`
          )
        ).toHaveText(`preset ${label} - 1.0x - enhancer on`);
      }
    } finally {
      await removeProfiles(page, baseURL, Object.keys(presets));
    }
  });
});
