/**
 * The Language list of the dictation settings in the Settings Editor. It runs in the real
 * editor: Jest loads another @rjsf release than the one JupyterLab ships.
 */
import { IJupyterLabPageFixture, JupyterLabPage } from '@jupyterlab/galata';

import { expect, listStandIns, test } from './fixtures';

const PLUGIN = '@stellarshenson/jupyterlab-dictation-extension:plugin';

// The stand-ins are in place before the lab loads.
test.use({ autoGoto: false });

/** Opens the dictation settings in the Settings Editor; the result finds the list of a setting. */
async function openSettings(page: IJupyterLabPageFixture) {
  await page.goto();
  await page.evaluate(() =>
    (window as any).jupyterapp.commands.execute('settingeditor:open')
  );
  await page
    .locator(`.jp-PluginList-entry[data-id="${PLUGIN}"]`)
    .click({ timeout: 30000 });
  return (key: string) =>
    page.locator(`[id="jp-SettingsEditor-${PLUGIN}_${key}"]`);
}

test('ACC-MODEL-89-LANGFIT ACC-MODEL-90-AUTOLANG ACC-MODEL-91-LANGSWITCH: the Settings Editor lists the languages of the saved model, auto only for the one that detects it, also in a search for Language; choosing a model without the saved language saves one it has, and no choice is refused', async ({
  page,
  dictation
}) => {
  await listStandIns(page, dictation);
  const field = await openSettings(page);
  /** The list holds exactly `options`, `language` is chosen and saved, and no error shows. */
  const shows = async (options: string[], language: string) => {
    await expect(field('language').locator('option')).toHaveText(options);
    await expect
      .poll(() =>
        page.evaluate(async plugin => {
          const registry = await (window as any).galata.getPlugin(
            '@jupyterlab/apputils-extension:settings'
          );
          return (await registry.get(plugin, 'language')).composite;
        }, PLUGIN)
      )
      .toBe(language);
    await expect(field('language').locator('option:checked')).toHaveText(
      language
    );
    await expect(
      page.locator('.validationErrors').filter({ hasText: /\S/ })
    ).toHaveCount(0);
  };

  await shows(['en'], 'en');
  // The model list shows the titles of the schema's oneOf; the language list shows the ids.
  const steps: Array<[string, string, string[], string]> = [
    // English stays saved, so the list follows the model alone.
    ['model', 'hint', ['en', 'pl'], 'en'],
    ['language', 'pl', ['en', 'pl'], 'pl'],
    ['model', 'detect', ['auto', 'de', 'pl'], 'pl'],
    ['model', 'Underdog Bark 3.0 Clean', ['en'], 'en'],
    ['model', 'detect', ['auto', 'de', 'pl'], 'auto'],
    ['model', 'hint', ['en', 'pl'], 'en']
  ];
  for (const [key, choice, options, language] of steps) {
    await field(key).selectOption({ label: choice });
    await shows(options, language);
  }

  // The <input> inside the jp-search element's shadow root.
  await page
    .locator('.jp-PluginList input[placeholder="Search settings…"]')
    .fill('Language');
  await expect(field('model')).toHaveCount(0);
  await shows(['en', 'pl'], 'en');
});

test('ACC-ENTRY-138-BRIEF: the Settings Editor shows one short line under each dictation setting', async ({
  page
}) => {
  const field = await openSettings(page);
  const lines: Array<[string, string]> = [
    ['statusButton', 'Show the dictation button next to the microphone.'],
    ['model', 'The model that turns speech into text.'],
    ['language', 'The language you speak.'],
    ['punctuation', 'Write the punctuation marks the model recognises.'],
    ['stopPlayback', 'Stop all audio playback when dictation starts.'],
    [
      'terminalFinishPhrase',
      'Replaced by Send transcription for execution; moved there when the page loads.'
    ],
    [
      'terminalFinishKey',
      'Key sent to the terminal after the finishing phrase.'
    ],
    [
      'terminalFinishEnabled',
      'When off, the phrase is dictated as ordinary text.'
    ],
    [
      'terminalFinishContinue',
      'When on, dictation continues after the finishing phrase runs the command.'
    ]
  ];
  for (const [key, line] of lines) {
    // The description the form renders beside the field, in the same group.
    const description = page
      .locator('.jp-FormGroup-content', { has: field(key) })
      .locator(':scope > .jp-FormGroup-description');
    await expect(description).toHaveText(line);
  }
});

