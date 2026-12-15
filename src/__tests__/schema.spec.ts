/**
 * The settings schema JupyterLab reads the shortcut and the audio status section item from.
 */

import Ajv from 'ajv';

import schema from '../../schema/plugin.json';

import { TOGGLE_COMMAND } from '../index';

// index.ts names these packages' tokens and icons at load time; nothing here calls them.
jest.mock('@jupyterlab/application', () => ({}));
jest.mock('@jupyterlab/settingregistry', () => ({ ISettingRegistry: {} }));
jest.mock('@jupyterlab/ui-components', () => ({ LabIcon: class {} }));
jest.mock('@jupyterlab/apputils', () => ({}));
jest.mock('@jupyterlab/fileeditor', () => ({ IEditorTracker: {} }));
jest.mock('@jupyterlab/notebook', () => ({ INotebookTracker: {} }));
jest.mock('@jupyterlab/terminal', () => ({ ITerminalTracker: {} }));
jest.mock('@jupyterlab/services', () => ({}));

// The model list the server reads (models.py), each entry with its language choices, run as
// Python from the project root, where jest runs, so the schema is checked against it.
const MODELS: Array<Record<string, any>> = JSON.parse(
  jest
    .requireActual('child_process')
    .execFileSync(
      'python3',
      [
        '-c',
        'import json, runpy, sys; m = runpy.run_path(sys.argv[1]); print(json.dumps([{**e, "choices": m["choices"](e)} for e in m["MODELS"]]))',
        'jupyterlab_dictation_extension/models.py'
      ],
      { encoding: 'utf8' }
    )
);

