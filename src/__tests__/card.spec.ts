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

// The caret of the Language select and the phrase delete glyph; the package does not load
// in Jest.
jest.mock('@jupyterlab/ui-components', () => ({
  caretDownEmptyIcon: { element: () => document.createElement('span') },
  deleteIcon: { element: () => document.createElement('span') }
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
  return card.node.querySelector('select[data-setting="language"]')!;
}

/** The first Phrase field of the finishing phrase section. */
function phraseInput(card: TranscriptionCard): HTMLInputElement {
  return phraseInputs(card)[0];
}

/** Every Phrase field of the finishing phrase section, one per line (ACC-TEXT-248). */
function phraseInputs(card: TranscriptionCard): HTMLInputElement[] {
  return Array.from(
    card.node.querySelectorAll('input[data-setting="terminalFinishPhrases"]')
  );
}

/** The delete button of each Phrase field, in order (ACC-TEXT-250). */
function deletePhrases(card: TranscriptionCard): HTMLButtonElement[] {
  return Array.from(
    card.node.querySelectorAll('button.jp-Dictation-phraseDelete')
  );
}

/** The Add phrase button of the finishing phrase section. */
function addPhrase(card: TranscriptionCard): HTMLButtonElement {
  return card.node.querySelector('button.jp-Dictation-phraseAdd')!;
}

/** Types `value` into a Phrase field and leaves it, as the user does. */
async function type(field: HTMLInputElement, value: string) {
  field.value = value;
  field.dispatchEvent(new Event('change', { bubbles: true }));
  await flush();
}

/** The Key to send dropdown of the finishing phrase section. */
function keySelect(card: TranscriptionCard): HTMLSelectElement {
  return card.node.querySelector('select[data-setting="terminalFinishKey"]')!;
}

/** The Record key button beside the Key to send dropdown (ACC-TEXT-251). */
function recordKey(card: TranscriptionCard): HTMLButtonElement {
  return card.node.querySelector('button.jp-Dictation-keyRecord')!;
}

/** Presses a key on the page; true when a listener took it (prevented its default). */
function press(init: KeyboardEventInit): boolean {
  const event = new KeyboardEvent('keydown', {
    ...init,
    bubbles: true,
    cancelable: true
  });
  document.body.dispatchEvent(event);
  return event.defaultPrevented;
}

/** The enable switch of the finishing phrase section. */
function finishSwitch(card: TranscriptionCard): HTMLButtonElement {
  return card.node.querySelector('button[role="switch"]') as HTMLButtonElement;
}

/** The continue switch of the finishing phrase section. */
function continueSwitch(card: TranscriptionCard): HTMLButtonElement {
  return card.node.querySelector(
    'button[data-setting="terminalFinishContinue"]'
  ) as HTMLButtonElement;
}

/** The finishing phrase section. */
function finishSection(card: TranscriptionCard): HTMLElement {
  return card.node.querySelector('.jp-Dictation-finish') as HTMLElement;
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

  it('ACC-TEXT-238-FINISH-CARD: the Phrase field sits in the Send transcription for execution section after the Language row, is empty by default and shows a saved phrase', async () => {
    const { settings } = await load();
    const card = await open(settings);
    const field = phraseInput(card);

    expect(field).toBeInstanceOf(HTMLInputElement);
    expect(field.type).toBe('text');
    expect(field.dataset.setting).toBe('terminalFinishPhrases');
    expect(field.getAttribute('placeholder')).toBe('please execute command');
    expect(field.value).toBe('');
    expect(phraseInputs(card)).toHaveLength(1);
    const section = finishSection(card);
    expect(section.previousElementSibling).toBe(
      language(card).closest('.jp-AudioSettings-row')
    );
    const phraseLabel = field
      .closest('.jp-Dictation-finishRow')!
      .querySelector('label')!;
    expect(phraseLabel.textContent).toBe('Phrase');
    expect(field.labels).toContain(phraseLabel);
    expect(
      section.querySelector('.jp-AudioSettings-settingTitle')!.textContent
    ).toBe('Send transcription for execution');
    expect(
      section.querySelector('.jp-AudioSettings-settingDescription')!.textContent
    ).toBe(
      'Say this phrase last when dictating into a terminal to run the command. The phrase is not typed.'
    );

    const saved = await load();
    await saved.registry.set(PLUGIN, 'terminalFinishPhrases', [
      'please execute command'
    ]);
    const savedCard = await open(saved.settings);
    expect(phraseInput(savedCard).value).toBe('please execute command');
  });

  it('ACC-TEXT-238-FINISH-CARD: a change of the Phrase field is saved to the dictation settings', async () => {
    const { registry, settings } = await load();
    const card = await open(settings);
    await type(phraseInput(card), 'please execute command');

    expect(settings.user.terminalFinishPhrases).toEqual([
      'please execute command'
    ]);
    expect((await registry.get(PLUGIN, 'terminalFinishPhrases')).user).toEqual([
      'please execute command'
    ]);
    expect(Notification.error).not.toHaveBeenCalled();
  });

  it('ACC-TEXT-238-FINISH-CARD: the Phrase field follows a settings change made elsewhere', async () => {
    const { registry, settings } = await load();
    const card = await open(settings);
    expect(phraseInput(card).value).toBe('');

    await registry.set(PLUGIN, 'terminalFinishPhrases', [
      'please execute command'
    ]);
    expect(phraseInput(card).value).toBe('please execute command');
  });

  it('ACC-TEXT-238-FINISH-CARD: a refused save of the Phrase field resets it to the saved value and shows the error', async () => {
    const { registry, settings } = await load();
    await settings.set('terminalFinishPhrases', ['please execute command']);
    const card = await open(settings);
    expect(phraseInput(card).value).toBe('please execute command');

    jest
      .spyOn(settings, 'set')
      .mockRejectedValueOnce(new Error('The settings save failed'));
    await type(phraseInput(card), 'another phrase');

    expect(Notification.error).toHaveBeenCalledWith('The settings save failed');
    expect(phraseInput(card).value).toBe('please execute command');
    expect((await registry.get(PLUGIN, 'terminalFinishPhrases')).user).toEqual([
      'please execute command'
    ]);
  });

  it('ACC-TEXT-239-FINISH-KEY: the Key to send dropdown lists Enter, Shift+Enter, Ctrl+Enter and Cmd+Enter, enter by default, and shows a saved key', async () => {
    const { settings } = await load();
    const card = await open(settings);
    const select = keySelect(card);

    expect(select).toBeInstanceOf(HTMLSelectElement);
    expect(select.dataset.setting).toBe('terminalFinishKey');
    expect(
      Array.from(select.options).map(option => [
        option.value,
        option.textContent
      ])
    ).toEqual([
      ['enter', 'Enter'],
      ['shift+enter', 'Shift+Enter'],
      ['ctrl+enter', 'Ctrl+Enter'],
      ['cmd+enter', 'Cmd+Enter']
    ]);
    expect(select.value).toBe('enter');
    const label = select
      .closest('.jp-Dictation-finishRow')!
      .querySelector('label')!;
    expect(label.textContent).toBe('Key to send');
    expect(select.labels).toContain(label);

    const saved = await load();
    await saved.registry.set(PLUGIN, 'terminalFinishKey', 'shift+enter');
    const savedCard = await open(saved.settings);
    expect(keySelect(savedCard).value).toBe('shift+enter');
  });

  it('ACC-TEXT-239-FINISH-KEY: a change of the Key to send dropdown is saved and follows a settings change made elsewhere', async () => {
    const { registry, settings } = await load();
    const card = await open(settings);
    const select = keySelect(card);

    select.value = 'ctrl+enter';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();

    expect(settings.user.terminalFinishKey).toBe('ctrl+enter');
    expect((await registry.get(PLUGIN, 'terminalFinishKey')).user).toBe(
      'ctrl+enter'
    );
    expect(Notification.error).not.toHaveBeenCalled();

    await registry.set(PLUGIN, 'terminalFinishKey', 'cmd+enter');
    expect(select.value).toBe('cmd+enter');
  });

  it('ACC-TEXT-251-KEY-RECORD: Record key saves the next combination pressed, ctrl+j, lists it as Ctrl+J after the four keys and selects it; a modifier alone is no combination', async () => {
    const { registry, settings } = await load();
    const card = await open(settings);
    const record = recordKey(card);
    expect(record.textContent).toBe('Record key');
    expect(record.closest('.jp-Dictation-finishRow')).toBe(
      keySelect(card).closest('.jp-Dictation-finishRow')
    );

    record.click();
    expect(record.getAttribute('aria-pressed')).toBe('true');
    expect(press({ key: 'Control', keyCode: 17, ctrlKey: true })).toBe(false);
    expect(record.getAttribute('aria-pressed')).toBe('true');
    // The combination reaches no JupyterLab shortcut and no other listener.
    expect(press({ key: 'j', keyCode: 74, ctrlKey: true })).toBe(true);
    await flush();

    expect((await registry.get(PLUGIN, 'terminalFinishKey')).user).toBe(
      'ctrl+j'
    );
    expect(record.getAttribute('aria-pressed')).toBe('false');
    expect(record.textContent).toBe('Record key');
    const options = (select: HTMLSelectElement) =>
      Array.from(select.options).map(option => [
        option.value,
        option.textContent
      ]);
    expect(options(keySelect(card))).toEqual([
      ['enter', 'Enter'],
      ['shift+enter', 'Shift+Enter'],
      ['ctrl+enter', 'Ctrl+Enter'],
      ['cmd+enter', 'Cmd+Enter'],
      ['ctrl+j', 'Ctrl+J']
    ]);
    expect(keySelect(card).value).toBe('ctrl+j');
    // Recording ended: the next key press is not taken.
    expect(press({ key: 'k', keyCode: 75, ctrlKey: true })).toBe(false);
    expect(Notification.error).not.toHaveBeenCalled();

    // A saved recorded combination is listed when the card loads.
    const reopened = await open(settings);
    expect(options(keySelect(reopened)).pop()).toEqual(['ctrl+j', 'Ctrl+J']);
    expect(keySelect(reopened).value).toBe('ctrl+j');

    // Choosing one of the four keys again leaves only the four listed.
    await registry.set(PLUGIN, 'terminalFinishKey', 'enter');
    expect(options(keySelect(card))).toHaveLength(4);
    expect(keySelect(card).value).toBe('enter');
  });

  it('ACC-TEXT-251-KEY-RECORD: Escape cancels the recording and saves nothing', async () => {
    const { registry, settings } = await load();
    const card = await open(settings);
    const record = recordKey(card);

    record.click();
    expect(press({ key: 'Escape', keyCode: 27 })).toBe(true);
    await flush();

    expect(record.getAttribute('aria-pressed')).toBe('false');
    expect(record.textContent).toBe('Record key');
    expect(
      (await registry.get(PLUGIN, 'terminalFinishKey')).user
    ).toBeUndefined();
    expect(keySelect(card).value).toBe('enter');
    expect(press({ key: 'j', keyCode: 74, ctrlKey: true })).toBe(false);
  });

  it('ACC-TEXT-253-CTRLC-REFUSE: Ctrl+C pressed after Record key is not saved; the saved key stays and an error says why', async () => {
    const { registry, settings } = await load();
    await settings.set('terminalFinishKey', 'ctrl+j');
    const card = await open(settings);

    recordKey(card).click();
    expect(press({ key: 'c', keyCode: 67, ctrlKey: true })).toBe(true);
    await flush();

    expect(Notification.error).toHaveBeenCalledWith(
      'Ctrl+C cannot be the terminal finishing key because it stops the running command.'
    );
    expect((await registry.get(PLUGIN, 'terminalFinishKey')).user).toBe(
      'ctrl+j'
    );
    expect(keySelect(card).value).toBe('ctrl+j');
    expect(recordKey(card).getAttribute('aria-pressed')).toBe('false');
  });

  it('ACC-TEXT-251-KEY-RECORD ACC-TEXT-244-FINISH-DISABLED: Record key is disabled with the enable switch off and enabled with it on', async () => {
    const { settings } = await load();
    const card = await open(settings);
    expect(recordKey(card).disabled).toBe(false);

    finishSwitch(card).click();
    await flush();
    expect(recordKey(card).disabled).toBe(true);

    finishSwitch(card).click();
    await flush();
    expect(recordKey(card).disabled).toBe(false);
  });

  it('ACC-TEXT-240-FINISH-TOGGLE: the enable switch is on by default and clicking it saves terminalFinishEnabled false', async () => {
    const { registry, settings } = await load();
    await settings.set('terminalFinishPhrases', ['please execute command']);
    const card = await open(settings);
    const toggle = finishSwitch(card);

    expect(toggle).toBeInstanceOf(HTMLButtonElement);
    expect(toggle.classList).toContain('jp-switch');
    expect(toggle.getAttribute('role')).toBe('switch');
    expect(toggle.getAttribute('aria-label')).toBe(
      'Enable send transcription for execution'
    );
    expect(toggle.querySelector('div.jp-switch-track')).not.toBeNull();
    expect(toggle.getAttribute('aria-checked')).toBe('true');

    toggle.click();
    await flush();

    expect(settings.user.terminalFinishEnabled).toBe(false);
    expect((await registry.get(PLUGIN, 'terminalFinishEnabled')).user).toBe(
      false
    );
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(Notification.error).not.toHaveBeenCalled();
  });

  it('ACC-TEXT-240-FINISH-TOGGLE: the enable switch shows a saved false and follows a settings change made elsewhere', async () => {
    const { registry, settings } = await load();
    await settings.set('terminalFinishEnabled', false);
    const card = await open(settings);
    const toggle = finishSwitch(card);

    expect(toggle.getAttribute('aria-checked')).toBe('false');
    await registry.set(PLUGIN, 'terminalFinishEnabled', true);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    await registry.set(PLUGIN, 'terminalFinishEnabled', false);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
  });

  it('ACC-TEXT-240-FINISH-TOGGLE: a refused save of the enable switch resets it to the saved value and shows the error', async () => {
    const { registry, settings } = await load();
    await settings.set('terminalFinishPhrases', ['please execute command']);
    const card = await open(settings);
    const toggle = finishSwitch(card);
    expect(toggle.getAttribute('aria-checked')).toBe('true');

    jest
      .spyOn(settings, 'set')
      .mockRejectedValueOnce(new Error('The settings save failed'));
    toggle.click();
    await flush();

    expect(Notification.error).toHaveBeenCalledWith('The settings save failed');
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect((await registry.get(PLUGIN, 'terminalFinishEnabled')).user).toBe(
      undefined
    );
  });

  it('ACC-TEXT-241-FINISH-HELP: the section shows the title and description, labels and controls carry title tooltips, labels are associated with controls and no separate info icon exists', async () => {
    const { settings } = await load();
    const card = await open(settings);
    const section = finishSection(card);
    const phraseTip =
      'The last words you say when dictating into a terminal. The phrase is not typed.';
    const keyTip =
      'Written into the terminal after the command. Enter runs it; Shift+Enter sends a line feed; Ctrl+Enter and Cmd+Enter send Enter.';
    const switchTip =
      'Turn the finishing phrase on or off. Off keeps the phrase saved and types it as ordinary text.';
    const continueTip =
      'When on, dictation continues after the finishing phrase runs the command. Off finishes dictation.';

    expect(
      section.querySelector('.jp-AudioSettings-settingTitle')!.textContent
    ).toBe('Send transcription for execution');
    expect(
      section.querySelector('.jp-AudioSettings-settingDescription')!.textContent
    ).toBe(
      'Say this phrase last when dictating into a terminal to run the command. The phrase is not typed.'
    );

    const phrase = phraseInput(card);
    const phraseLabel = phrase
      .closest('.jp-Dictation-finishRow')!
      .querySelector('label') as HTMLLabelElement;
    expect(phraseLabel.textContent).toBe('Phrase');
    expect(phraseLabel.title).toBe(phraseTip);
    expect(phrase.title).toBe(phraseTip);
    expect(phrase.labels).toContain(phraseLabel);

    const key = keySelect(card);
    const keyLabel = key
      .closest('.jp-Dictation-finishRow')!
      .querySelector('label') as HTMLLabelElement;
    expect(keyLabel.textContent).toBe('Key to send');
    expect(keyLabel.title).toBe(keyTip);
    expect(key.title).toBe(keyTip);
    expect(key.labels).toContain(keyLabel);

    const toggle = finishSwitch(card);
    expect(toggle.title).toBe(switchTip);
    expect(toggle.getAttribute('aria-label')).toBe(
      'Enable send transcription for execution'
    );

    const cont = continueSwitch(card);
    const continueLabel = cont
      .closest('.jp-Dictation-finishRow')!
      .querySelector('label') as HTMLLabelElement;
    expect(continueLabel.textContent).toBe('Continue after phrase');
    expect(continueLabel.title).toBe(continueTip);
    expect(continueLabel.htmlFor).toBe(cont.id);
    expect(cont.labels).toContain(continueLabel);
    expect(cont.title).toBe(continueTip);
    expect(cont.getAttribute('aria-label')).toBe(
      'Continue transcription after the finishing phrase'
    );

    // No separate info icons: the labels hold only their text and no info element exists.
    expect(
      Array.from(section.querySelectorAll('label')).map(
        label => label.childElementCount
      )
    ).toEqual([0, 0, 0]);
    expect(
      section.querySelectorAll('[class*="info"], [class*="Info"], [data-info]')
    ).toHaveLength(0);
  });

  it('ACC-TEXT-243-FINISH-CONTINUE: the continue switch is on by default, associated with its label, and clicking it saves terminalFinishContinue false', async () => {
    const { registry, settings } = await load();
    await settings.set('terminalFinishPhrases', ['please execute command']);
    const card = await open(settings);
    const toggle = continueSwitch(card);
    const label = toggle
      .closest('.jp-Dictation-finishRow')!
      .querySelector('label') as HTMLLabelElement;
    const tip =
      'When on, dictation continues after the finishing phrase runs the command. Off finishes dictation.';

    expect(toggle).toBeInstanceOf(HTMLButtonElement);
    expect(toggle.classList).toContain('jp-switch');
    expect(toggle.getAttribute('role')).toBe('switch');
    expect(toggle.id).toMatch(/-continue$/);
    expect(label.htmlFor).toBe(toggle.id);
    expect(label.textContent).toBe('Continue after phrase');
    expect(label.title).toBe(tip);
    expect(toggle.labels).toContain(label);
    expect(toggle.dataset.setting).toBe('terminalFinishContinue');
    expect(toggle.getAttribute('aria-label')).toBe(
      'Continue transcription after the finishing phrase'
    );
    expect(toggle.title).toBe(tip);
    expect(toggle.querySelector('div.jp-switch-track')).not.toBeNull();
    expect(toggle.getAttribute('aria-checked')).toBe('true');

    toggle.click();
    await flush();

    expect(settings.user.terminalFinishContinue).toBe(false);
    expect((await registry.get(PLUGIN, 'terminalFinishContinue')).user).toBe(
      false
    );
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(Notification.error).not.toHaveBeenCalled();
  });

  it('ACC-TEXT-243-FINISH-CONTINUE: the continue switch shows a saved false and follows a settings change made elsewhere', async () => {
    const { registry, settings } = await load();
    await settings.set('terminalFinishContinue', false);
    const card = await open(settings);
    const toggle = continueSwitch(card);

    expect(toggle.getAttribute('aria-checked')).toBe('false');
    await registry.set(PLUGIN, 'terminalFinishContinue', true);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    await registry.set(PLUGIN, 'terminalFinishContinue', false);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
  });

  it('ACC-TEXT-243-FINISH-CONTINUE: a refused save of the continue switch resets it to the saved value and shows the error', async () => {
    const { registry, settings } = await load();
    await settings.set('terminalFinishPhrases', ['please execute command']);
    const card = await open(settings);
    const toggle = continueSwitch(card);
    expect(toggle.getAttribute('aria-checked')).toBe('true');

    jest
      .spyOn(settings, 'set')
      .mockRejectedValueOnce(new Error('The settings save failed'));
    toggle.click();
    await flush();

    expect(Notification.error).toHaveBeenCalledWith('The settings save failed');
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect((await registry.get(PLUGIN, 'terminalFinishContinue')).user).toBe(
      undefined
    );
  });

  it('ACC-TEXT-244-FINISH-DISABLED: with the enable switch on and the phrase empty the Phrase field, Key to send and continue switch are enabled', async () => {
    const { settings } = await load();
    const card = await open(settings);

    expect(phraseInput(card).disabled).toBe(false);
    expect(addPhrase(card).disabled).toBe(false);
    expect(finishSwitch(card).disabled).toBe(false);
    expect(keySelect(card).disabled).toBe(false);
    expect(continueSwitch(card).disabled).toBe(false);
    expect(
      Array.from(
        finishSection(card).querySelectorAll('.jp-Dictation-finishRow')
      ).map(row => row.classList.contains('jp-Dictation-finishRowDisabled'))
    ).toEqual([false, false, false]);
    expect(finishSwitch(card).getAttribute('aria-checked')).toBe('true');
    expect(continueSwitch(card).getAttribute('aria-checked')).toBe('true');
    expect(keySelect(card).value).toBe('enter');
  });

  it('ACC-TEXT-244-FINISH-DISABLED: switching the enable switch off disables the Phrase field, Key to send and continue switch and marks their rows disabled; switching it back on enables them', async () => {
    const { settings } = await load();
    const card = await open(settings);
    const toggle = finishSwitch(card);
    const rows = () =>
      Array.from(
        finishSection(card).querySelectorAll('.jp-Dictation-finishRow')
      ).map(row => row.classList.contains('jp-Dictation-finishRowDisabled'));

    toggle.click();
    await flush();

    expect(settings.user.terminalFinishEnabled).toBe(false);
    expect(toggle.disabled).toBe(false);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(phraseInput(card).disabled).toBe(true);
    expect(addPhrase(card).disabled).toBe(true);
    expect(keySelect(card).disabled).toBe(true);
    expect(continueSwitch(card).disabled).toBe(true);
    expect(rows()).toEqual([true, true, true]);
    expect(Notification.error).not.toHaveBeenCalled();

    toggle.click();
    await flush();

    expect(settings.user.terminalFinishEnabled).toBe(true);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(phraseInput(card).disabled).toBe(false);
    expect(addPhrase(card).disabled).toBe(false);
    expect(keySelect(card).disabled).toBe(false);
    expect(continueSwitch(card).disabled).toBe(false);
    expect(rows()).toEqual([false, false, false]);
  });

  it('ACC-TEXT-244-FINISH-DISABLED: a terminalFinishEnabled change made elsewhere disables and enables the three controls', async () => {
    const { registry, settings } = await load();
    const card = await open(settings);
    expect(phraseInput(card).disabled).toBe(false);

    await registry.set(PLUGIN, 'terminalFinishEnabled', false);
    expect(finishSwitch(card).getAttribute('aria-checked')).toBe('false');
    expect(finishSwitch(card).disabled).toBe(false);
    expect(phraseInput(card).disabled).toBe(true);
    expect(keySelect(card).disabled).toBe(true);
    expect(continueSwitch(card).disabled).toBe(true);

    await registry.set(PLUGIN, 'terminalFinishEnabled', true);
    expect(finishSwitch(card).getAttribute('aria-checked')).toBe('true');
    expect(phraseInput(card).disabled).toBe(false);
    expect(keySelect(card).disabled).toBe(false);
    expect(continueSwitch(card).disabled).toBe(false);
  });

  it('ACC-TEXT-244-FINISH-DISABLED: a refused save of the enable switch resets the controls to the saved state and shows the error', async () => {
    const { registry, settings } = await load();
    const card = await open(settings);
    const toggle = finishSwitch(card);

    jest
      .spyOn(settings, 'set')
      .mockRejectedValueOnce(new Error('The settings save failed'));
    toggle.click();
    await flush();

    expect(Notification.error).toHaveBeenCalledWith('The settings save failed');
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect((await registry.get(PLUGIN, 'terminalFinishEnabled')).user).toBe(
      undefined
    );
    expect(phraseInput(card).disabled).toBe(false);
    expect(keySelect(card).disabled).toBe(false);
    expect(continueSwitch(card).disabled).toBe(false);
  });

  it('ACC-TEXT-244-FINISH-DISABLED: a refused save of the Phrase field leaves the saved phrase and control states', async () => {
    const { settings } = await load();
    await settings.set('terminalFinishPhrases', ['please execute command']);
    const card = await open(settings);
    expect(finishSwitch(card).disabled).toBe(false);
    expect(keySelect(card).disabled).toBe(false);
    expect(continueSwitch(card).disabled).toBe(false);

    jest
      .spyOn(settings, 'set')
      .mockRejectedValueOnce(new Error('The settings save failed'));
    await type(phraseInput(card), 'another phrase');

    expect(Notification.error).toHaveBeenCalledWith('The settings save failed');
    expect(phraseInput(card).value).toBe('please execute command');
    expect(phraseInput(card).disabled).toBe(false);
    expect(addPhrase(card).disabled).toBe(false);
    expect(finishSwitch(card).disabled).toBe(false);
    expect(keySelect(card).disabled).toBe(false);
    expect(continueSwitch(card).disabled).toBe(false);
  });

  it('ACC-TEXT-248-FINISH-MULTI: the card shows one Phrase field per saved phrase, in order, with Add phrase after them', async () => {
    const { settings } = await load();
    await settings.set('terminalFinishPhrases', [
      'please execute command',
      'run it'
    ]);
    const card = await open(settings);
    const fields = phraseInputs(card);

    expect(fields.map(field => field.value)).toEqual([
      'please execute command',
      'run it'
    ]);
    const button = addPhrase(card);
    expect(button).toBeInstanceOf(HTMLButtonElement);
    expect(button.type).toBe('button');
    expect(button.textContent).toBe('Add phrase');
    // Each field is followed by its delete button (ACC-TEXT-250), the last one by Add phrase.
    expect(fields[1].nextElementSibling!.nextElementSibling).toBe(button);
    // The Phrase label names the first field.
    expect(fields[0].labels![0].textContent).toBe('Phrase');
    for (const field of fields) {
      expect(field.title).toBe(
        'The last words you say when dictating into a terminal. The phrase is not typed.'
      );
    }
  });

  it('ACC-TEXT-248-FINISH-MULTI: Add phrase adds an empty focused field and saves nothing; a phrase typed in it saves the list', async () => {
    const { registry, settings } = await load();
    await settings.set('terminalFinishPhrases', ['please execute command']);
    const card = await open(settings);
    const set = jest.spyOn(settings, 'set');

    addPhrase(card).click();
    await flush();

    const fields = phraseInputs(card);
    expect(fields.map(field => field.value)).toEqual([
      'please execute command',
      ''
    ]);
    expect(document.activeElement).toBe(fields[1]);
    expect(set).not.toHaveBeenCalled();

    await type(fields[1], '  run it ');

    expect(set).toHaveBeenCalledWith('terminalFinishPhrases', [
      'please execute command',
      'run it'
    ]);
    expect((await registry.get(PLUGIN, 'terminalFinishPhrases')).user).toEqual([
      'please execute command',
      'run it'
    ]);
    // The save leaves the fields and the focus where they are.
    expect(phraseInputs(card)[1]).toBe(fields[1]);
    expect(document.activeElement).toBe(fields[1]);
    expect(Notification.error).not.toHaveBeenCalled();
  });

  it('ACC-TEXT-248-FINISH-MULTI: a cleared line is dropped from the saved list and an empty line is ignored', async () => {
    const { registry, settings } = await load();
    await settings.set('terminalFinishPhrases', [
      'please execute command',
      'run it'
    ]);
    const card = await open(settings);
    addPhrase(card).click();

    await type(phraseInputs(card)[0], '');

    expect((await registry.get(PLUGIN, 'terminalFinishPhrases')).user).toEqual([
      'run it'
    ]);
    expect(phraseInputs(card).map(field => field.value)).toEqual([
      '',
      'run it',
      ''
    ]);
  });

  it('ACC-TEXT-248-FINISH-MULTI: the fields follow a settings change made elsewhere, one empty field for none', async () => {
    const { registry, settings } = await load();
    const card = await open(settings);
    expect(phraseInputs(card).map(field => field.value)).toEqual(['']);

    await registry.set(PLUGIN, 'terminalFinishPhrases', [
      'please execute command',
      'run it'
    ]);
    expect(phraseInputs(card).map(field => field.value)).toEqual([
      'please execute command',
      'run it'
    ]);

    await registry.set(PLUGIN, 'terminalFinishPhrases', ['run it']);
    expect(phraseInputs(card).map(field => field.value)).toEqual(['run it']);

    await registry.set(PLUGIN, 'terminalFinishPhrases', []);
    expect(phraseInputs(card).map(field => field.value)).toEqual(['']);
    expect(phraseInput(card).labels![0].textContent).toBe('Phrase');
  });

  it('DEF-TEXT-60-PHRASE-RACE: a save that finishes while the user types in a new Add phrase line leaves the line, its text and the focus; a change made elsewhere redraws the lines', async () => {
    const { registry, settings } = await load();
    await settings.set('terminalFinishPhrases', ['please execute command']);
    const card = await open(settings);
    // The registry emits changed after the connector's save, which waits for release().
    let release!: () => void;
    const save = registry.connector.save.bind(registry.connector);
    jest
      .spyOn(registry.connector, 'save')
      .mockImplementationOnce(async (id, raw) => {
        await new Promise<void>(resolve => (release = resolve));
        return save(id, raw);
      });

    // The first line is left for Add phrase, which saves it; the user types in the new line.
    await type(phraseInput(card), 'run it');
    addPhrase(card).click();
    const line = phraseInputs(card)[1];
    line.value = 'go';
    release();
    await flush();

    expect(settings.composite.terminalFinishPhrases).toEqual(['run it']);
    expect(phraseInputs(card)[1]).toBe(line);
    expect(line.value).toBe('go');
    expect(document.activeElement).toBe(line);

    await registry.set(PLUGIN, 'terminalFinishPhrases', ['stop', 'halt']);
    expect(phraseInputs(card).map(field => field.value)).toEqual([
      'stop',
      'halt'
    ]);
  });

  it('ACC-TEXT-248-FINISH-MULTI ACC-TEXT-244-FINISH-DISABLED: with the enable switch off every Phrase field and Add phrase are disabled, and enabled again when it is on', async () => {
    const { registry, settings } = await load();
    await settings.set('terminalFinishPhrases', [
      'please execute command',
      'run it'
    ]);
    const card = await open(settings);
    const disabled = () => [
      ...phraseInputs(card).map(field => field.disabled),
      addPhrase(card).disabled
    ];
    expect(disabled()).toEqual([false, false, false]);

    finishSwitch(card).click();
    await flush();
    expect(disabled()).toEqual([true, true, true]);

    // Fields drawn while the switch is off are disabled too.
    await registry.set(PLUGIN, 'terminalFinishPhrases', ['a', 'b', 'c']);
    expect(disabled()).toEqual([true, true, true, true]);

    finishSwitch(card).click();
    await flush();
    expect(disabled()).toEqual([false, false, false, false]);
  });

  it('ACC-TEXT-250-FINISH-DELETE: each Phrase field has a delete button beside it; a click removes that line and saves the remaining phrases in order', async () => {
    const { registry, settings } = await load();
    await settings.set('terminalFinishPhrases', [
      'please execute command',
      'run it',
      'go'
    ]);
    const card = await open(settings);
    const fields = phraseInputs(card);
    const buttons = deletePhrases(card);
    expect(buttons).toHaveLength(3);
    buttons.forEach((button, index) => {
      expect(button.type).toBe('button');
      expect(button.title).toBe('Delete phrase');
      expect(button.getAttribute('aria-label')).toBe('Delete phrase');
      expect(button.classList.contains('jp-Dictation-modelAction')).toBe(false);
      expect(fields[index].nextElementSibling).toBe(button);
    });

    buttons[1].click();
    await flush();

    expect((await registry.get(PLUGIN, 'terminalFinishPhrases')).user).toEqual([
      'please execute command',
      'go'
    ]);
    expect(phraseInputs(card).map(field => field.value)).toEqual([
      'please execute command',
      'go'
    ]);
    expect(deletePhrases(card)).toHaveLength(2);

    // Deleting the first line leaves the Phrase label naming the next one.
    deletePhrases(card)[0].click();
    await flush();

    expect((await registry.get(PLUGIN, 'terminalFinishPhrases')).user).toEqual([
      'go'
    ]);
    expect(phraseInputs(card).map(field => field.value)).toEqual(['go']);
    expect(phraseInput(card).labels![0].textContent).toBe('Phrase');
    expect(Notification.error).not.toHaveBeenCalled();
  });

  it('ACC-TEXT-250-FINISH-DELETE: deleting the last line leaves one empty line and saves no phrase', async () => {
    const { registry, settings } = await load();
    await settings.set('terminalFinishPhrases', ['run it']);
    const card = await open(settings);

    deletePhrases(card)[0].click();
    await flush();

    expect((await registry.get(PLUGIN, 'terminalFinishPhrases')).user).toEqual(
      []
    );
    expect(phraseInputs(card).map(field => field.value)).toEqual(['']);
    expect(deletePhrases(card)).toHaveLength(1);
    expect(phraseInput(card).labels![0].textContent).toBe('Phrase');
  });

  it('ACC-TEXT-250-FINISH-DELETE ACC-TEXT-244-FINISH-DISABLED: with the enable switch off every delete button is disabled, and enabled again when it is on', async () => {
    const { settings } = await load();
    await settings.set('terminalFinishPhrases', [
      'please execute command',
      'run it'
    ]);
    const card = await open(settings);
    const disabled = () => deletePhrases(card).map(button => button.disabled);
    expect(disabled()).toEqual([false, false]);

    finishSwitch(card).click();
    await flush();
    expect(disabled()).toEqual([true, true]);

    finishSwitch(card).click();
    await flush();
    expect(disabled()).toEqual([false, false]);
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
      Array.from(
        card.node.querySelectorAll<HTMLButtonElement>(
          '.jp-Dictation-model button'
        )
      ).map(button => [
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
