/**
 * The Transcription card of the audio settings panel (ACC-STATUS-68) with its Download and
 * Reset buttons (ACC-STATUS-71, ACC-STATUS-72), on JupyterLab's own setting registry with the
 * extension's schema, so a save passes the schema's validation.
 */

import { Notification } from '@jupyterlab/apputils';
import { SettingRegistry } from '@jupyterlab/settingregistry';
import { nullTranslator } from '@jupyterlab/translation';
import { Signal } from '@lumino/signaling';
import { Widget } from '@lumino/widgets';

import schema from '../../schema/plugin.json';

import { IModelActions, TranscriptionCard } from '../card';
import { IModel } from '../init';

jest.mock('@jupyterlab/apputils', () => ({
  Notification: { error: jest.fn() }
}));

// The caret of the Language select; the package does not load in Jest.
jest.mock('@jupyterlab/ui-components', () => ({
  caretDownEmptyIcon: { element: () => document.createElement('span') }
}));

const PLUGIN = '@stellarshenson/jupyterlab-dictation-extension:plugin';

const trans = nullTranslator.load(PLUGIN);

const MODELS: IModel[] = [
  {
    id: 'bark-3.0-clean',
    name: 'Underdog Bark 3.0 Clean (ONNX)',
    author: 'Conway Research',
    licence: 'CC BY 4.0',
    licence_url: 'https://example.org/LICENSE-NOTICE.txt',
    size: 243215722,
    initialised: true,
    downloaded: true,
    languages: ['en', 'pl']
  },
  {
    id: 'second-model',
    name: 'Second Test Model',
    author: 'Test Author',
    licence: 'MIT',
    licence_url: 'https://example.org/licence',
    size: 1000000,
    initialised: false,
    downloaded: false,
    languages: ['en', 'pl']
  }
];

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

/**
 * The dictation settings in a registry whose connector keeps what is saved. The schema is
 * the extension's, with `models` and `languages` as the two choice lists, as a release
 * listing them would have.
 */
async function load(
  models = ['bark-3.0-clean', 'second-model'],
  languages = ['en', 'pl']
) {
  const copy = JSON.parse(JSON.stringify(schema));
  copy.properties.model.oneOf = models.map(id => ({ const: id }));
  copy.properties.language.oneOf = languages.map(id => ({ const: id }));
  const plugin = {
    id: PLUGIN,
    schema: copy,
    raw: '{}',
    data: { user: {}, composite: {} },
    version: '0'
  };
  const registry = new SettingRegistry({
    connector: {
      fetch: async () => plugin,
      list: async () => ({ ids: [], values: [] }),
      save: async (id: string, raw: string) => {
        plugin.raw = raw;
      },
      remove: async () => undefined
    } as any,
    plugins: [plugin]
  });
  return { registry, settings: await registry.load(PLUGIN) };
}

/**
 * The server and the plugin behind the card's buttons: the model list as the server reports
 * it now, a Download that ends as a passed initialisation does and a Reset as the server's
 * does, the model dictation runs with, and the signal of a change of it.
 */
function server() {
  const list: IModel[] = JSON.parse(JSON.stringify(MODELS));
  const state = { running: undefined as string | undefined };
  const changed = new Signal<object, void>({});
  const on = (downloaded: boolean) => async (model: IModel) => {
    const entry = list.find(listed => listed.id === model.id)!;
    entry.downloaded = entry.initialised = downloaded;
  };
  const actions = {
    download: jest.fn(on(true)),
    reset: jest.fn(on(false)),
    running: () => state.running,
    changed
  };
  /** Dictation starts with the model `id`, or stops with none. */
  const run = (id?: string) => {
    state.running = id;
    changed.emit();
  };
  return { list, models: jest.fn(async () => list), actions, run };
}

/** The card on the page, as in the open panel, once its model list and settings have arrived. */
async function open(
  settings: Awaited<ReturnType<typeof load>>['settings'],
  models: () => Promise<IModel[]> = async () => MODELS,
  actions: IModelActions = server().actions
) {
  const card = new TranscriptionCard(
    Promise.resolve(settings),
    models,
    actions,
    trans
  );
  Widget.attach(card, document.body);
  await flush();
  return card;
}

/** Per model of the card: its state on disk, and its button's label and whether it is disabled. */
function disk(card: TranscriptionCard): string[][] {
  return Array.from(card.node.querySelectorAll('.jp-Dictation-model')).map(
    row => {
      const action = row.querySelector('button')!;
      return [
        row.querySelector('.jp-Dictation-modelState')!.textContent!,
        action.textContent + (action.disabled ? ' (disabled)' : '')
      ];
    }
  );
}