describe('schema/plugin.json', () => {
  it('ACC-KEYS-5-DEFAULT ACC-KEYS-7-SCHEMA: jupyter.lab.shortcuts binds Ctrl Shift Space to the dictation command', () => {
    expect(schema['jupyter.lab.shortcuts']).toContainEqual({
      command: TOGGLE_COMMAND,
      keys: ['Ctrl Shift Space'],
      selector: 'body'
    });
  });

  it('ACC-TOPBAR-63-NONE: no TopBar toolbar entry, no menu item and no showControls setting', () => {
    expect(Object.keys(schema['jupyter.lab.toolbars'])).toEqual([
      'AudioStatus',
      'AudioSettings'
    ]);
    expect(Object.keys(schema)).not.toContain('jupyter.lab.menus');
    expect(Object.keys(schema.properties)).not.toContain('showControls');
  });

  it("ACC-MODEL-52-CHOICE ACC-MODEL-51-PINNED: the model setting is an enum of the extension's model list, the pinned Bark by default", () => {
    const model = schema.properties.model;
    expect(model.oneOf.map(choice => choice.const)).toEqual(
      MODELS.map(entry => entry.id)
    );
    expect(model.default).toBe('bark-3.0-clean');
    expect(MODELS.find(entry => entry.id === model.default)?.revision).toBe(
      '4be3a531cc981843978fbb4ba20bf85de60091f3'
    );
  });

  it("ACC-MODEL-56-ATTRIBUTION ACC-MODEL-52-CHOICE: the model setting's description names no model's id, name, author, licence, link or size; the initialisation dialog shows them", () => {
    for (const entry of MODELS) {
      for (const field of [
        'id',
        'name',
        'author',
        'licence',
        'licence_url',
        'source_url'
      ]) {
        expect(entry[field]).toBeTruthy();
        expect(schema.properties.model.description).not.toContain(entry[field]);
      }
      expect(schema.properties.model.description).not.toContain(
        `${(entry.size / 1e6).toFixed(1)} MB`
      );
    }
  });

  it('ACC-ENTRY-138-BRIEF: every setting description is one sentence of at most 12 words with no link', () => {
    for (const property of Object.values(schema.properties)) {
      const description: string = property.description;
      expect(description).toMatch(/^[^.]+\.$/);
      expect(description.split(/\s+/).length).toBeLessThanOrEqual(12);
      expect(description).not.toContain('http');
    }
  });

  it("ACC-MODEL-89-LANGFIT: the language setting is an enum of every model's language choices, en by default, which the default model takes", () => {
    const { model, language } = schema.properties;
    expect(language.oneOf.map(choice => choice.const)).toEqual([
      ...new Set(([] as string[]).concat(...MODELS.map(e => e.choices)))
    ]);
    expect(language.default).toBe('en');
    expect(MODELS.find(entry => entry.id === model.default)!.choices).toContain(
      language.default
    );
  });

  it('ACC-STATUS-68-CARD ACC-VOICE-103-CARD: the AudioSettings toolbar carries the Transcription and Voice cards, with no command', () => {
    expect(schema['jupyter.lab.toolbars'].AudioSettings).toEqual([
      { name: 'dictation-transcription', rank: 50 },
      { name: 'dictation-voice', rank: 60 }
    ]);
  });

  it('ACC-STATUS-33-PLACE ACC-STATUS-38-SETTING: the AudioStatus toolbar carries the dictation command with its own visibility, enabled by default', () => {
    expect(schema['jupyter.lab.toolbars'].AudioStatus).toEqual([
      {
        name: 'dictation-toggle',
        command: TOGGLE_COMMAND,
        label: '',
        rank: 50
      }
    ]);
    expect(schema.properties.statusButton).toMatchObject({
      type: 'boolean',
      default: true
    });
  });

  it('ACC-AUDIO-144-STOP-PLAYBACK: the stop playback setting is a boolean, on by default', () => {
    expect(
      (schema.properties as Record<string, any>).stopPlayback
    ).toMatchObject({
      type: 'boolean',
      default: true
    });
  });

  it('ACC-TEXT-96-PUNCTSET: the punctuation recognition setting is a boolean, on by default', () => {
    expect(
      (schema.properties as Record<string, any>).punctuation
    ).toMatchObject({
      type: 'boolean',
      default: true
    });
  });

  it('ACC-TEXT-235-FINISH-EMPTY ACC-TEXT-237-FINISH-SET ACC-TEXT-248-FINISH-MULTI: the terminal finishing phrases are a list of strings, empty by default, with a title, right before the replaced single phrase', () => {
    const properties = schema.properties as Record<string, any>;
    expect(properties.terminalFinishPhrases).toEqual({
      type: 'array',
      items: { type: 'string' },
      title: 'Send transcription for execution',
      description:
        'Phrases that send the terminal command at the end of dictation.',
      default: []
    });
    const keys = Object.keys(properties);
    expect(keys.indexOf('terminalFinishPhrases')).toBe(
      keys.indexOf('terminalFinishPhrase') - 1
    );
  });

  it('ACC-TEXT-248-FINISH-MULTI: the single terminal finishing phrase stays a string setting, empty by default, marked replaced', () => {
    const phrase = (schema.properties as Record<string, any>)
      .terminalFinishPhrase;
    expect(phrase).toEqual({
      type: 'string',
      title: 'Single finishing phrase (replaced)',
      description:
        'Replaced by Send transcription for execution; moved there when the page loads.',
      default: ''
    });
  });

  it('ACC-TEXT-239-FINISH-KEY DEF-ENTRY-56-KEY-ENUM ACC-TEXT-251-KEY-RECORD: the terminal finishing key lists Enter, Shift+Enter, Ctrl+Enter and Cmd+Enter as a oneOf with titles, enter by default, with no enum', () => {
    const key = (schema.properties as Record<string, any>).terminalFinishKey;
    expect(key).toMatchObject({ default: 'enter' });
    expect(key.anyOf[0]).toEqual({
      type: 'string',
      title: 'Listed key',
      oneOf: [
        { const: 'enter', title: 'Enter' },
        { const: 'shift+enter', title: 'Shift+Enter' },
        { const: 'ctrl+enter', title: 'Ctrl+Enter' },
        { const: 'cmd+enter', title: 'Cmd+Enter' }
      ],
      // The Settings Editor's select of this branch shows no blank first option.
      default: 'enter'
    });
    expect(JSON.stringify(key)).not.toContain('"enum"');
  });

  it('ACC-TEXT-251-KEY-RECORD: the terminal finishing key accepts the four keys and a recorded combination, and refuses a value with no key', () => {
    const key = (schema.properties as Record<string, any>).terminalFinishKey;
    // No type beside anyOf: the Settings Editor shows only the choice of a listed or a
    // recorded key, not a text field above it.
    expect(key).not.toHaveProperty('type');
    expect(key.anyOf[1]).toMatchObject({
      type: 'string',
      title: 'Recorded key combination'
    });
    const valid = new Ajv().compile(key);
    for (const value of [
      'enter',
      'shift+enter',
      'ctrl+enter',
      'cmd+enter',
      'ctrl+j',
      'alt+shift+f5',
      'tab'
    ]) {
      expect([value, valid(value)]).toEqual([value, true]);
    }
    // A capital letter is refused: the phrase key is sent only by its lowercase name.
    for (const value of ['', 'ctrl+', 'ctrl j', 7, 'Enter', 'ctrl+J']) {
      expect([value, valid(value)]).toEqual([value, false]);
    }
  });

  it('ACC-TEXT-253-CTRLC-REFUSE: the terminal finishing key refuses ctrl+c and accepts ctrl+j and the four listed keys', () => {
    const valid = new Ajv().compile(
      (schema.properties as Record<string, any>).terminalFinishKey
    );
    expect(valid('ctrl+c')).toBe(false);
    for (const value of [
      'ctrl+j',
      'enter',
      'shift+enter',
      'ctrl+enter',
      'cmd+enter'
    ]) {
      expect([value, valid(value)]).toEqual([value, true]);
    }
  });

  it('ACC-TEXT-240-FINISH-TOGGLE: the terminal finishing phrase enable setting is a boolean, on by default', () => {
    const enabled = (schema.properties as Record<string, any>)
      .terminalFinishEnabled;
    expect(enabled).toMatchObject({
      type: 'boolean',
      default: true
    });
  });

  it('ACC-TEXT-243-FINISH-CONTINUE: the continue-after-phrase setting is a boolean, on by default, with its title and description', () => {
    const cont = (schema.properties as Record<string, any>)
      .terminalFinishContinue;
    expect(cont).toMatchObject({
      type: 'boolean',
      default: true,
      title: 'Continue transcription after the finishing phrase',
      description:
        'When on, dictation continues after the finishing phrase runs the command.'
    });
  });
});