test('ACC-TEXT-237-FINISH-SET ACC-TEXT-248-FINISH-MULTI: the Settings Editor shows the single finishing phrase field, empty by default; a phrase saved in it stays there while the lab runs and is moved into the phrase list when the page loads, the field emptied', async ({
  page
}) => {
  const field = await openSettings(page);
  const phrase = field('terminalFinishPhrase');
  await expect(phrase).toBeVisible();
  await expect(phrase).toHaveValue('');
  /** The composite value of a dictation setting. */
  const composite = (key: string) =>
    page.evaluate(
      async ({ plugin, key }) => {
        const registry = await (window as any).galata.getPlugin(
          '@jupyterlab/apputils-extension:settings'
        );
        return (await registry.get(plugin, key)).composite;
      },
      { plugin: PLUGIN, key }
    );
  try {
    await phrase.fill('please execute command');
    await expect
      .poll(() => composite('terminalFinishPhrase'))
      .toBe('please execute command');
    // No move while the lab runs: a second later the list is still empty.
    await page.waitForTimeout(1000);
    expect(await composite('terminalFinishPhrases')).toEqual([]);
    expect(await composite('terminalFinishPhrase')).toBe(
      'please execute command'
    );

    // The next page load moves the phrase into the list and empties the field.
    // The restored layout has no Launcher tab to wait for; the polls below wait for the settings.
    // The fixture runs Galata's reload, whose waitForIsReady option the fixture type leaves out.
    await (page as unknown as JupyterLabPage).reload({ waitForIsReady: false });
    await expect
      .poll(() => composite('terminalFinishPhrases'))
      .toEqual(['please execute command']);
    await expect.poll(() => composite('terminalFinishPhrase')).toBe('');
  } finally {
    await page.evaluate(async plugin => {
      const registry = await (window as any).galata.getPlugin(
        '@jupyterlab/apputils-extension:settings'
      );
      await registry.set(plugin, 'terminalFinishPhrase', '');
      await registry.set(plugin, 'terminalFinishPhrases', []);
    }, PLUGIN);
  }
});

test('DEF-MODEL-15-INDENT: in the Settings Editor the label and the list of Language start at the same x as those of Speech model', async ({
  page
}) => {
  // In a narrow window JupyterLab wraps the list of Speech model, the wider one, under its label.
  await page.setViewportSize({ width: 1600, height: 768 });
  const field = await openSettings(page);
  /** The left edges of the label and the list of a setting, in px. */
  const edges = async (title: string, key: string) => ({
    label: (await page
      .getByRole('heading', { name: title, exact: true })
      .boundingBox())!.x,
    list: (await field(key).boundingBox())!.x
  });
  expect(await edges('Language', 'language')).toEqual(
    await edges('Speech model', 'model')
  );
});

test('DEF-ENTRY-22-NAME-ICON: the Settings Editor lists the extension as Dictation Extension with the waveform icon', async ({
  page
}) => {
  await page.goto();
  await page.evaluate(() =>
    (window as any).jupyterapp.commands.execute('settingeditor:open')
  );
  const entry = page.locator(`.jp-PluginList-entry[data-id="${PLUGIN}"]`);
  await expect(entry.locator('.jp-PluginList-entry-label-text')).toHaveText(
    'Dictation Extension',
    { timeout: 30000 }
  );
  // The path of waveformIcon, the LabIcon "dictation:waveform" in src/index.ts.
  await expect(entry.locator('svg path')).toHaveAttribute(
    'd',
    'M7 9v6M12 5v14M17 9v6'
  );
});

test('DEF-ENTRY-22-FIND: a search for Dictation in the Settings Editor lists the extension under the name Dictation Extension with the waveform icon', async ({
  page
}) => {
  await page.goto();
  await page.evaluate(() =>
    (window as any).jupyterapp.commands.execute('settingeditor:open')
  );
  await page
    .locator('.jp-PluginList input[placeholder="Search settings…"]')
    .fill('Dictation');
  const entry = page.locator(`.jp-PluginList-entry[data-id="${PLUGIN}"]`);
  await expect(entry).toBeVisible();
  await expect(entry.locator('.jp-PluginList-entry-label-text')).toHaveText(
    'Dictation Extension'
  );
  await expect(entry.locator('svg path')).toHaveAttribute(
    'd',
    'M7 9v6M12 5v14M17 9v6'
  );
});

test("DEF-ENTRY-22-OPEN: the Dictation Extension entry in the Settings Editor opens the extension's real settings, and changing punctuation saves", async ({
  page
}) => {
  await page.goto();
  await page.evaluate(() =>
    (window as any).jupyterapp.commands.execute('settingeditor:open')
  );
  await page
    .locator(`.jp-PluginList-entry[data-id="${PLUGIN}"]`)
    .click({ timeout: 30000 });
  await expect(
    page.getByRole('heading', { name: 'Speech model', exact: true })
  ).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Language', exact: true })
  ).toBeVisible();
  const field = (key: string) =>
    page.locator(`[id="jp-SettingsEditor-${PLUGIN}_${key}"]`);
  await expect(field('model')).toBeVisible();
  await expect(field('language')).toBeVisible();
  /** The composite of punctuation once the form's change reaches the registry and the server. */
  const saved = (value: boolean) =>
    expect
      .poll(() =>
        page.evaluate(async plugin => {
          const registry = await (window as any).galata.getPlugin(
            '@jupyterlab/apputils-extension:settings'
          );
          return (await registry.get(plugin, 'punctuation')).composite;
        }, PLUGIN)
      )
      .toBe(value);
  await field('punctuation').uncheck();
  await saved(false);
  await field('punctuation').check();
  await saved(true);
});
