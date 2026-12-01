/**
 * The Language list of the dictation settings in the Settings Editor. It runs in the real
 * editor: Jest loads another @rjsf release than the one JupyterLab ships.
 */
import { IJupyterLabPageFixture } from '@jupyterlab/galata';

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