/** The Download or Reset button of the model `id`. */
function action(card: TranscriptionCard, id: string): HTMLButtonElement {
  return radio(card, id)
    .closest('.jp-Dictation-model')!
    .querySelector('button')!;
}

function radio(card: TranscriptionCard, id: string): HTMLInputElement {
  return card.node.querySelector(`input[type="radio"][value="${id}"]`)!;
}

/** The Language control: the native select of JupyterLab's HTMLSelect. */
function language(card: TranscriptionCard): HTMLSelectElement {
  return card.node.querySelector('select')!;
}

/** The Terminal finishing phrase field. */
function phraseInput(card: TranscriptionCard): HTMLInputElement {
  return card.node.querySelector('.jp-Dictation-phraseInput')!;
}

/** The values and labels of the Language control's options. */
function languages(card: TranscriptionCard): string[][] {
  return Array.from(language(card).options).map(option => [
    option.value,
    option.textContent!
  ]);
}

/** The model the card shows as chosen. */
function chosen(card: TranscriptionCard): string[] {
  return Array.from(
    card.node.querySelectorAll<HTMLInputElement>('input[type="radio"]')
  )
    .filter(input => input.checked)
    .map(input => input.value);
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('Transcription card', () => {
  it('ACC-STATUS-68-CARD: the card lists every model with its name, licence and size, and the languages, with the saved ones chosen', async () => {
    const { settings } = await load();
    const card = await open(settings);

    // The classes the audio extension styles a card by.
    expect(card.node.classList).toContain('jp-AudioSettings-card');
    expect(
      card.node.querySelector('.jp-AudioSettings-cardHeader')!.textContent
    ).toBe('Transcription');
    expect(
      Array.from(card.node.querySelectorAll('.jp-Dictation-model')).map(
        option => [
          option.querySelector('.jp-Dictation-modelName')!.textContent,
          option.querySelector('.jp-Dictation-modelFacts')!.textContent
        ]
      )
    ).toEqual([
      ['Underdog Bark 3.0 Clean (ONNX)', 'CC BY 4.0 · 243.2 MB'],
      ['Second Test Model', 'MIT · 1.0 MB']
    ]);
    expect(chosen(card)).toEqual(['bark-3.0-clean']);
    expect(languages(card)).toEqual([
      ['en', 'English'],
      ['pl', 'Polish']
    ]);
    expect(language(card).value).toBe('en');
  });

  it('ACC-STATUS-68-CARD: a chosen model and a chosen language are saved to the dictation settings', async () => {
    const { registry, settings } = await load();
    const card = await open(settings);

    radio(card, 'second-model').click();
    await flush();
    language(card).value = 'pl';
    language(card).dispatchEvent(new Event('change', { bubbles: true }));
    await flush();

    expect((await registry.get(PLUGIN, 'model')).user).toBe('second-model');
    expect((await registry.get(PLUGIN, 'language')).user).toBe('pl');
    expect(settings.composite).toMatchObject({
      model: 'second-model',
      language: 'pl'
    });
    expect(Notification.error).not.toHaveBeenCalled();
  });

  it('ACC-TEXT-238-FINISH-CARD: the Terminal finishing phrase field follows the Language row, is empty by default and shows a saved phrase', async () => {
    const { settings } = await load();
    const card = await open(settings);
    const field = phraseInput(card);

    expect(field).toBeInstanceOf(HTMLInputElement);
    expect(field.type).toBe('text');
    expect(field.dataset.setting).toBe('terminalFinishPhrase');
    expect(field.getAttribute('aria-label')).toBe('Terminal finishing phrase');
    expect(field.getAttribute('placeholder')).toBeNull();
    expect(field.value).toBe('');
    const row = field.closest('.jp-AudioSettings-row') as HTMLElement;
    expect(row.firstElementChild!.textContent).toBe(
      'Terminal finishing phrase'
    );
    expect(row.previousElementSibling!.firstElementChild!.textContent).toBe(
      'Language'
    );

    const saved = await load();
    await saved.registry.set(
      PLUGIN,
      'terminalFinishPhrase',
      'please execute command'
    );
    const savedCard = await open(saved.settings);
    expect(phraseInput(savedCard).value).toBe('please execute command');
  });

  it('ACC-TEXT-238-FINISH-CARD: a change of the Terminal finishing phrase field is saved to the dictation settings', async () => {
    const { registry, settings } = await load();
    const card = await open(settings);
    const field = phraseInput(card);

    field.value = 'please execute command';
    field.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();

    expect(settings.user.terminalFinishPhrase).toBe('please execute command');
    expect((await registry.get(PLUGIN, 'terminalFinishPhrase')).user).toBe(
      'please execute command'
    );
    expect(Notification.error).not.toHaveBeenCalled();
  });

  it('ACC-TEXT-238-FINISH-CARD: the Terminal finishing phrase field follows a settings change made elsewhere', async () => {
    const { registry, settings } = await load();
    const card = await open(settings);
    expect(phraseInput(card).value).toBe('');

    await registry.set(
      PLUGIN,
      'terminalFinishPhrase',
      'please execute command'
    );
    expect(phraseInput(card).value).toBe('please execute command');
  });

  it('ACC-TEXT-238-FINISH-CARD: a refused save of the Terminal finishing phrase resets the field to the saved value and shows the error', async () => {
    const { registry, settings } = await load();
    await settings.set('terminalFinishPhrase', 'please execute command');
    const card = await open(settings);
    const field = phraseInput(card);
    expect(field.value).toBe('please execute command');

    jest
      .spyOn(settings, 'set')
      .mockRejectedValueOnce(new Error('The settings save failed'));
    field.value = 'another phrase';
    field.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();

    expect(Notification.error).toHaveBeenCalledWith('The settings save failed');
    expect(field.value).toBe('please execute command');
    expect((await registry.get(PLUGIN, 'terminalFinishPhrase')).user).toBe(
      'please execute command'
    );
  });

  it('ACC-STATUS-68-CARD: the card follows a settings change made elsewhere, until it is disposed', async () => {
    const { registry, settings } = await load();
    const card = await open(settings);

    await registry.set(PLUGIN, 'model', 'second-model');
    await registry.set(PLUGIN, 'language', 'pl');
    expect(chosen(card)).toEqual(['second-model']);
    expect(language(card).value).toBe('pl');

    // The panel disposes the card when it closes; the settings keep no listener of it.
    card.dispose();
    await registry.set(PLUGIN, 'model', 'bark-3.0-clean');
    expect(chosen(card)).toEqual(['second-model']);
  });

  it("DEF-STATUS-11-LANGUAGE-SELECT: the Language control is JupyterLab's HTMLSelect, a native select right of its label that lists the model's languages, and a change is saved", async () => {
    const { registry, settings } = await load();
    const card = await open(settings);
    const select = card.node.querySelector(
      '.jp-HTMLSelect.jp-DefaultStyle > select'
    ) as HTMLSelectElement;

    expect(select).toBeInstanceOf(HTMLSelectElement);
    expect(select.getAttribute('aria-label')).toBe('Language');
    expect(select.parentElement!.previousElementSibling!.textContent).toBe(
      'Language'
    );
    expect(
      Array.from(select.options).map(option => [
        option.value,
        option.textContent
      ])
    ).toEqual([
      ['en', 'English'],
      ['pl', 'Polish']
    ]);
    expect(select.value).toBe('en');

    select.value = 'pl';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect((await registry.get(PLUGIN, 'language')).user).toBe('pl');
    expect(Notification.error).not.toHaveBeenCalled();
  });

  it("ACC-MODEL-89-LANGFIT ACC-MODEL-90-AUTOLANG: the Language list holds exactly the chosen model's languages, auto named Auto, and follows a change of the model", async () => {
    const { registry, settings } = await load(
      ['bark-3.0-clean', 'hint', 'detect'],
      ['en', 'pl', 'auto', 'de']
    );
    const card = await open(settings, async () => [
      { ...MODELS[0], languages: ['en'] },
      { ...MODELS[0], id: 'hint', languages: ['en', 'pl'] },
      { ...MODELS[0], id: 'detect', languages: ['auto', 'de', 'pl'] }
    ]);
    expect(languages(card)).toEqual([['en', 'English']]);

    await registry.set(PLUGIN, 'model', 'hint');
    expect(languages(card)).toEqual([
      ['en', 'English'],
      ['pl', 'Polish']
    ]);
    expect(language(card).value).toBe('en');

    radio(card, 'detect').click();
    await flush();
    expect(languages(card)).toEqual([
      ['auto', 'Auto'],
      ['de', 'German'],
      ['pl', 'Polish']
    ]);
    await registry.set(PLUGIN, 'language', 'auto');
    expect(language(card).value).toBe('auto');
    expect(Notification.error).not.toHaveBeenCalled();
  });

  it('ACC-STATUS-134-LANG-SELECT: the Language row shows only while the chosen model offers more than one language, and a change of the model shows or hides it at once', async () => {
    const { registry, settings } = await load(['bark-3.0-clean', 'hint']);
    const card = await open(settings, async () => [
      { ...MODELS[0], languages: ['en'] },
      { ...MODELS[0], id: 'hint', languages: ['en', 'pl'] }
    ]);
    const row = language(card).closest('.jp-AudioSettings-row') as HTMLElement;
    expect(row.firstElementChild!.textContent).toBe('Language');
    expect(row.hidden).toBe(true);

    radio(card, 'hint').click();
    await flush();
    expect(row.hidden).toBe(false);
    expect(languages(card)).toEqual([
      ['en', 'English'],
      ['pl', 'Polish']
    ]);

    await registry.set(PLUGIN, 'model', 'bark-3.0-clean');
    expect(row.hidden).toBe(true);
    expect(Notification.error).not.toHaveBeenCalled();
  });

  it('ACC-STATUS-68-CARD: a save the settings refuse shows the error, and the card returns to the saved model', async () => {
    // The server lists a model the settings schema does not: the save fails its validation.
    const { settings } = await load(['bark-3.0-clean']);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const card = await open(settings);

    radio(card, 'second-model').click();
    expect(chosen(card)).toEqual(['second-model']);
    await flush();

    expect(Notification.error).toHaveBeenCalledWith(
      expect.stringContaining('failed to validate')
    );
    expect(chosen(card)).toEqual(['bark-3.0-clean']);
    expect(settings.composite.model).toBe('bark-3.0-clean');
  });

  it('ACC-STATUS-68-CARD: a failing model list shows its reason in the card', async () => {
    const { settings } = await load();
    const card = await open(settings, async () => {
      throw new Error('The speech model list failed: HTTP 500');
    });

    expect(card.node.textContent).toContain(
      'The speech model list failed: HTTP 500'
    );
    expect(card.node.querySelectorAll('input, select')).toHaveLength(0);
  });

  it('ACC-STATUS-68-CARD: a card disposed while the model list loads stays empty', async () => {
    const { settings } = await load();
    let answer: (models: IModel[]) => void = () => undefined;
    const card = await open(
      settings,
      () => new Promise<IModel[]>(resolve => (answer = resolve))
    );

    card.dispose();
    answer(MODELS);
    await flush();

    expect(card.node.querySelectorAll('input, select')).toHaveLength(0);
  });
});

describe('Transcription card: models on disk', () => {
  it('ACC-STATUS-71-DOWNLOAD ACC-STATUS-72-RESET ACC-STATUS-133-DOWNLOADED-LABEL: every model reads Downloaded or Not downloaded, with Reset for one that is downloaded and Download for one that is not', async () => {
    const { settings } = await load();
    const card = await open(settings);

    expect(disk(card)).toEqual([
      ['Downloaded', 'Reset'],
      ['Not downloaded', 'Download']
    ]);
    // Each button names its model, and only Reset is the destructive one.
    expect(
      Array.from(card.node.querySelectorAll('button')).map(button => [
        button.type,
        button.getAttribute('aria-label'),
        button.classList.contains('jp-mod-danger')
      ])
    ).toEqual([
      ['button', 'Reset Underdog Bark 3.0 Clean (ONNX)', true],
      ['button', 'Download Second Test Model', false]
    ]);
    // A button is no part of the model's label, so a click on it chooses no model.
    expect(card.node.querySelectorAll('label button')).toHaveLength(0);
  });

  it('ACC-STATUS-71-DOWNLOAD: Download opens the dialog for that model; the chosen model stays, and after the dialog the card shows the model on disk', async () => {
    const { registry, settings } = await load();
    const { list, models, actions } = server();
    const card = await open(settings, models, actions);

    action(card, 'second-model').click();
    expect(actions.download).toHaveBeenCalledTimes(1);
    expect(actions.download).toHaveBeenCalledWith(list[1]);
    expect(actions.reset).not.toHaveBeenCalled();
    await flush();

    expect(disk(card)).toEqual([
      ['Downloaded', 'Reset'],
      ['Downloaded', 'Reset']
    ]);
    expect(chosen(card)).toEqual(['bark-3.0-clean']);
    expect((await registry.get(PLUGIN, 'model')).user).toBeUndefined();
    expect(Notification.error).not.toHaveBeenCalled();
  });

  it('ACC-STATUS-71-DOWNLOAD: a dialog closed before the download leaves the model not on disk', async () => {
    const { settings } = await load();
    const { models, actions } = server();
    actions.download.mockImplementation(async () => undefined);
    const card = await open(settings, models, actions);

    action(card, 'second-model').click();
    await flush();

    expect(models).toHaveBeenCalledTimes(2);
    expect(disk(card)[1]).toEqual(['Not downloaded', 'Download']);
  });

  it('ACC-STATUS-71-DOWNLOAD: a card disposed while the dialog shows asks the server nothing after it', async () => {
    const { settings } = await load();
    const { models, actions } = server();
    let end: () => void = () => undefined;
    actions.download.mockImplementation(
      () => new Promise<void>(resolve => (end = resolve))
    );
    const card = await open(settings, models, actions);

    action(card, 'second-model').click();
    // A click in the dialog is a click outside the panel, which closes and disposes the card.
    card.dispose();
    end();
    await flush();

    expect(models).toHaveBeenCalledTimes(1);
  });

  it('ACC-STATUS-72-RESET: Reset deletes that model; the card then shows it as not on disk, and the chosen model stays', async () => {
    const { settings } = await load();
    const { list, models, actions } = server();
    const card = await open(settings, models, actions);

    action(card, 'bark-3.0-clean').click();
    expect(actions.reset).toHaveBeenCalledTimes(1);
    expect(actions.reset).toHaveBeenCalledWith(list[0]);
    expect(actions.download).not.toHaveBeenCalled();
    await flush();

    expect(disk(card)).toEqual([
      ['Not downloaded', 'Download'],
      ['Not downloaded', 'Download']
    ]);
    expect(chosen(card)).toEqual(['bark-3.0-clean']);
  });

  it('ACC-STATUS-72-RESET: the second click of a double-click on Reset does not download the model again', async () => {
    const { settings } = await load();
    const { models, actions } = server();
    const card = await open(settings, models, actions);

    action(card, 'bark-3.0-clean').click();
    await flush();
    expect(disk(card)[0]).toEqual(['Not downloaded', 'Download']);
    action(card, 'bark-3.0-clean').dispatchEvent(
      new MouseEvent('click', { bubbles: true, detail: 2 })
    );
    await flush();

    expect(actions.reset).toHaveBeenCalledTimes(1);
    expect(actions.download).not.toHaveBeenCalled();
  });

  it('ACC-STATUS-72-RESET: a reset the server refuses shows the error, and the model stays on disk in the card', async () => {
    const { settings } = await load();
    const { models, actions } = server();
    actions.reset.mockRejectedValue(
      new Error('The reset of Underdog Bark 3.0 Clean (ONNX) failed: HTTP 500')
    );
    const card = await open(settings, models, actions);

    action(card, 'bark-3.0-clean').click();
    await flush();

    expect(Notification.error).toHaveBeenCalledWith(
      'The reset of Underdog Bark 3.0 Clean (ONNX) failed: HTTP 500'
    );
    expect(disk(card)[0]).toEqual(['Downloaded', 'Reset']);
  });

  it('ACC-STATUS-72-RESET: Reset is disabled for the model dictation runs with, from its start to its stop', async () => {
    const { settings } = await load();
    const { list, models, actions, run } = server();
    list[1].downloaded = true;
    const card = await open(settings, models, actions);
    expect(disk(card)).toEqual([
      ['Downloaded', 'Reset'],
      ['Downloaded', 'Reset']
    ]);

    run('second-model');
    expect(disk(card)).toEqual([
      ['Downloaded', 'Reset'],
      ['Downloaded', 'Reset (disabled)']
    ]);
    action(card, 'second-model').click();
    expect(actions.reset).not.toHaveBeenCalled();

    run();
    expect(disk(card)[1]).toEqual(['Downloaded', 'Reset']);

    // The panel disposes the card when it closes; it follows dictation no longer.
    run('bark-3.0-clean');
    expect(disk(card)[0]).toEqual(['Downloaded', 'Reset (disabled)']);
    card.dispose();
    run();
    expect(disk(card)[0]).toEqual(['Downloaded', 'Reset (disabled)']);
  });

  it('ACC-STATUS-72-RESET: a card opened while dictation runs has Reset disabled for its model', async () => {
    const { settings } = await load();
    const { models, actions, run } = server();
    run('bark-3.0-clean');
    const card = await open(settings, models, actions);

    expect(disk(card)[0]).toEqual(['Downloaded', 'Reset (disabled)']);
  });
});
