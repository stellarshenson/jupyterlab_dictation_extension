/**
 * The Voice generation card (ACC-VOICE-103 to 132): the three model rows with their licence, size,
 * state and Download; the saved profiles as rows above one bound editor, with the default radio,
 * the status chip, the two-step Delete icon, New profile and the prompt before unsaved edits are
 * dropped; the
 * preset and reference controls; the speed, the enhancer, the normalisation and the reference
 * enhancement flags; the live editor while no profile exists; playback through the audio
 * extension; the text to speak with Play directly below it; and the licence gate of each licensor.
 * Every server call is a stub; no model is downloaded and no audio is generated.
 */

/// <reference types="node" />

import { readFileSync } from 'fs';
import { join } from 'path';

import { Notification } from '@jupyterlab/apputils';
import { ServerConnection } from '@jupyterlab/services';
import { nullTranslator } from '@jupyterlab/translation';
import { Widget } from '@lumino/widgets';

import {
  IVoiceApi,
  IVoiceConfig,
  IVoiceGroupStatus,
  IVoiceStatus,
  VoiceCard,
  VoiceGroup,
  voiceApi
} from '../voice';

jest.mock('@jupyterlab/apputils', () => ({
  ...jest.requireActual('@jupyterlab/apputils'),
  Notification: { error: jest.fn() }
}));

// The caret of the selects; the real package loads for the Dialog's body and buttons.
jest.mock('@jupyterlab/ui-components', () => ({
  ...jest.requireActual('@jupyterlab/ui-components'),
  caretDownEmptyIcon: {
    element: () => document.createElement('span')
  }
}));

const trans = nullTranslator.load(
  '@stellarshenson/jupyterlab-dictation-extension:plugin'
);

/** The text to speak field starts with this sample (ACC-VOICE-112, ACC-VOICE-193). */
const SAMPLE = 'This is a sample of the selected voice.';

/** The saved defaults: no profile selected yet in a fresh store, so the first profile is preferred. */
const DEFAULTS: IVoiceConfig = {
  source: 'predefined',
  preset: 'anna',
  speed: 1,
  enhance: true,
  normalise: true,
  default_profile: 'setrakian'
};

/** Two saved profiles: a cloned clip with the enhancer, and a preset with both flags off. */
const PROFILES: Record<string, IVoiceConfig> = {
  setrakian: {
    source: 'clone',
    clip: 'setrakian-clip',
    candidate: 1,
    speed: 1,
    enhance: true,
    normalise: true
  },
  avasarala: {
    source: 'predefined',
    preset: 'alba',
    speed: 1.2,
    enhance: false,
    normalise: false
  }
};

/** The editor's voice of each saved profile, as Play hands it to the API (ACC-VOICE-178). */
const SETRAKIAN_VOICE: IVoiceConfig = {
  source: 'clone',
  clip: 'setrakian-clip',
  candidate: 1,
  speed: 1,
  pitch: 1,
  enhance: true,
  normalise: true,
  ref_enhance: false
};

const AVASARALA_VOICE: IVoiceConfig = {
  source: 'predefined',
  preset: 'alba',
  speed: 1.2,
  pitch: 1,
  enhance: false,
  normalise: false
};

function voiceGroup(
  overrides: Partial<IVoiceGroupStatus> = {}
): IVoiceGroupStatus {
  return {
    files: 0,
    count: 1,
    bytes: 0,
    total: 297_000_000,
    state: 'absent',
    usable: false,
    done: 0,
    error: null,
    ...overrides
  };
}

/** A status with both model groups ready, unless a test reports another state. */
function voiceStatus(overrides: Partial<IVoiceStatus> = {}): IVoiceStatus {
  return {
    core: voiceGroup({
      files: 3,
      count: 3,
      bytes: 297_000_000,
      total: 297_000_000,
      state: 'ready',
      usable: true
    }),
    enhancer: voiceGroup({
      files: 1,
      count: 1,
      bytes: 3_400_000,
      total: 3_400_000,
      state: 'ready',
      usable: true
    }),
    refenhancer: voiceGroup({
      files: 3,
      count: 3,
      bytes: 415_500_000,
      total: 415_500_000,
      state: 'ready',
      usable: true
    }),
    onnxruntime: '1.20.0',
    licence_accepted: true,
    accepted_at: '2026-12-06T00:00:00Z',
    refenhancer_licence_accepted: true,
    refenhancer_accepted_at: '2026-12-07T00:00:00Z',
    enhance: true,
    usable: true,
    ...overrides
  };
}

/**
 * The server calls of the card as stubs: the status it reports, the saved defaults and profiles it
 * answers, and the saves, deletes and speaks it records. Nothing reaches the network.
 */
function server(
  status: IVoiceStatus = voiceStatus(),
  initial: IVoiceConfig = DEFAULTS,
  initialProfiles: Record<string, IVoiceConfig> = PROFILES
) {
  let saved = { ...initial };
  let profiles = { ...initialProfiles };
  const api: IVoiceApi = {
    status: jest.fn(async () => status),
    defaults: jest.fn(async () => ({ ...saved })),
    save: jest.fn(async (config: IVoiceConfig) => {
      saved = { ...config };
      return saved;
    }),
    profiles: jest.fn(async () => ({ ...profiles })),
    saveProfile: jest.fn(async (name: string, config: IVoiceConfig) => {
      const first = Object.keys(profiles).length === 0;
      profiles[name] = config;
      if (first && !('default_profile' in saved)) {
        saved.default_profile = name;
      }
      return config;
    }),
    // A deleted default passes to the next profile, or the previous one when it was last.
    deleteProfile: jest.fn(async (name: string) => {
      const names = Object.keys(profiles);
      const index = names.indexOf(name);
      delete profiles[name];
      if (saved.default_profile === name) {
        const next = names[index + 1] ?? names[index - 1];
        if (next) {
          saved.default_profile = next;
        } else {
          delete saved.default_profile;
        }
      }
    }),
    // The renamed profile keeps its place and its default status (ACC-VOICE-219).
    renameProfile: jest.fn(async (name: string, newName: string) => {
      if (!(name in profiles)) {
        throw new Error(`unknown voice profile ${name}`);
      }
      if (newName in profiles) {
        throw new Error(`voice profile ${newName} already exists`);
      }
      const renamed: Record<string, IVoiceConfig> = {};
      for (const [key, value] of Object.entries(profiles)) {
        renamed[key === name ? newName : key] = value;
      }
      profiles = renamed;
      if (saved.default_profile === name) {
        saved.default_profile = newName;
      }
      return profiles[newName];
    }),
    configure: jest.fn(async () => status),
    // The server deletes the group's files; the next status reports it absent.
    reset: jest.fn(async (group: VoiceGroup) => {
      status = {
        ...status,
        [group]: voiceGroup({ total: status[group].total })
      };
    }),
    speak: jest.fn(async () => ({ path: 'voice.wav', seconds: 1 })),
    clip: jest.fn(async () => ({
      clip_id: 'clip',
      duration: 8,
      candidates: [],
      path: '/srv/voice/clips/clip/received.wav'
    })),
    // A test that reads a stored clip's candidates answers them itself.
    storedClip: jest.fn(async () => {
      throw new Error('The voice request to clips failed: HTTP 404');
    })
  };
  return {
    api,
    saved: () => saved,
    storedProfiles: () => profiles
  };
}

const cards: VoiceCard[] = [];

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

/** The card on the page, as in the open panel, once status, defaults and profiles have arrived. */
async function open(api: IVoiceApi): Promise<VoiceCard> {
  const card = new VoiceCard(api, trans);
  cards.push(card);
  Widget.attach(card, document.body);
  await flush();
  return card;
}

/* The profile rows and their actions (ACC-VOICE-124, ACC-VOICE-125). */

const rows = (card: VoiceCard) =>
  Array.from(
    card.node.querySelectorAll<HTMLElement>('.jp-Dictation-profileRow')
  );

const row = (card: VoiceCard, name: string) =>
  card.node.querySelector<HTMLElement>(
    `.jp-Dictation-profileRow[data-profile="${name}"]`
  )!;

const choose = (card: VoiceCard, name: string) =>
  row(card, name).querySelector<HTMLButtonElement>(
    '.jp-Dictation-profileSelect'
  )!;

const remove = (card: VoiceCard, name: string) =>
  row(card, name).querySelector<HTMLButtonElement>(
    '.jp-Dictation-profileDelete'
  )!;

const defaultRadio = (card: VoiceCard, name: string) =>
  row(card, name).querySelector<HTMLInputElement>('input[type="radio"]')!;

const profileName = (card: VoiceCard, name: string) =>
  row(card, name).querySelector('.jp-Dictation-profileName')!.textContent;

const summary = (card: VoiceCard, name: string) =>
  row(card, name).querySelector('.jp-Dictation-profileSummary')!.textContent;

/** The selected row's unsaved mark (ACC-VOICE-217). */
const unsaved = (card: VoiceCard, name: string) =>
  row(card, name).querySelector<HTMLElement>('.jp-Dictation-profileUnsaved')!;

const counter = (card: VoiceCard) =>
  card.node.querySelector<HTMLElement>('.jp-Dictation-profileCount')!;

const newProfile = (card: VoiceCard) =>
  card.node.querySelector<HTMLButtonElement>('.jp-Dictation-profileNew')!;

const addRow = (card: VoiceCard) =>
  card.node.querySelector<HTMLElement>('.jp-Dictation-profileAdd')!;

const nameInput = (card: VoiceCard) =>
  card.node.querySelector<HTMLInputElement>('.jp-Dictation-profileInput')!;

const addButton = (card: VoiceCard) =>
  addRow(card).querySelector<HTMLButtonElement>(
    'button.jp-Dictation-profileAction'
  )!;

/* The one editor bound to the selected row (ACC-VOICE-126, ACC-VOICE-127). */

const editor = (card: VoiceCard) =>
  card.node.querySelector<HTMLElement>('.jp-Dictation-profileEditor')!;

const captionName = (card: VoiceCard) =>
  card.node.querySelector('.jp-Dictation-profileCaption b')!.textContent;

const dirty = (card: VoiceCard) =>
  card.node.querySelector<HTMLElement>('.jp-Dictation-profileDirty')!;

const saveButton = (card: VoiceCard) =>
  card.node.querySelector<HTMLButtonElement>('.jp-Dictation-profileSave')!;

/** The editor's Rename control and its row (ACC-VOICE-219). */
const renameButton = (card: VoiceCard) =>
  editor(card).querySelector<HTMLButtonElement>('.jp-Dictation-profileRename')!;

const renameRow = (card: VoiceCard) =>
  editor(card).querySelector<HTMLElement>('.jp-Dictation-profileRenameRow')!;

const renameInput = (card: VoiceCard) =>
  renameRow(card).querySelector<HTMLInputElement>(
    '.jp-Dictation-profileRenameInput'
  )!;

const renameConfirm = (card: VoiceCard) =>
  renameRow(card).querySelector<HTMLButtonElement>(
    '.jp-Dictation-profileRenameConfirm'
  )!;

const renameCancel = (card: VoiceCard) =>
  renameRow(card).querySelector<HTMLButtonElement>(
    '.jp-Dictation-profileRenameCancel'
  )!;

const sourceRadio = (card: VoiceCard, value: string) =>
  editor(card).querySelector<HTMLInputElement>(
    `input[name="jp-dictation-profile-source"][value="${value}"]`
  )!;

const sourceField = (card: VoiceCard, field: string) =>
  editor(card).querySelector<HTMLElement>(`[data-source-field="${field}"]`)!;

const preset = (card: VoiceCard) =>
  sourceField(card, 'predefined').querySelector<HTMLSelectElement>('select')!;

const reference = (card: VoiceCard) =>
  sourceField(card, 'clone').querySelector<HTMLSelectElement>(
    'select[aria-label="Reference"]'
  )!;

/* The clip's reference candidates as numbered squares (ACC-VOICE-137). */

const squares = (card: VoiceCard) =>
  Array.from(
    sourceField(card, 'clone').querySelectorAll<HTMLButtonElement>(
      '[role="group"][aria-label="Reference candidate"] > button'
    )
  );

const marked = (card: VoiceCard) =>
  squares(card)
    .filter(square => square.getAttribute('aria-pressed') === 'true')
    .map(square => square.textContent);

const square = (card: VoiceCard, label: string) =>
  squares(card).find(entry => entry.textContent === label)!;

/** The Candidate label that holds the squares (ACC-VOICE-165). */
const candidateLabel = (card: VoiceCard) =>
  sourceField(card, 'clone').querySelector<HTMLElement>(
    '[aria-label="Reference candidate"]'
  )!.parentElement!;

/** The Candidate line's spinner, the Prepare concern's element (ACC-VOICE-175). */
const candidateSpinner = (card: VoiceCard) =>
  sourceField(card, 'clone').querySelector<HTMLElement>(
    '.jp-Dictation-spinner'
  )!;

const candidateSpinnerText = (card: VoiceCard) =>
  candidateSpinner(card).querySelector('.jp-Dictation-spinnerText')!
    .textContent;

/** The Candidate line's statement that the clip has no part (DEF-VOICE-36). */
const candidateNote = (card: VoiceCard) =>
  sourceField(card, 'clone').querySelector<HTMLElement>(
    '.jp-Dictation-voiceProblem'
  )!;

const uploadButton = (card: VoiceCard) =>
  Array.from(
    sourceField(card, 'clone').querySelectorAll<HTMLButtonElement>('button')
  ).find(button => button.textContent === 'Upload clip')!;

/** A described profile, so a switch to Cloned clip has no clip (ACC-VOICE-164). */
const NARRATOR: IVoiceConfig = {
  source: 'describe',
  description: 'a calm narrator',
  speed: 1,
  enhance: true,
  normalise: true
};

const description = (card: VoiceCard) =>
  editor(card).querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="Description"]'
  )!;

/** The style hint of the bound profile and its live word count (ACC-VOICE-195). */
const styleInput = (card: VoiceCard) =>
  editor(card).querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="Style hint"]'
  )!;

const styleCount = (card: VoiceCard) =>
  editor(card).querySelector<HTMLElement>('.jp-Dictation-styleCount')!;

/** The caption stating the hint is guidance for the agent, not the speech (ACC-VOICE-196). */
const styleNote = (card: VoiceCard) =>
  editor(card).querySelector<HTMLElement>('.jp-Dictation-styleNote')!;

const speedInput = (card: VoiceCard) =>
  editor(card).querySelector<HTMLInputElement>(
    '.jp-Dictation-voiceSpeedInput'
  )!;

const pitchInput = (card: VoiceCard) =>
  editor(card).querySelector<HTMLInputElement>(
    '.jp-Dictation-voicePitchInput'
  )!;

const enhanceToggle = (card: VoiceCard) =>
  editor(card).querySelector<HTMLInputElement>(
    '.jp-Dictation-voiceEnhance input'
  )!;

const normaliseToggle = (card: VoiceCard) => {
  const label = Array.from(
    editor(card).querySelectorAll<HTMLLabelElement>('label')
  ).find(entry => entry.textContent?.trim() === 'Normalise')!;
  return label.querySelector<HTMLInputElement>('input')!;
};

const refEnhanceLabel = (card: VoiceCard) =>
  editor(card).querySelector<HTMLLabelElement>(
    '.jp-Dictation-voiceRefEnhance'
  )!;

const refEnhanceToggle = (card: VoiceCard) =>
  refEnhanceLabel(card).querySelector<HTMLInputElement>('input')!;

const note = (card: VoiceCard) =>
  card.node.querySelector<HTMLElement>(
    '.jp-Dictation-voiceProfiles > .jp-Dictation-voiceNote'
  )!.textContent;

/* The prompt before a row switch drops unsaved edits (ACC-VOICE-131). */

const prompt = (card: VoiceCard) =>
  card.node.querySelector<HTMLElement>('.jp-Dictation-profilePrompt')!;

const promptButton = (card: VoiceCard, label: string) =>
  Array.from(prompt(card).querySelectorAll<HTMLButtonElement>('button')).find(
    button => button.textContent === label
  )!;

const discardChanges = (card: VoiceCard) =>
  promptButton(card, 'Discard changes');

const keepEditing = (card: VoiceCard) => promptButton(card, 'Keep editing');

const clipFile = (card: VoiceCard) =>
  editor(card).querySelector<HTMLInputElement>('.jp-Dictation-voiceFile')!;

/** Chooses a clip file in the editor and waits for the upload's answer. */
async function uploadClip(card: VoiceCard, name: string): Promise<void> {
  Object.defineProperty(clipFile(card), 'files', {
    value: [new File(['audio'], name, { type: 'audio/wav' })],
    configurable: true
  });
  clipFile(card).dispatchEvent(new Event('change', { bubbles: true }));
  await flush();
  await flush();
}

/** The upload answer of a clip with three silence-bounded candidates. */
const THREE = {
  clip_id: 'clip-3',
  duration: 16,
  candidates: [
    { index: 1, start: 0.5, end: 5.5 },
    { index: 2, start: 5.8, end: 10.8 },
    { index: 3, start: 11.2, end: 15.2 }
  ],
  path: '/srv/voice/clips/clip-3/received.wav'
};

/** A second upload answer, for the overlapping-upload cases. */
const LATER = {
  clip_id: 'clip-9',
  duration: 12,
  candidates: [{ index: 1, start: 0.4, end: 4.4 }],
  path: '/srv/voice/clips/clip-9/received.wav'
};

const clipName = (card: VoiceCard) =>
  editor(card).querySelector<HTMLElement>('.jp-Dictation-voiceClipName')!
    .textContent;

const clipTitle = (card: VoiceCard) =>
  editor(card).querySelector<HTMLElement>('.jp-Dictation-voiceClipName')!.title;

const clipNote = (card: VoiceCard) =>
  sourceField(card, 'clone').querySelector<HTMLElement>(
    '.jp-Dictation-voiceNote'
  )!;

/* The model rows and the playback controls. */

const modelRow = (card: VoiceCard, group: VoiceGroup) =>
  card.node.querySelector<HTMLElement>(
    `.jp-Dictation-voiceModel[data-group="${group}"]`
  )!;

const rowState = (card: VoiceCard, group: VoiceGroup) =>
  modelRow(card, group).querySelector('.jp-Dictation-voiceModelState')!
    .textContent;

const nameOf = (card: VoiceCard, group: VoiceGroup) =>
  modelRow(card, group).querySelector('.jp-Dictation-voiceModelName')!
    .textContent;

const factsOf = (card: VoiceCard, group: VoiceGroup) =>
  modelRow(card, group).querySelector('.jp-Dictation-voiceModelFacts')!
    .textContent;

const action = (card: VoiceCard, group: VoiceGroup) =>
  modelRow(card, group).querySelector<HTMLButtonElement>(
    'button.jp-Dictation-modelAction'
  )!;

const play = (card: VoiceCard) =>
  card.node.querySelector<HTMLButtonElement>('.jp-Dictation-voicePlay')!;

/** The JupyterLab licence dialog on the page, or null while none is open. */
const dialog = () => document.querySelector<HTMLElement>('.jp-Dialog');

/** The acceptance tick of the licence dialog. */
const agree = () =>
  dialog()!.querySelector<HTMLInputElement>('.jp-Dictation-voiceAgree input')!;

/** The licence dialog's Accept licence and download button. */
const accept = () =>
  dialog()!.querySelector<HTMLButtonElement>('.jp-mod-accept')!;

/** The licence dialog's Close button, or null while no dialog is open. */
const cancel = () =>
  dialog()?.querySelector<HTMLButtonElement>('.jp-mod-reject') ?? null;

const css = () =>
  readFileSync(join(__dirname, '..', '..', 'style', 'base.css'), 'utf8');

beforeEach(() => {
  jest.clearAllMocks();
});

afterEach(() => {
  // A dialog a failed test left open must not answer the next test.
  cancel()?.click();
  for (const card of cards.splice(0)) {
    card.dispose();
  }
});

describe('Voice generation card', () => {
  it('ACC-VOICE-104-PRESETS: the picker lists the six described presets first as name - gender - description, then the other 21 by name, and anna chosen', async () => {
    const { api } = server();
    const card = await open(api);
    const picker = preset(card);

    expect(
      Array.from(picker.options).map(option => [
        option.value,
        option.textContent
      ])
    ).toEqual([
      ['anna', 'Anna - female - female'],
      ['alba', 'Alba - female - female'],
      ['bill_boerst', 'Bill Boerst - male - deep narrator'],
      ['caro_davy', 'Caro Davy - female - warm narrator'],
      ['peter_yearsley', 'Peter Yearsley - male - measured narrator'],
      ['stuart_bell', 'Stuart Bell - male - gravelly narrator'],
      ['azelma', 'Azelma'],
      ['charles', 'Charles'],
      ['cosette', 'Cosette'],
      ['daan', 'Daan'],
      ['eponine', 'Eponine'],
      ['estelle', 'Estelle'],
      ['eve', 'Eve'],
      ['fantine', 'Fantine'],
      ['george', 'George'],
      ['giovanni', 'Giovanni'],
      ['jane', 'Jane'],
      ['javert', 'Javert'],
      ['jean', 'Jean'],
      ['juergen', 'Juergen'],
      ['lola', 'Lola'],
      ['marius', 'Marius'],
      ['mary', 'Mary'],
      ['michael', 'Michael'],
      ['paul', 'Paul'],
      ['rafael', 'Rafael'],
      ['vera', 'Vera']
    ]);
    // The selected profile is a clip, so the preset falls back to the default.
    expect(picker.value).toBe('anna');
  });

  it('ACC-VOICE-161-ALL-PRESETS DEF-VOICE-32-PRESETS-LOCKED: the picker holds 27 enabled presets and no disabled entry; vera, once locked, saves', async () => {
    const { api } = server();
    const card = await open(api);
    const picker = preset(card);

    expect(picker.options).toHaveLength(27);
    expect(Array.from(picker.options).filter(o => o.disabled)).toEqual([]);

    choose(card, 'avasarala').click();
    picker.value = 'vera';
    picker.dispatchEvent(new Event('change', { bubbles: true }));
    saveButton(card).click();
    await flush();
    await flush();

    expect(api.saveProfile).toHaveBeenCalledWith('avasarala', {
      source: 'predefined',
      preset: 'vera',
      speed: 1.2,
      pitch: 1,
      enhance: false,
      normalise: false
    });
    expect(summary(card, 'avasarala')).toBe(
      'preset Vera - 1.2x - enhancer off - normalise off'
    );
  });

  it('ACC-VOICE-163-PRESET-NAMES: the picker option for caro_davy reads Caro Davy - female - warm narrator with the value caro_davy, and a predefined row summary names Caro Davy', async () => {
    const { api } = server(voiceStatus(), DEFAULTS, {
      ...PROFILES,
      dijkstra: {
        source: 'predefined',
        preset: 'caro_davy',
        speed: 1,
        enhance: true,
        normalise: true
      }
    });
    const card = await open(api);
    const option = Array.from(preset(card).options).find(
      entry => entry.value === 'caro_davy'
    )!;

    expect(option.textContent).toBe('Caro Davy - female - warm narrator');
    expect(summary(card, 'dijkstra')).toBe(
      'preset Caro Davy - 1.0x - enhancer on'
    );
    // The editor and the saved profile keep the model's id.
    choose(card, 'dijkstra').click();
    expect(preset(card).value).toBe('caro_davy');
  });

  it('ACC-VOICE-106-REFMODE: the reference select offers Part at silence and Full clip, with Part chosen', async () => {
    const { api } = server();
    const card = await open(api);
    const mode = reference(card);

    expect(
      Array.from(mode.options).map(option => [option.value, option.textContent])
    ).toEqual([
      ['part', 'Part at silence - 4-10 s'],
      ['full', 'Full clip - slower']
    ]);
    expect(mode.value).toBe('part');
  });

  it('ACC-VOICE-105-CLONE: the clip note states the 4-10 s range the server cuts candidates in', async () => {
    const { api } = server();
    const card = await open(api);

    expect(clipNote(card).textContent).toBe(
      '4-10 s parts; Full clip cut to fit the model.'
    );
  });

  it('ACC-VOICE-143-HINTS: every hint on the card is one sentence of at most 10 words, in each source mode, with and without profiles', async () => {
    const hints = new Set<string>();
    for (const saved of [PROFILES, {}]) {
      const { api } = server(voiceStatus(), DEFAULTS, saved);
      const card = await open(api);
      for (const source of ['predefined', 'clone', 'describe']) {
        sourceRadio(card, source).checked = true;
        sourceRadio(card, source).dispatchEvent(
          new Event('change', { bubbles: true })
        );
        // The style caption states its purpose and is not one of the hints
        // (ACC-VOICE-196).
        for (const hint of Array.from(
          card.node.querySelectorAll<HTMLElement>(
            '.jp-Dictation-voiceNote:not(.jp-Dictation-styleNote)'
          )
        )) {
          hints.add(hint.textContent!.trim());
        }
      }
    }

    // Profiles (both states), clip and description: four hints on the card, the licence
    // hint having moved into the licence dialog (ACC-VOICE-188).
    expect(hints.size).toBe(4);
    for (const hint of hints) {
      expect(hint).toMatch(/^[^.!?]+[.!?]$/);
      expect(hint.split(/\s+/).length).toBeLessThanOrEqual(10);
    }
  });

  it('ACC-VOICE-106-REFMODE: an upload with no silence-bounded candidate selects Full clip and saves full true', async () => {
    const { api, storedProfiles } = server();
    const card = await open(api);
    expect(clipName(card)).toBe('Saved clip');

    const chosen = new File(['audio'], 'whole.wav', { type: 'audio/wav' });
    Object.defineProperty(clipFile(card), 'files', {
      value: [chosen],
      configurable: true
    });
    clipFile(card).dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    await flush();

    // No part was found, so the whole clip is the reference that always exists.
    expect(reference(card).value).toBe('full');
    expect(clipName(card)).toBe('/srv/voice/clips/clip/received.wav');
    expect(dirty(card).hidden).toBe(false);
    expect(saveButton(card).disabled).toBe(false);

    saveButton(card).click();
    await flush();
    await flush();

    expect(api.saveProfile).toHaveBeenLastCalledWith('setrakian', {
      source: 'clone',
      clip: 'clip',
      full: true,
      speed: 1,
      pitch: 1,
      enhance: true,
      normalise: true,
      ref_enhance: false
    });
    expect(storedProfiles().setrakian.full).toBe(true);
    expect(storedProfiles().setrakian.candidate).toBeUndefined();
    expect(Notification.error).not.toHaveBeenCalled();
  });

  it('ACC-VOICE-106-REFMODE: a later upload with candidates returns to Part at silence and saves candidate 1', async () => {
    const { api, storedProfiles } = server();
    const card = await open(api);

    const whole = new File(['audio'], 'whole.wav', { type: 'audio/wav' });
    Object.defineProperty(clipFile(card), 'files', {
      value: [whole],
      configurable: true
    });
    clipFile(card).dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    await flush();
    expect(reference(card).value).toBe('full');

    (api.clip as jest.Mock).mockResolvedValueOnce({
      clip_id: 'clip-2',
      duration: 6.4,
      candidates: [{ index: 1, start: 0.25, end: 4.25 }]
    });
    const part = new File(['audio'], 'part.wav', { type: 'audio/wav' });
    Object.defineProperty(clipFile(card), 'files', {
      value: [part],
      configurable: true
    });
    clipFile(card).dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    await flush();

    expect(reference(card).value).toBe('part');
    expect(marked(card)).toEqual(['1']);
    expect(storedProfiles().setrakian.full).toBeUndefined();
    expect(storedProfiles().setrakian.candidate).toBe(1);
    expect(Notification.error).not.toHaveBeenCalled();

    saveButton(card).click();
    await flush();
    await flush();

    expect(api.saveProfile).toHaveBeenLastCalledWith('setrakian', {
      source: 'clone',
      clip: 'clip-2',
      candidate: 1,
      speed: 1,
      pitch: 1,
      enhance: true,
      normalise: true,
      ref_enhance: false
    });
  });

  it('ACC-VOICE-106-REFMODE: a failed upload restores the label to the stored clip and keeps the stored clip id', async () => {
    const { api } = server();
    const card = await open(api);
    const input = clipFile(card);

    (api.clip as jest.Mock).mockResolvedValueOnce({
      clip_id: 'clip-good',
      duration: 8,
      candidates: [{ index: 1, start: 0, end: 8 }],
      path: '/srv/voice/clips/clip-good/received.wav'
    });
    const good = new File(['audio'], 'good.wav', { type: 'audio/wav' });
    Object.defineProperty(input, 'files', {
      value: [good],
      configurable: true
    });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    await flush();
    expect(clipName(card)).toBe('/srv/voice/clips/clip-good/received.wav');

    (api.clip as jest.Mock).mockRejectedValueOnce(new Error('upload failed'));
    const broken = new File(['audio'], 'broken.wav', { type: 'audio/wav' });
    Object.defineProperty(input, 'files', {
      value: [broken],
      configurable: true
    });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    await flush();

    expect(Notification.error).toHaveBeenCalledTimes(1);
    // The label names the stored reference again, and a Save still posts that reference.
    expect(clipName(card)).toBe('/srv/voice/clips/clip-good/received.wav');
    saveButton(card).click();
    await flush();
    await flush();
    expect(api.saveProfile).toHaveBeenLastCalledWith('setrakian', {
      source: 'clone',
      clip: 'clip-good',
      candidate: 1,
      speed: 1,
      pitch: 1,
      enhance: true,
      normalise: true,
      ref_enhance: false
    });
  });

  it('ACC-VOICE-106-REFMODE: choosing the same clip file again uploads it again', async () => {
    const { api } = server();
    const card = await open(api);
    const input = clipFile(card);
    const chosen = new File(['audio'], 'same.wav', { type: 'audio/wav' });

    for (let round = 0; round < 2; round += 1) {
      Object.defineProperty(input, 'files', {
        value: [chosen],
        configurable: true
      });
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await flush();
      await flush();
    }

    expect(api.clip).toHaveBeenCalledTimes(2);
    expect(input.value).toBe('');
  });

  it('ACC-VOICE-137-CANDIDATE-SQUARES: an upload with three candidates shows squares 1 to 3 and no dropdown, square 1 marked; clicking 2 marks it and Save posts candidate 2', async () => {
    const { api } = server();
    (api.clip as jest.Mock).mockResolvedValueOnce(THREE);
    const card = await open(api);
    await uploadClip(card, 'three.wav');

    // The Reference select is the clip field's only dropdown.
    expect(
      Array.from(sourceField(card, 'clone').querySelectorAll('select')).map(
        select => select.getAttribute('aria-label')
      )
    ).toEqual(['Reference']);
    expect(squares(card).map(entry => entry.textContent)).toEqual([
      '1',
      '2',
      '3'
    ]);
    expect(
      squares(card).map(entry => entry.getAttribute('aria-label'))
    ).toEqual([
      'Candidate 1, 0.5-5.5 s',
      'Candidate 2, 5.8-10.8 s',
      'Candidate 3, 11.2-15.2 s'
    ]);
    expect(squares(card).every(entry => entry.type === 'button')).toBe(true);
    expect(squares(card).some(entry => entry.disabled)).toBe(false);
    expect(marked(card)).toEqual(['1']);

    square(card, '2').click();

    expect(marked(card)).toEqual(['2']);
    expect(dirty(card).hidden).toBe(false);
    expect(saveButton(card).disabled).toBe(false);

    saveButton(card).click();
    await flush();
    await flush();

    expect(api.saveProfile).toHaveBeenLastCalledWith('setrakian', {
      source: 'clone',
      clip: 'clip-3',
      candidate: 2,
      speed: 1,
      pitch: 1,
      enhance: true,
      normalise: true,
      ref_enhance: false
    });
    // The saved clip keeps its three squares, with the saved candidate marked.
    expect(squares(card).map(entry => entry.textContent)).toEqual([
      '1',
      '2',
      '3'
    ]);
    expect(marked(card)).toEqual(['2']);
    expect(dirty(card).hidden).toBe(true);
    expect(Notification.error).not.toHaveBeenCalled();
  });

  it('ACC-VOICE-137-CANDIDATE-SQUARES: a loaded profile marks its saved candidate, and choosing another marks the clean editor dirty', async () => {
    const { api } = server(voiceStatus(), DEFAULTS, {
      setrakian: { ...PROFILES.setrakian, candidate: 3 }
    });
    (api.storedClip as jest.Mock).mockResolvedValueOnce({
      ...THREE,
      clip_id: 'setrakian-clip'
    });
    const card = await open(api);
    await flush();

    expect(api.storedClip).toHaveBeenCalledWith('setrakian-clip');
    expect(squares(card).map(entry => entry.textContent)).toEqual([
      '1',
      '2',
      '3'
    ]);
    expect(marked(card)).toEqual(['3']);
    expect(dirty(card).hidden).toBe(true);
    expect(saveButton(card).disabled).toBe(true);

    square(card, '1').click();

    expect(marked(card)).toEqual(['1']);
    expect(dirty(card).hidden).toBe(false);
    expect(saveButton(card).disabled).toBe(false);
    expect(api.saveProfile).not.toHaveBeenCalled();
    expect(Notification.error).not.toHaveBeenCalled();
  });

  it('ACC-VOICE-137-CANDIDATE-SQUARES: a loaded profile with candidate 2 of a five-candidate clip shows five squares with their time ranges, 2 marked', async () => {
    const { api } = server(voiceStatus(), DEFAULTS, {
      setrakian: { ...PROFILES.setrakian, candidate: 2 }
    });
    (api.storedClip as jest.Mock).mockResolvedValueOnce({
      clip_id: 'setrakian-clip',
      duration: 30,
      candidates: Array.from({ length: 5 }, (_, at) => ({
        index: at + 1,
        start: at * 6 + 0.5,
        end: at * 6 + 5.5
      }))
    });
    const card = await open(api);
    await flush();

    expect(api.storedClip).toHaveBeenCalledWith('setrakian-clip');
    expect(squares(card).map(entry => entry.textContent)).toEqual([
      '1',
      '2',
      '3',
      '4',
      '5'
    ]);
    expect(
      squares(card).map(entry => entry.getAttribute('aria-label'))
    ).toEqual([
      'Candidate 1, 0.5-5.5 s',
      'Candidate 2, 6.5-11.5 s',
      'Candidate 3, 12.5-17.5 s',
      'Candidate 4, 18.5-23.5 s',
      'Candidate 5, 24.5-29.5 s'
    ]);
    expect(marked(card)).toEqual(['2']);
    expect(dirty(card).hidden).toBe(true);
  });

  it('ACC-VOICE-137-CANDIDATE-SQUARES: a clip stored before the server kept the times shows a square for each of its candidates, without time ranges', async () => {
    const { api } = server(voiceStatus(), DEFAULTS, {
      setrakian: { ...PROFILES.setrakian, candidate: 2 }
    });
    (api.storedClip as jest.Mock).mockResolvedValueOnce({
      clip_id: 'setrakian-clip',
      duration: 20,
      candidates: [{ index: 1 }, { index: 2 }, { index: 3 }, { index: 4 }]
    });
    const card = await open(api);
    await flush();

    expect(
      squares(card).map(entry => entry.getAttribute('aria-label'))
    ).toEqual(['Candidate 1', 'Candidate 2', 'Candidate 3', 'Candidate 4']);
    expect(marked(card)).toEqual(['2']);
  });

  it('ACC-VOICE-137-CANDIDATE-SQUARES: an upload with ten candidates shows ten squares', async () => {
    const { api } = server();
    (api.clip as jest.Mock).mockResolvedValueOnce({
      clip_id: 'clip-10',
      duration: 30,
      candidates: Array.from({ length: 10 }, (_, at) => ({
        index: at + 1,
        start: at * 3,
        end: at * 3 + 2.5
      }))
    });
    const card = await open(api);
    await uploadClip(card, 'long.wav');

    expect(squares(card).map(entry => entry.textContent)).toEqual([
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
      '7',
      '8',
      '9',
      '10'
    ]);
    expect(marked(card)).toEqual(['1']);
  });

  it('ACC-VOICE-137-CANDIDATE-SQUARES: Full clip disables the squares and marks none, and Part at silence restores the chosen square', async () => {
    const { api } = server();
    (api.clip as jest.Mock).mockResolvedValueOnce(THREE);
    const card = await open(api);
    await uploadClip(card, 'three.wav');
    square(card, '3').click();

    reference(card).value = 'full';
    reference(card).dispatchEvent(new Event('change', { bubbles: true }));

    expect(squares(card)).toHaveLength(3);
    expect(squares(card).every(entry => entry.disabled)).toBe(true);
    expect(marked(card)).toEqual([]);

    reference(card).value = 'part';
    reference(card).dispatchEvent(new Event('change', { bubbles: true }));

    expect(squares(card).some(entry => entry.disabled)).toBe(false);
    expect(marked(card)).toEqual(['3']);
  });

  it('ACC-VOICE-164-NO-CLIP: switching Described to Cloned with no clip shows No clip chosen and Upload clip with no candidate square, and marks only Upload clip', async () => {
    const { api } = server(
      voiceStatus(),
      { ...DEFAULTS, default_profile: 'narrator' },
      { narrator: NARRATOR }
    );
    const card = await open(api);
    expect(sourceRadio(card, 'describe').checked).toBe(true);

    sourceRadio(card, 'clone').checked = true;
    sourceRadio(card, 'clone').dispatchEvent(
      new Event('change', { bubbles: true })
    );

    const clip = sourceField(card, 'clone');
    expect(clip.hidden).toBe(false);
    expect(clipName(card)).toBe('No clip chosen');
    expect(squares(card)).toHaveLength(0);
    expect(candidateLabel(card).hidden).toBe(true);
    expect(uploadButton(card).getAttribute('aria-invalid')).toBe('true');
    // The upload button alone carries the mark; the clip block carries none.
    expect(
      Array.from(clip.querySelectorAll('[aria-invalid], [data-invalid]'))
    ).toEqual([uploadButton(card)]);
    expect(clip.hasAttribute('aria-invalid')).toBe(false);
    expect(clip.hasAttribute('data-invalid')).toBe(false);
    expect(saveButton(card).disabled).toBe(true);
  });

  it('ACC-VOICE-165-CANDIDATES-READY: no clip and a failed upload render no Candidate label or square, a pending upload renders the split spinner alone; the processed upload renders the squares', async () => {
    const { api } = server(
      voiceStatus(),
      { ...DEFAULTS, default_profile: 'narrator' },
      { narrator: NARRATOR }
    );
    const card = await open(api);
    sourceRadio(card, 'clone').checked = true;
    sourceRadio(card, 'clone').dispatchEvent(
      new Event('change', { bubbles: true })
    );
    const none = () => {
      expect(squares(card)).toHaveLength(0);
      expect(candidateLabel(card).hidden).toBe(true);
      expect(candidateSpinner(card).hidden).toBe(true);
    };
    none();

    (api.clip as jest.Mock).mockRejectedValueOnce(new Error('upload failed'));
    await uploadClip(card, 'broken.wav');
    expect(clipName(card)).toBe('No clip chosen');
    none();

    const gate: { open?: (answer: typeof THREE) => void } = {};
    (api.clip as jest.Mock).mockReturnValueOnce(
      new Promise(resolve => {
        gate.open = resolve;
      })
    );
    await uploadClip(card, 'three.wav');
    expect(clipName(card)).toBe('three.wav');
    // The Candidate line shows the spinner while the split runs; no square yet (ACC-VOICE-175).
    expect(candidateLabel(card).hidden).toBe(false);
    expect(candidateSpinner(card).hidden).toBe(false);
    expect(candidateSpinnerText(card)).toBe('Finding parts at silence');
    expect(squares(card)).toHaveLength(0);

    gate.open!(THREE);
    await flush();
    await flush();
    expect(candidateSpinner(card).hidden).toBe(true);
    expect(squares(card).map(entry => entry.textContent)).toEqual([
      '1',
      '2',
      '3'
    ]);
    expect(candidateLabel(card).hidden).toBe(false);

    (api.clip as jest.Mock).mockRejectedValueOnce(new Error('upload failed'));
    await uploadClip(card, 'broken.wav');
    none();
  });

  it('ACC-VOICE-175-UPLOAD-SPINNER DEF-VOICE-35-UPLOAD-PARTS: a pending split for Part at silence shows the spinner and its text, the answer replaces it with the squares, a rejection removes it', async () => {
    const { api } = server();
    const card = await open(api);
    const gate: { open?: (answer: typeof THREE) => void } = {};
    (api.clip as jest.Mock).mockReturnValueOnce(
      new Promise(resolve => {
        gate.open = resolve;
      })
    );
    await uploadClip(card, 'three.wav');

    expect(candidateSpinner(card).hidden).toBe(false);
    expect(candidateSpinnerText(card)).toBe('Finding parts at silence');
    expect(candidateLabel(card).hidden).toBe(false);
    expect(squares(card)).toHaveLength(0);

    gate.open!(THREE);
    await flush();
    await flush();
    expect(candidateSpinner(card).hidden).toBe(true);
    expect(squares(card).map(entry => entry.textContent)).toEqual([
      '1',
      '2',
      '3'
    ]);

    (api.clip as jest.Mock).mockRejectedValueOnce(new Error('upload failed'));
    await uploadClip(card, 'broken.wav');
    expect(candidateSpinner(card).hidden).toBe(true);
    expect(candidateLabel(card).hidden).toBe(true);
  });

  it('DEF-VOICE-36-NO-PARTS: an upload with no part says so, chooses the full clip and Save sends full true with no part number', async () => {
    const { api, storedProfiles } = server();
    const card = await open(api);
    (api.clip as jest.Mock).mockResolvedValueOnce({
      clip_id: 'whole',
      duration: 60,
      candidates: [],
      path: '/srv/voice/clips/whole/received.mp3'
    });
    await uploadClip(card, 'whole.mp3');

    expect(reference(card).value).toBe('full');
    expect(candidateLabel(card).hidden).toBe(false);
    expect(candidateNote(card).textContent).toBe(
      'No part found at silence; using the full clip.'
    );
    expect(squares(card)).toHaveLength(0);
    expect(reference(card).options[0].disabled).toBe(true);

    saveButton(card).click();
    await flush();
    await flush();
    expect(api.saveProfile).toHaveBeenLastCalledWith('setrakian', {
      source: 'clone',
      clip: 'whole',
      full: true,
      speed: 1,
      pitch: 1,
      enhance: true,
      normalise: true,
      ref_enhance: false
    });
    expect(storedProfiles().setrakian.candidate).toBeUndefined();
  });

  it('ACC-VOICE-165-CANDIDATES-READY: a saved clip whose stored read fails shows no Candidate label or square and no notification', async () => {
    const { api } = server(voiceStatus(), DEFAULTS, {
      setrakian: { ...PROFILES.setrakian, candidate: 3 }
    });
    const card = await open(api);
    await flush();

    expect(api.storedClip).toHaveBeenCalledWith('setrakian-clip');
    expect(clipName(card)).toBe('Saved clip');
    expect(squares(card)).toHaveLength(0);
    expect(candidateLabel(card).hidden).toBe(true);
    expect(Notification.error).not.toHaveBeenCalled();
  });

  it('ACC-VOICE-168-CLIP-PATH: the clip block shows the server path of a saved and of a newly uploaded clip with the whole path in its title, keeps it through a failed upload and a save, and shows none with no clip', async () => {
    const saved = '/srv/voice/clips/setrakian-clip/received.mp3';
    const { api } = server(
      voiceStatus(),
      { ...DEFAULTS },
      { setrakian: { ...PROFILES.setrakian }, narrator: NARRATOR }
    );
    (api.storedClip as jest.Mock).mockResolvedValueOnce({
      ...THREE,
      clip_id: 'setrakian-clip',
      path: saved
    });
    const card = await open(api);
    await flush();
    expect(clipName(card)).toBe(saved);
    expect(clipTitle(card)).toBe(saved);

    (api.clip as jest.Mock).mockResolvedValueOnce(THREE);
    await uploadClip(card, 'three.wav');
    expect(clipName(card)).toBe(THREE.path);
    expect(clipTitle(card)).toBe(THREE.path);

    (api.clip as jest.Mock).mockRejectedValueOnce(new Error('upload failed'));
    await uploadClip(card, 'broken.wav');
    expect(clipName(card)).toBe(THREE.path);
    expect(clipTitle(card)).toBe(THREE.path);

    saveButton(card).click();
    await flush();
    await flush();
    expect(clipName(card)).toBe(THREE.path);

    // No clip: no path and no title.
    choose(card, 'narrator').click();
    await flush();
    sourceRadio(card, 'clone').checked = true;
    sourceRadio(card, 'clone').dispatchEvent(
      new Event('change', { bubbles: true })
    );
    expect(clipName(card)).toBe('No clip chosen');
    expect(clipTitle(card)).toBe('');
  });

  it('ACC-VOICE-108-SPEED: the speed field is a number showing 1.0, and an edit marks the profile dirty until Save', async () => {
    const { api } = server();
    const card = await open(api);
    const speed = speedInput(card);

    expect(speed.type).toBe('number');
    expect(speed.value).toBe('1.0');
    expect(dirty(card).hidden).toBe(true);
    expect(saveButton(card).disabled).toBe(true);

    speed.value = '1.5';
    speed.dispatchEvent(new Event('input', { bubbles: true }));

    expect(dirty(card).hidden).toBe(false);
    expect(saveButton(card).disabled).toBe(false);
    // A change stays in the editor until Save posts it.
    expect(api.saveProfile).not.toHaveBeenCalled();
  });

  it('ACC-VOICE-170-PITCH: the pitch field reads 1.0 for a profile saved without pitch, and a pitch change marks the editor unsaved', async () => {
    const { api } = server();
    const card = await open(api);
    const pitch = editor(card).querySelector<HTMLInputElement>(
      '.jp-Dictation-voicePitchInput'
    )!;

    expect(pitch.type).toBe('number');
    expect([pitch.min, pitch.max, pitch.step]).toEqual(['0.5', '2.0', '0.01']);
    expect(pitch.value).toBe('1.0');
    expect(dirty(card).hidden).toBe(true);

    pitch.value = '0.85';
    pitch.dispatchEvent(new Event('input', { bubbles: true }));

    expect(dirty(card).hidden).toBe(false);
    expect(saveButton(card).disabled).toBe(false);

    pitch.value = '0';
    pitch.dispatchEvent(new Event('input', { bubbles: true }));
    expect(pitch.getAttribute('aria-invalid')).toBe('true');
    expect(saveButton(card).disabled).toBe(true);
  });

  it('ACC-VOICE-107-DESCRIBE: an empty description disables Save and marks the textarea, and typing clears the mark', async () => {
    const { api } = server();
    const card = await open(api);

    sourceRadio(card, 'describe').checked = true;
    sourceRadio(card, 'describe').dispatchEvent(
      new Event('change', { bubbles: true })
    );
    description(card).value = '';
    description(card).dispatchEvent(new Event('input', { bubbles: true }));

    expect(saveButton(card).disabled).toBe(true);
    expect(description(card).getAttribute('aria-invalid')).toBe('true');
    expect(Notification.error).not.toHaveBeenCalled();

    description(card).value = 'a calm narrator';
    description(card).dispatchEvent(new Event('input', { bubbles: true }));

    expect(description(card).hasAttribute('aria-invalid')).toBe(false);
    expect(saveButton(card).disabled).toBe(false);
  });

  it('ACC-VOICE-110-DOWNLOAD: the core row shows its own progress while it downloads and Play is disabled', async () => {
    const downloading = voiceStatus({
      core: voiceGroup({
        files: 1,
        count: 3,
        bytes: 148_500_000,
        total: 297_000_000,
        state: 'running',
        usable: false,
        done: 148_500_000
      }),
      enhancer: voiceGroup({ total: 3_400_000 })
    });
    const { api } = server(downloading);
    const card = await open(api);

    expect(rowState(card, 'core')).toBe('148.5 MB / 297.0 MB - 50%');
    expect(
      modelRow(card, 'core').querySelector<HTMLElement>(
        '.jp-Dictation-voiceTrack'
      )!.hidden
    ).toBe(false);
    expect(
      modelRow(card, 'core').querySelector<HTMLElement>(
        '.jp-Dictation-voiceFill'
      )!.style.width
    ).toBe('50%');

    // The other row reports its own state, not the running job's.
    expect(rowState(card, 'enhancer')).toBe('Not downloaded');
    expect(
      modelRow(card, 'enhancer').querySelector<HTMLElement>(
        '.jp-Dictation-voiceTrack'
      )!.hidden
    ).toBe(true);
    expect(
      modelRow(card, 'enhancer').querySelector<HTMLElement>(
        '.jp-Dictation-voiceFill'
      )!.style.width
    ).toBe('0px');

    expect(play(card).getAttribute('aria-disabled')).toBe('true');
    expect(action(card, 'core').disabled).toBe(true);
    // The other group's Download stays available alongside (ACC-VOICE-147).
    expect(action(card, 'enhancer').disabled).toBe(false);

    // aria-disabled lets the click through, so the click guard keeps Play from acting.
    play(card).click();
    await flush();
    await flush();
    expect(api.configure).not.toHaveBeenCalled();
    expect(api.speak).not.toHaveBeenCalled();
  });

  it('ACC-VOICE-147-PARALLEL-DOWNLOAD: a Download row stays enabled while another row downloads, and pressing it starts that download alongside', async () => {
    const coreRunning = voiceGroup({
      bytes: 148_500_000,
      state: 'running',
      done: 148_500_000
    });
    const { api } = server(
      voiceStatus({
        core: coreRunning,
        enhancer: voiceGroup({ total: 3_400_000 })
      })
    );
    (api.configure as jest.Mock).mockResolvedValueOnce(
      voiceStatus({
        core: coreRunning,
        enhancer: voiceGroup({ total: 3_400_000, state: 'running' })
      })
    );
    const card = await open(api);

    // The running group's own Download is refused; the other group's is not.
    expect(action(card, 'core').disabled).toBe(true);
    expect(action(card, 'enhancer').textContent).toBe('Download');
    expect(action(card, 'enhancer').disabled).toBe(false);

    action(card, 'enhancer').click();
    await flush();
    await flush();

    expect(api.configure).toHaveBeenCalledTimes(1);
    expect(api.configure).toHaveBeenCalledWith('enhancer', false);
    expect(rowState(card, 'core')).toBe('148.5 MB / 297.0 MB - 50%');
    expect(rowState(card, 'enhancer')).toBe('0.0 MB / 3.4 MB - 0%');
    expect(action(card, 'core').disabled).toBe(true);
    expect(action(card, 'enhancer').disabled).toBe(true);
    expect(Notification.error).not.toHaveBeenCalled();
  });

  it('ACC-VOICE-148-ROW-PROGRESS: two running rows each show their own done bytes, total bytes and percent', async () => {
    const card = await open(
      server(
        voiceStatus({
          core: voiceGroup({ state: 'running', done: 148_500_000 }),
          enhancer: voiceGroup({
            total: 3_400_000,
            state: 'running',
            done: 1_020_000
          })
        })
      ).api
    );

    expect(rowState(card, 'core')).toBe('148.5 MB / 297.0 MB - 50%');
    expect(rowState(card, 'enhancer')).toBe('1.0 MB / 3.4 MB - 30%');
    const fill = (group: VoiceGroup) =>
      modelRow(card, group).querySelector<HTMLElement>(
        '.jp-Dictation-voiceFill'
      )!.style.width;
    expect(fill('core')).toBe('50%');
    expect(fill('enhancer')).toBe('30%');
    expect(rowState(card, 'refenhancer')).toBe('Downloaded');
  });

  it('ACC-VOICE-149-FAIL-ALONE: a failed download reads Download failed on its row and names its model once, while the other row keeps its progress', async () => {
    jest.useFakeTimers({ doNotFake: ['setTimeout'] });
    try {
      const running = (done: number) => voiceGroup({ state: 'running', done });
      const enhancerRunning = voiceGroup({
        total: 3_400_000,
        state: 'running',
        done: 1_020_000
      });
      const { api } = server(
        voiceStatus({ core: running(29_700_000), enhancer: enhancerRunning })
      );
      const card = await open(api);
      expect(rowState(card, 'enhancer')).toBe('1.0 MB / 3.4 MB - 30%');

      const failed = voiceStatus({
        core: running(148_500_000),
        enhancer: voiceGroup({
          total: 3_400_000,
          state: 'failed',
          done: 1_020_000,
          error: 'HTTP Error 404: Not Found'
        })
      });
      (api.status as jest.Mock).mockResolvedValue(failed);
      jest.advanceTimersByTime(500);
      await flush();

      expect(rowState(card, 'enhancer')).toBe('Download failed');
      expect(action(card, 'enhancer').textContent).toBe('Download');
      expect(action(card, 'enhancer').disabled).toBe(false);
      expect(rowState(card, 'core')).toBe('148.5 MB / 297.0 MB - 50%');
      expect(action(card, 'core').disabled).toBe(true);
      expect(Notification.error).toHaveBeenCalledTimes(1);
      expect(Notification.error).toHaveBeenCalledWith(
        'The LavaSR enhancer download failed: HTTP Error 404: Not Found'
      );

      // The core download still runs, so the card polls on and names the failure only once.
      (api.status as jest.Mock).mockResolvedValue(
        voiceStatus({ core: running(297_000_000), enhancer: failed.enhancer })
      );
      jest.advanceTimersByTime(500);
      await flush();
      expect(rowState(card, 'core')).toBe('297.0 MB / 297.0 MB - 100%');
      expect(Notification.error).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('ACC-VOICE-110-DOWNLOAD: the enhancer row shows its own progress, and Play needs it only while the selected profile enables it', async () => {
    const downloading = voiceStatus({
      core: voiceGroup({
        files: 3,
        count: 3,
        bytes: 297_000_000,
        total: 297_000_000,
        state: 'ready',
        usable: true
      }),
      enhancer: voiceGroup({
        files: 0,
        count: 1,
        bytes: 1_700_000,
        total: 3_400_000,
        state: 'running',
        usable: false,
        done: 1_700_000
      })
    });

    const enabled = server(downloading);
    const card = await open(enabled.api);
    expect(rowState(card, 'core')).toBe('Downloaded');
    expect(rowState(card, 'enhancer')).toBe('1.7 MB / 3.4 MB - 50%');
    expect(play(card).getAttribute('aria-disabled')).toBe('true');

    // A profile with the enhancer off does not need it, so the ready core alone enables Play.
    const calm: Record<string, IVoiceConfig> = {
      calm: {
        source: 'predefined',
        preset: 'anna',
        speed: 1,
        enhance: false,
        normalise: true
      }
    };
    const unchecked = server(
      downloading,
      { ...DEFAULTS, default_profile: 'calm' },
      calm
    );
    const without = await open(unchecked.api);
    expect(play(without).getAttribute('aria-disabled')).toBe('false');
  });

  it('ACC-VOICE-110-DOWNLOAD: a ready status shows Downloaded and enables Play', async () => {
    const { api } = server();
    const card = await open(api);

    expect(rowState(card, 'core')).toBe('Downloaded');
    expect(rowState(card, 'enhancer')).toBe('Downloaded');
    expect(play(card).getAttribute('aria-disabled')).toBe('false');
    // A model whose files are all on disk has nothing to download; its row offers Reset.
    expect(action(card, 'core').textContent).toBe('Reset');
    expect(action(card, 'enhancer').textContent).toBe('Reset');
  });

  it('ACC-VOICE-140-ROW-RESET: a downloaded row reads Downloaded with Reset, and Reset turns it Not downloaded with Download', async () => {
    const { api } = server();
    const card = await open(api);
    const groups: VoiceGroup[] = ['core', 'enhancer', 'refenhancer'];
    for (const group of groups) {
      expect(rowState(card, group)).toBe('Downloaded');
      expect(action(card, group).textContent).toBe('Reset');
      expect(action(card, group).getAttribute('aria-label')).toBe(
        `Reset ${nameOf(card, group)}`
      );
      // The Transcription card's Reset style: the danger outline.
      expect(action(card, group).classList).toContain('jp-mod-danger');
      expect(action(card, group).disabled).toBe(false);
    }

    action(card, 'core').click();
    await flush();
    await flush();

    expect(api.reset).toHaveBeenCalledTimes(1);
    expect(api.reset).toHaveBeenCalledWith('core');
    expect(api.configure).not.toHaveBeenCalled();
    expect(rowState(card, 'core')).toBe('Not downloaded');
    expect(action(card, 'core').textContent).toBe('Download');
    expect(action(card, 'core').getAttribute('aria-label')).toBe(
      'Download VelvetVoice small'
    );
    expect(action(card, 'core').classList).not.toContain('jp-mod-danger');
    expect(action(card, 'core').disabled).toBe(false);
    expect(rowState(card, 'enhancer')).toBe('Downloaded');
    expect(action(card, 'enhancer').textContent).toBe('Reset');
  });

  it('ACC-VOICE-140-ROW-RESET: Reset is disabled while a download runs, and a refused Reset keeps the row Downloaded', async () => {
    const running = server(
      voiceStatus({
        enhancer: voiceGroup({ state: 'running', total: 3_400_000 })
      })
    );
    const busy = await open(running.api);
    expect(action(busy, 'core').textContent).toBe('Reset');
    expect(action(busy, 'core').disabled).toBe(true);

    const { api } = server();
    (api.reset as jest.Mock).mockRejectedValueOnce(
      new Error('The voice request to models/core failed: a speech runs')
    );
    const card = await open(api);
    action(card, 'core').click();
    await flush();
    await flush();

    expect(Notification.error).toHaveBeenCalledWith(
      'The voice request to models/core failed: a speech runs'
    );
    expect(rowState(card, 'core')).toBe('Downloaded');
    expect(action(card, 'core').textContent).toBe('Reset');
    expect(action(card, 'core').disabled).toBe(false);
  });

  it('ACC-VOICE-140-ROW-RESET: the second click of a double-click on Reset does not start a download', async () => {
    const { api } = server();
    const card = await open(api);
    action(card, 'core').click();
    await flush();
    await flush();
    // The second click of the double-click lands on the Download the Reset turned into.
    expect(action(card, 'core').textContent).toBe('Download');
    action(card, 'core').dispatchEvent(
      new MouseEvent('click', { bubbles: true, detail: 2 })
    );
    await flush();

    expect(api.reset).toHaveBeenCalledTimes(1);
    expect(api.configure).not.toHaveBeenCalled();
    expect(rowState(card, 'core')).toBe('Not downloaded');
  });

  it('DEF-VOICE-29-RESET-FOCUS: Reset keeps keyboard focus while its DELETE runs', async () => {
    const { api } = server();
    const reset = api.reset as jest.Mock;
    const deleteFiles = reset.getMockImplementation()!;
    let finish!: () => void;
    reset.mockImplementationOnce(
      (group: VoiceGroup) =>
        new Promise<void>(resolve => {
          finish = () => resolve(deleteFiles(group));
        })
    );
    const card = await open(api);
    const button = action(card, 'core');
    button.focus();
    button.click();
    await flush();

    expect(api.reset).toHaveBeenCalledWith('core');
    expect(button.disabled).toBe(false);
    expect(document.activeElement).toBe(button);

    finish();
    await flush();
    await flush();

    expect(rowState(card, 'core')).toBe('Not downloaded');
    expect(button.textContent).toBe('Download');
  });

  it('ACC-VOICE-111-PLAYBACK: the card opens no audio stream and plays through the Audio extension', async () => {
    const Context = jest.fn();
    const original = (window as any).AudioContext;
    (window as any).AudioContext = Context;
    try {
      const { api } = server();
      const card = await open(api);

      expect(card.node.querySelector('audio, video')).toBeNull();
      expect(Context).not.toHaveBeenCalled();

      const playback = Array.from(
        card.node.querySelectorAll('.jp-AudioSettings-row')
      ).find(
        entry =>
          entry.querySelector('.jp-AudioSettings-label')?.textContent ===
          'Playback'
      )!;
      expect(
        playback.querySelector('.jp-AudioSettings-value')!.textContent
      ).toBe('Audio extension player');

      play(card).click();
      await flush();
      await flush();

      // Play hands the text and the selected profile to the server; the audio extension plays
      // the WAV it answers with.
      expect(api.speak).toHaveBeenCalledWith(
        SAMPLE,
        'setrakian',
        SETRAKIAN_VOICE
      );
      expect(Context).not.toHaveBeenCalled();
    } finally {
      (window as any).AudioContext = original;
    }
  });

  it('ACC-VOICE-112-TEXT: the textarea is followed directly by the right-aligned Play row, with no help line and no footer', async () => {
    const { api } = server();
    const card = await open(api);
    const text = card.node.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Text to speak"]'
    )!;

    expect(text.value).toBe(SAMPLE);

    // The Play row is the textarea's immediate next sibling, not a help line.
    const playRow = text.nextElementSibling as HTMLElement;
    expect(playRow.classList).toContain('jp-Dictation-voicePlayRow');
    // The Selected profile line, then Play at the right end.
    expect(playRow.children).toHaveLength(2);
    expect(playRow.lastElementChild).toBe(play(card));
    expect(play(card).textContent).toBe('Play');
    expect(playRow.nextElementSibling).toBeNull();

    // Nothing follows the text to speak field: the card has no footer.
    const body = card.node.querySelector('.jp-Dictation-voiceBody')!;
    expect(body.lastElementChild).toBe(text.parentElement);
    expect(card.node.querySelector('footer')).toBeNull();

    // jsdom applies no stylesheet, so the right alignment is checked at its source.
    const rule = css().match(/\.jp-Dictation-voicePlayRow\s*\{([^}]*)\}/);
    expect(rule).not.toBeNull();
    expect(rule![1]).toMatch(/justify-content:\s*flex-end/);
  });

  it('ACC-VOICE-176-DEFAULT-TEXT: an emptied Text to speak field, or one of spaces, returns to the standard line when the focus leaves it, and Play speaks that line', async () => {
    const { api } = server();
    const card = await open(api);
    const text = card.node.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Text to speak"]'
    )!;

    text.value = '';
    text.dispatchEvent(new Event('blur'));
    expect(text.value).toBe(SAMPLE);

    text.value = '   ';
    text.dispatchEvent(new Event('blur'));
    expect(text.value).toBe(SAMPLE);

    text.value = '   ';
    text.dispatchEvent(new Event('blur'));
    play(card).click();
    await flush();
    await flush();
    expect(api.speak).toHaveBeenCalledWith(
      SAMPLE,
      'setrakian',
      SETRAKIAN_VOICE
    );

    // A typed line is left alone when the focus leaves.
    text.value = 'a line of my own';
    text.dispatchEvent(new Event('blur'));
    expect(text.value).toBe('a line of my own');
  });

  it('ACC-VOICE-145-PLAY-LABEL: Play reads Play with any row selected and with no profile, names no profile in its title, and speaks the selected profile', async () => {
    const { api } = server();
    const card = await open(api);
    expect(play(card).textContent).toBe('Play');
    expect(play(card).title).toBe('');

    choose(card, 'avasarala').click();
    expect(play(card).textContent).toBe('Play');
    expect(play(card).title).toBe('');
    play(card).click();
    await flush();
    await flush();
    expect(api.speak).toHaveBeenCalledWith(
      SAMPLE,
      'avasarala',
      AVASARALA_VOICE
    );

    const empty = await open(server(voiceStatus(), DEFAULTS, {}).api);
    expect(play(empty).textContent).toBe('Play');
  });

  it('ACC-VOICE-146-SELECTED-LINE: the muted line left of Play reads Selected profile: <name> with the full name in its title, truncates with an ellipsis, and reads Selected profile: none with no profile', async () => {
    const selectedLine = (target: VoiceCard) =>
      target.node.querySelector<HTMLElement>(
        '.jp-Dictation-voicePlayRow .jp-Dictation-voiceSelected'
      )!;
    const { api } = server();
    const card = await open(api);
    const line = selectedLine(card);
    expect(line.nextElementSibling).toBe(play(card));
    expect(line.classList).toContain('jp-Dictation-voiceMuted');
    expect(line.textContent).toBe('Selected profile: setrakian');
    expect(line.title).toBe('Selected profile: setrakian');

    choose(card, 'avasarala').click();
    expect(line.textContent).toBe('Selected profile: avasarala');
    expect(line.title).toBe('Selected profile: avasarala');
    play(card).click();
    await flush();
    await flush();
    expect(api.speak).toHaveBeenCalledWith(
      SAMPLE,
      'avasarala',
      AVASARALA_VOICE
    );

    // jsdom applies no stylesheet, so the ellipsis is checked at its source.
    const rule = css().match(/\.jp-Dictation-voiceSelected\s*\{([^}]*)\}/);
    expect(rule).not.toBeNull();
    expect(rule![1]).toMatch(/min-width:\s*0/);
    expect(rule![1]).toMatch(/overflow:\s*hidden/);
    expect(rule![1]).toMatch(/text-overflow:\s*ellipsis/);
    expect(rule![1]).toMatch(/white-space:\s*nowrap/);

    const empty = await open(server(voiceStatus(), DEFAULTS, {}).api);
    expect(selectedLine(empty).textContent).toBe('Selected profile: none');
  });

  it('ACC-VOICE-142-PLAY-FOCUS: during a pending speak Play stays the active element, has aria-disabled true and a second click sends no request', async () => {
    const { api } = server();
    let finish: () => void = () => undefined;
    (api.speak as jest.Mock).mockImplementation(
      () =>
        new Promise(resolve => {
          finish = () => resolve({ path: 'voice.wav', seconds: 1 });
        })
    );
    const card = await open(api);
    const statusCalls = (api.status as jest.Mock).mock.calls.length;

    play(card).focus();
    play(card).click();
    await flush();
    await flush();
    expect(api.speak).toHaveBeenCalledTimes(1);
    // A disabled button would drop focus to the page body; Play is never disabled.
    expect(play(card).disabled).toBe(false);
    expect(document.activeElement).toBe(play(card));
    expect(play(card).getAttribute('aria-disabled')).toBe('true');

    play(card).click();
    await flush();
    await flush();
    expect(api.speak).toHaveBeenCalledTimes(1);
    expect(api.status).toHaveBeenCalledTimes(statusCalls + 1);

    finish();
    await flush();
    expect(play(card).getAttribute('aria-disabled')).toBe('false');
    expect(document.activeElement).toBe(play(card));

    // jsdom applies no stylesheet, so the busy look is checked at its source.
    const rule = css().match(
      /\.jp-Dictation-voicePlay\[aria-disabled='true'\],[^{]*\{([^}]*)\}/
    );
    expect(rule).not.toBeNull();
    expect(rule![1]).toMatch(/opacity:\s*0\.45/);
  });

  it('DEF-VOICE-37-TOAST-HIDDEN: a failed Save and a failed Play show their message in the card, not only in the notification centre', async () => {
    const { api } = server();
    (api.saveProfile as jest.Mock).mockRejectedValueOnce(
      new Error('The voice request to profiles failed: the profile save failed')
    );
    const card = await open(api);
    const failure = card.node.querySelector<HTMLElement>(
      '.jp-Dictation-voiceFailure'
    )!;
    expect(failure.hidden).toBe(true);

    const speed = speedInput(card);
    speed.value = '1.2';
    speed.dispatchEvent(new Event('input'));
    saveButton(card).click();
    await flush();
    await flush();

    expect(failure.hidden).toBe(false);
    expect(failure.textContent).toBe(
      'The voice request to profiles failed: the profile save failed'
    );
    expect(Notification.error).toHaveBeenCalledWith(
      'The voice request to profiles failed: the profile save failed'
    );

    // A save that works clears the line.
    saveButton(card).click();
    await flush();
    await flush();
    expect(failure.hidden).toBe(true);

    (api.speak as jest.Mock).mockRejectedValueOnce(
      new Error('The voice request to speak failed: the speech failed')
    );
    play(card).click();
    await flush();
    await flush();

    expect(failure.hidden).toBe(false);
    expect(failure.textContent).toBe(
      'The voice request to speak failed: the speech failed'
    );
    expect(Notification.error).toHaveBeenCalledWith(
      'The voice request to speak failed: the speech failed'
    );

    // A speak that works clears the line.
    play(card).click();
    await flush();
    await flush();
    expect(failure.hidden).toBe(true);
  });

  it('ACC-VOICE-122-ENHANCER: three model rows with licence and size, and the selected profile carries the enhancer flag', async () => {
    const { api, storedProfiles } = server();
    const card = await open(api);

    expect(card.node.querySelectorAll('.jp-Dictation-voiceModel')).toHaveLength(
      3
    );
    const groups: VoiceGroup[] = ['core', 'enhancer', 'refenhancer'];
    expect(groups.map(group => nameOf(card, group))).toEqual([
      'VelvetVoice small',
      'LavaSR enhancer',
      'VoiceFixer reference enhancer'
    ]);
    expect(groups.map(group => factsOf(card, group))).toEqual([
      'CC BY 4.0 weights · 297.0 MB',
      'CC BY 4.0 weights · 3.4 MB · Enable enhancer',
      'CC BY 4.0 weights · 415.5 MB · Enhance reference clip'
    ]);
    for (const group of groups) {
      // Every row is downloaded here, so its action is Reset (ACC-VOICE-140).
      expect(action(card, group).textContent).toBe('Reset');
      // State and the action share one wrapper, so a wrapped row keeps them together.
      const end = action(card, group).parentElement!;
      expect(end.classList).toContain('jp-Dictation-voiceModelEnd');
      expect(end.firstElementChild!.classList).toContain(
        'jp-Dictation-voiceModelState'
      );
    }
    // jsdom applies no stylesheet, so the right alignment is checked at its source.
    const endRule = css().match(/\.jp-Dictation-voiceModelEnd\s*\{([^}]*)\}/);
    expect(endRule).not.toBeNull();
    expect(endRule![1]).toMatch(/margin-left:\s*auto/);

    // The enhancer enable control lives in the profile editor's Sound group, checked by default.
    const enable = enhanceToggle(card);
    expect(enable.type).toBe('checkbox');
    expect(enable.checked).toBe(true);

    enable.checked = false;
    enable.dispatchEvent(new Event('change', { bubbles: true }));
    expect(dirty(card).hidden).toBe(false);

    saveButton(card).click();
    await flush();
    await flush();

    expect(api.saveProfile).toHaveBeenLastCalledWith('setrakian', {
      source: 'clone',
      clip: 'setrakian-clip',
      candidate: 1,
      speed: 1,
      pitch: 1,
      enhance: false,
      normalise: true,
      ref_enhance: false
    });
    expect(storedProfiles().setrakian.enhance).toBe(false);

    // A card opened again on the saved profile shows the toggle unchecked.
    const reopened = await open(api);
    expect(enhanceToggle(reopened).checked).toBe(false);
    expect(Notification.error).not.toHaveBeenCalled();
  });

  it('ACC-VOICE-124-PROFILE-ROWS: every saved profile is a row with its name and summary, alternating a stripe and tinting the selected default row', async () => {
    const { api } = server();
    const card = await open(api);
    const list = card.node.querySelector<HTMLElement>(
      '.jp-Dictation-profileList'
    )!;

    expect(rows(card)).toHaveLength(2);
    expect(rows(card).map(entry => entry.dataset.profile)).toEqual([
      'setrakian',
      'avasarala'
    ]);
    expect(profileName(card, 'setrakian')).toBe('setrakian');
    expect(summary(card, 'setrakian')).toBe('cloned clip - 1.0x - enhancer on');
    expect(summary(card, 'avasarala')).toBe(
      'preset Alba - 1.2x - enhancer off - normalise off'
    );
    expect(counter(card).textContent).toBe('2');

    // The default profile is the selected row, and only its radio is checked.
    expect(row(card, 'setrakian').classList.contains('jp-mod-selected')).toBe(
      true
    );
    expect(choose(card, 'setrakian').getAttribute('aria-pressed')).toBe('true');
    expect(choose(card, 'avasarala').getAttribute('aria-pressed')).toBe(
      'false'
    );
    expect(defaultRadio(card, 'setrakian').checked).toBe(true);
    expect(defaultRadio(card, 'avasarala').checked).toBe(false);

    // jsdom applies no stylesheet, so the stripe and tint are checked at their source. Rows are
    // direct children, which is what nth-child addresses.
    for (const entry of rows(card)) {
      expect(entry.parentElement).toBe(list);
    }
    const stripe = css().match(
      /\.jp-Dictation-profileRow:nth-child\(odd\)\s*\{([^}]*)\}/
    );
    expect(stripe).not.toBeNull();
    expect(stripe![1]).toMatch(/--jp-profile-row-surface:\s*color-mix\(/);
    const tint = css().match(
      /\.jp-Dictation-profileRow\.jp-mod-selected\s*\{([^}]*)\}/
    );
    expect(tint).not.toBeNull();
    expect(tint![1]).toMatch(/background:\s*color-mix\(/);
    expect(tint![1]).toMatch(/var\(--jp-brand-color1\)/);
  });

  it('ACC-VOICE-182-SUMMARY-PITCH: the row summary names the pitch when it is not 1.0 and leaves it out at 1.0', async () => {
    const { api } = server(voiceStatus(), DEFAULTS, {
      setrakian: { ...PROFILES.setrakian, pitch: 0.95 },
      avasarala: { ...PROFILES.avasarala, pitch: 1 }
    });
    const card = await open(api);

    expect(summary(card, 'setrakian')).toBe(
      'cloned clip - 1.0x - pitch 0.95 - enhancer on'
    );
    expect(summary(card, 'avasarala')).toBe(
      'preset Alba - 1.2x - enhancer off - normalise off'
    );
  });

  it('ACC-VOICE-141-SUMMARY-REF: the summary of a clone saved with ref_enhance true says clip enhanced, and no other profile does', async () => {
    const { api } = server(voiceStatus(), DEFAULTS, {
      setrakian: { ...PROFILES.setrakian, ref_enhance: true },
      dijkstra: { ...PROFILES.setrakian, ref_enhance: false },
      avasarala: { ...PROFILES.avasarala, ref_enhance: true }
    });
    const card = await open(api);

    expect(summary(card, 'setrakian')).toBe(
      'cloned clip - 1.0x - enhancer on - clip enhanced'
    );
    expect(summary(card, 'dijkstra')).toBe('cloned clip - 1.0x - enhancer on');
    expect(summary(card, 'avasarala')).not.toContain('clip enhanced');
  });

  it('ACC-VOICE-124-PROFILE-ROWS: New profile saves the saved defaults under the typed name and selects its row', async () => {
    const { api, storedProfiles } = server();
    const card = await open(api);

    newProfile(card).click();
    expect(addRow(card).hidden).toBe(false);
    expect(document.activeElement).toBe(nameInput(card));

    nameInput(card).value = 'dijkstra';
    addButton(card).click();
    await flush();
    await flush();

    expect(api.saveProfile).toHaveBeenCalledTimes(1);
    expect(api.saveProfile).toHaveBeenCalledWith('dijkstra', {
      source: 'predefined',
      preset: 'anna',
      speed: 1,
      pitch: 1,
      enhance: true,
      normalise: true
    });
    expect(storedProfiles().dijkstra.speed).toBe(1);
    expect(storedProfiles().dijkstra).not.toHaveProperty('style');
    expect(storedProfiles().dijkstra).not.toHaveProperty('clip');
    expect(rows(card)).toHaveLength(3);
    expect(rows(card).map(entry => entry.dataset.profile)).toEqual([
      'setrakian',
      'avasarala',
      'dijkstra'
    ]);
    expect(row(card, 'dijkstra').classList.contains('jp-mod-selected')).toBe(
      true
    );
    expect(captionName(card)).toBe('dijkstra');
    expect(summary(card, 'dijkstra')).toBe('preset Anna - 1.0x - enhancer on');
    expect(counter(card).textContent).toBe('3');
    expect(addRow(card).hidden).toBe(true);
    expect(nameInput(card).value).toBe('');
    expect(Notification.error).not.toHaveBeenCalled();
  });

  it('ACC-VOICE-124-PROFILE-ROWS: Add puts focus on the new row choose button', async () => {
    const { api } = server();
    const card = await open(api);

    newProfile(card).click();
    nameInput(card).value = 'dijkstra';
    addButton(card).click();
    await flush();
    await flush();

    expect(rows(card)).toHaveLength(3);
    expect(document.activeElement).toBe(choose(card, 'dijkstra'));
  });

  it('ACC-VOICE-124-PROFILE-ROWS: a failed defaults refresh after a successful save still adds and selects the row', async () => {
    const { api } = server();
    const card = await open(api);

    (api.defaults as jest.Mock).mockRejectedValueOnce(
      new Error('refresh failed')
    );
    newProfile(card).click();
    nameInput(card).value = 'dijkstra';
    addButton(card).click();
    await flush();
    await flush();

    expect(rows(card)).toHaveLength(3);
    expect(row(card, 'dijkstra').classList.contains('jp-mod-selected')).toBe(
      true
    );
    expect(captionName(card)).toBe('dijkstra');
    expect(Notification.error).not.toHaveBeenCalled();
  });

  it('ACC-VOICE-255-NEW-FRESH: with a styled profile selected, New profile clears the editor and style hint to the saved defaults, and Add saves the fresh config', async () => {
    const styled = {
      ...PROFILES.avasarala,
      pitch: 0.85,
      style: 'dry and precise'
    };
    const { api, storedProfiles } = server(voiceStatus(), DEFAULTS, {
      ...PROFILES,
      avasarala: styled
    });
    const card = await open(api);

    choose(card, 'avasarala').click();
    expect(captionName(card)).toBe('avasarala');
    expect(styleInput(card).value).toBe('dry and precise');
    expect(preset(card).value).toBe('alba');
    expect(speedInput(card).value).toBe('1.2');
    expect(pitchInput(card).value).toBe('0.85');
    expect(enhanceToggle(card).checked).toBe(false);
    expect(normaliseToggle(card).checked).toBe(false);

    newProfile(card).click();
    expect(prompt(card).hidden).toBe(true);
    expect(addRow(card).hidden).toBe(false);
    expect(document.activeElement).toBe(nameInput(card));
    expect(nameInput(card).value).toBe('');
    expect(captionName(card)).toBe('new voice');
    expect(
      editor(card).querySelector('.jp-Dictation-profileCaption')!.textContent
    ).toBe('Editing new voice');
    expect(styleInput(card).value).toBe('');
    expect(sourceRadio(card, 'predefined').checked).toBe(true);
    expect(preset(card).value).toBe('anna');
    expect(speedInput(card).value).toBe('1.0');
    expect(pitchInput(card).value).toBe('1.0');
    expect(enhanceToggle(card).checked).toBe(true);
    expect(normaliseToggle(card).checked).toBe(true);
    expect(row(card, 'avasarala').classList.contains('jp-mod-selected')).toBe(
      false
    );
    expect(storedProfiles().avasarala.style).toBe('dry and precise');

    nameInput(card).value = 'fresh';
    addButton(card).click();
    await flush();
    await flush();

    expect(api.saveProfile).toHaveBeenCalledTimes(1);
    expect(api.saveProfile).toHaveBeenCalledWith('fresh', {
      source: 'predefined',
      preset: 'anna',
      speed: 1,
      pitch: 1,
      enhance: true,
      normalise: true
    });
    expect(storedProfiles().fresh).not.toHaveProperty('style');
    expect(storedProfiles().fresh).not.toHaveProperty('clip');
    expect(storedProfiles().avasarala.style).toBe('dry and precise');
    expect(rows(card).map(entry => entry.dataset.profile)).toEqual([
      'setrakian',
      'avasarala',
      'fresh'
    ]);
    expect(row(card, 'fresh').classList.contains('jp-mod-selected')).toBe(true);
    expect(captionName(card)).toBe('fresh');
    expect(styleInput(card).value).toBe('');
    expect(Notification.error).not.toHaveBeenCalled();
  });

  it('ACC-VOICE-255-NEW-FRESH: New profile with unsaved edits asks first, and Discard changes opens the fresh editor with the style hint cleared', async () => {
    const { api, storedProfiles } = server(voiceStatus(), DEFAULTS, {
      ...PROFILES,
      avasarala: { ...PROFILES.avasarala, style: 'dry and precise' }
    });
    const card = await open(api);

    choose(card, 'avasarala').click();
    speedInput(card).value = '1.5';
    speedInput(card).dispatchEvent(new Event('input', { bubbles: true }));
    expect(dirty(card).hidden).toBe(false);

    newProfile(card).click();
    expect(prompt(card).hidden).toBe(false);
    expect(prompt(card).textContent).toContain('Unsaved changes to avasarala.');
    expect(addRow(card).hidden).toBe(true);
    expect(captionName(card)).toBe('avasarala');
    expect(row(card, 'avasarala').classList.contains('jp-mod-selected')).toBe(
      true
    );
    expect(speedInput(card).value).toBe('1.5');
    expect(styleInput(card).value).toBe('dry and precise');
    expect(document.activeElement).toBe(keepEditing(card));

    keepEditing(card).click();
    expect(prompt(card).hidden).toBe(true);
    expect(addRow(card).hidden).toBe(true);
    expect(captionName(card)).toBe('avasarala');
    expect(row(card, 'avasarala').classList.contains('jp-mod-selected')).toBe(
      true
    );
    expect(speedInput(card).value).toBe('1.5');
    expect(dirty(card).hidden).toBe(false);
    expect(document.activeElement).toBe(newProfile(card));

    newProfile(card).click();
    expect(prompt(card).hidden).toBe(false);
    discardChanges(card).click();
    expect(prompt(card).hidden).toBe(true);
    expect(addRow(card).hidden).toBe(false);
    expect(nameInput(card).value).toBe('');
    expect(document.activeElement).toBe(nameInput(card));
    expect(captionName(card)).toBe('new voice');
    expect(
      editor(card).querySelector('.jp-Dictation-profileCaption')!.textContent
    ).toBe('Editing new voice');
    expect(styleInput(card).value).toBe('');
    expect(sourceRadio(card, 'predefined').checked).toBe(true);
    expect(preset(card).value).toBe('anna');
    expect(speedInput(card).value).toBe('1.0');
    expect(pitchInput(card).value).toBe('1.0');
    expect(enhanceToggle(card).checked).toBe(true);
    expect(normaliseToggle(card).checked).toBe(true);
    expect(row(card, 'avasarala').classList.contains('jp-mod-selected')).toBe(
      false
    );
    expect(dirty(card).hidden).toBe(true);
    expect(storedProfiles().avasarala.style).toBe('dry and precise');
    expect(api.saveProfile).not.toHaveBeenCalled();
  });

  it('ACC-VOICE-125-DEFAULT-PROFILE: the first profile saved from the card becomes the default and its radio is marked', async () => {
    const { api } = server(
      voiceStatus(),
      {
        source: 'predefined',
        preset: 'anna',
        speed: 1,
        enhance: true,
        normalise: true
      },
      {}
    );
    const card = await open(api);
    expect(rows(card)).toHaveLength(0);

    newProfile(card).click();
    nameInput(card).value = 'luke';
    addButton(card).click();
    await flush();
    await flush();

    expect(rows(card)).toHaveLength(1);
    expect(counter(card).textContent).toBe('1');
    expect(defaultRadio(card, 'luke').checked).toBe(true);
    expect(Notification.error).not.toHaveBeenCalled();
  });

  it('ACC-VOICE-124-PROFILE-ROWS: Delete arms on the first click and removes the profile on the second', async () => {
    const { api } = server();
    const card = await open(api);
    const removeSetrakian = remove(card, 'setrakian');

    removeSetrakian.click();
    expect(removeSetrakian.textContent).toBe('Confirm');
    expect(removeSetrakian.classList.contains('jp-mod-confirm')).toBe(true);
    expect(removeSetrakian.getAttribute('aria-label')).toBe(
      'Confirm deleting profile setrakian'
    );
    expect(api.deleteProfile).not.toHaveBeenCalled();
    expect(card.node.querySelector('.jp-Dictation-profileRow')).not.toBeNull();

    removeSetrakian.click();
    await flush();
    await flush();

    expect(api.deleteProfile).toHaveBeenCalledWith('setrakian');
    expect(
      card.node.querySelector('.jp-Dictation-profileRow[data-profile]')
    ).not.toBeNull();
    expect(rows(card)).toHaveLength(1);
    expect(rows(card)[0].dataset.profile).toBe('avasarala');
    expect(captionName(card)).toBe('avasarala');
    expect(counter(card).textContent).toBe('1');
    expect(Notification.error).not.toHaveBeenCalled();
  });

  it('ACC-VOICE-124-PROFILE-ROWS: Delete puts focus on the next selected row choose button, or New profile when no row remains', async () => {
    const { api } = server();
    const card = await open(api);

    // Deleting the selected default picks the first remaining profile and focuses its row.
    remove(card, 'setrakian').click();
    remove(card, 'setrakian').click();
    await flush();
    await flush();
    expect(rows(card)).toHaveLength(1);
    expect(captionName(card)).toBe('avasarala');
    expect(document.activeElement).toBe(choose(card, 'avasarala'));

    // Deleting the last row leaves nothing to select, so focus goes to New profile.
    remove(card, 'avasarala').click();
    remove(card, 'avasarala').click();
    await flush();
    await flush();
    expect(rows(card)).toHaveLength(0);
    expect(document.activeElement).toBe(newProfile(card));
  });

  it('ACC-VOICE-213-DELETE-ICON: Delete is a ghost icon button whose first press arms Confirm and whose disarm restores the icon', async () => {
    const { api } = server();
    const card = await open(api);
    const target = remove(card, 'setrakian');

    expect(target.querySelector('svg')).not.toBeNull();
    expect(target.getAttribute('aria-label')).toBe('Delete profile setrakian');

    target.click();
    expect(target.textContent).toBe('Confirm');
    expect(target.classList.contains('jp-mod-confirm')).toBe(true);
    expect(target.querySelector('svg')).toBeNull();
    expect(target.getAttribute('aria-label')).toBe(
      'Confirm deleting profile setrakian'
    );

    // A change of selection disarms it, and the icon comes back.
    choose(card, 'avasarala').click();
    expect(target.textContent).toBe('');
    expect(target.querySelector('svg')).not.toBeNull();
    expect(target.classList.contains('jp-mod-confirm')).toBe(false);
    expect(target.getAttribute('aria-label')).toBe('Delete profile setrakian');
    expect(api.deleteProfile).not.toHaveBeenCalled();
  });

  /* The ready or unconfigured status of a profile (ACC-VOICE-150 to ACC-VOICE-152, ACC-VOICE-166). */

  const chip = (card: VoiceCard, name: string) =>
    row(card, name).querySelector<HTMLElement>('.jp-Dictation-profileStatus')!;

  /** A ready preset profile, the default, and a clip saved with no part, as GET voice/profiles lists them. */
  const LISTED: Record<string, IVoiceConfig> = {
    narrator: {
      source: 'predefined',
      preset: 'anna',
      speed: 1,
      enhance: true,
      normalise: true,
      status: 'ready'
    },
    partless: {
      source: 'clone',
      clip: 'partless-clip',
      speed: 1,
      enhance: true,
      normalise: true,
      ref_enhance: false,
      status: 'unconfigured'
    }
  };

  it('ACC-VOICE-152-UNCONFIGURED-ROW: a complete profile row chip reads ready, a profile with a clip and no part reads unconfigured', async () => {
    const { api } = server(
      voiceStatus(),
      { ...DEFAULTS, default_profile: 'narrator' },
      LISTED
    );
    const card = await open(api);

    expect(chip(card, 'narrator').textContent).toBe('ready');
    expect(chip(card, 'narrator').dataset.status).toBe('ready');
    expect(chip(card, 'partless').textContent).toBe('unconfigured');
    expect(chip(card, 'partless').dataset.status).toBe('unconfigured');
  });

  it('ACC-VOICE-254-STATUS-FIRST: the status chip is the first element of the row tail, before its actions', async () => {
    const { api } = server();
    const card = await open(api);
    const status = chip(card, 'setrakian');
    const head = row(card, 'setrakian').querySelector(
      '.jp-Dictation-profileHead'
    )!;
    const tail = row(card, 'setrakian').querySelector(
      '.jp-Dictation-profileTail'
    )!;
    const actions = row(card, 'setrakian').querySelector(
      '.jp-Dictation-profileActions'
    )!;

    expect(head.children).toHaveLength(3);
    expect(head.firstElementChild).toBe(choose(card, 'setrakian'));
    expect(head.lastElementChild).toBe(tail);
    expect(tail.children).toHaveLength(2);
    expect(tail.firstElementChild).toBe(status);
    expect(tail.lastElementChild).toBe(actions);
    expect(actions.parentElement).toBe(tail);
    expect(choose(card, 'setrakian').contains(status)).toBe(false);
    expect(
      status.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('ACC-VOICE-183-DEFAULT-READY: the Default radio of an unconfigured profile is disabled and a ready row keeps it', async () => {
    const { api } = server(
      voiceStatus(),
      { ...DEFAULTS, default_profile: 'narrator' },
      LISTED
    );
    const card = await open(api);

    expect(defaultRadio(card, 'partless').disabled).toBe(true);
    expect(defaultRadio(card, 'narrator').disabled).toBe(false);
  });

  it('ACC-VOICE-151-UNCONFIGURED-REFUSED: Play is disabled while an unconfigured row is selected and speaks nothing on a click', async () => {
    const { api } = server(
      voiceStatus(),
      { ...DEFAULTS, default_profile: 'narrator' },
      LISTED
    );
    const card = await open(api);
    expect(play(card).getAttribute('aria-disabled')).toBe('false');

    choose(card, 'partless').click();
    expect(play(card).getAttribute('aria-disabled')).toBe('true');
    play(card).click();
    await flush();
    expect(api.speak).not.toHaveBeenCalled();

    // Save with candidate 1 completes the profile, and Play is enabled again.
    expect(saveButton(card).disabled).toBe(false);
    saveButton(card).click();
    await flush();
    expect(api.saveProfile).toHaveBeenCalledWith(
      'partless',
      expect.objectContaining({ clip: 'partless-clip', candidate: 1 })
    );
    expect(chip(card, 'partless').textContent).toBe('ready');
    expect(play(card).getAttribute('aria-disabled')).toBe('false');
  });

  /** The voice preparation spinner of a profile row (ACC-VOICE-174). */
  const rowSpinner = (card: VoiceCard, name: string) =>
    row(card, name).querySelector<HTMLElement>('.jp-Dictation-spinner')!;

  const ring = (card: VoiceCard, name: string) =>
    rowSpinner(card, name).querySelector<HTMLElement>(
      '.jp-Dictation-spinnerRing'
    )!;

  it('ACC-VOICE-174-SAVE-SPINNER: a status reporting preparing shows the spinner and its step on that row and disables Play; ready removes both and ends the polls', async () => {
    jest.useFakeTimers({ doNotFake: ['setTimeout'] });
    try {
      const { api } = server(
        voiceStatus({
          preparation: {
            narrator: {
              state: 'preparing',
              step: 'Cleaning the reference clip',
              error: null
            }
          }
        }),
        { ...DEFAULTS, default_profile: 'narrator' },
        LISTED
      );
      const card = await open(api);

      expect(rowSpinner(card, 'narrator').hidden).toBe(false);
      expect(rowSpinner(card, 'narrator').getAttribute('role')).toBe('status');
      expect(ring(card, 'narrator').hidden).toBe(false);
      expect(rowSpinner(card, 'narrator').textContent).toBe(
        'Cleaning the reference clip'
      );
      expect(rowSpinner(card, 'partless').hidden).toBe(true);
      expect(play(card).getAttribute('aria-disabled')).toBe('true');
      // The Selected profile line names the preparation as the reason (ACC-VOICE-181).
      expect(
        card.node.querySelector('.jp-Dictation-voiceSelected')!.textContent
      ).toBe('Selected profile: narrator - preparing');
      play(card).click();
      await flush();
      expect(api.speak).not.toHaveBeenCalled();

      (api.status as jest.Mock).mockResolvedValue(
        voiceStatus({
          preparation: { narrator: { state: 'ready', step: null, error: null } }
        })
      );
      jest.advanceTimersByTime(500);
      await flush();

      expect(
        card.node.querySelector('.jp-Dictation-voiceSelected')!.textContent
      ).toBe('Selected profile: narrator');

      expect(rowSpinner(card, 'narrator').hidden).toBe(true);
      expect(play(card).getAttribute('aria-disabled')).toBe('false');
      const polls = (api.status as jest.Mock).mock.calls.length;
      jest.advanceTimersByTime(1500);
      await flush();
      expect(api.status).toHaveBeenCalledTimes(polls);
    } finally {
      jest.useRealTimers();
    }
  });

  it('ACC-VOICE-174-SAVE-SPINNER: Save shows the spinner with the step the server reports, and a failed preparation replaces it with the error', async () => {
    jest.useFakeTimers({ doNotFake: ['setTimeout'] });
    try {
      const { api } = server(
        voiceStatus(),
        { ...DEFAULTS, default_profile: 'narrator' },
        LISTED
      );
      const card = await open(api);
      expect(rowSpinner(card, 'narrator').hidden).toBe(true);

      // The server starts the preparation as it saves.
      (api.status as jest.Mock).mockResolvedValue(
        voiceStatus({
          preparation: {
            narrator: {
              state: 'preparing',
              step: 'Loading the voice models',
              error: null
            }
          }
        })
      );
      speedInput(card).value = '1.5';
      speedInput(card).dispatchEvent(new Event('input', { bubbles: true }));
      saveButton(card).click();
      await flush();
      await flush();

      expect(api.saveProfile).toHaveBeenCalledTimes(1);
      expect(rowSpinner(card, 'narrator').hidden).toBe(false);
      expect(rowSpinner(card, 'narrator').textContent).toBe(
        'Loading the voice models'
      );
      expect(play(card).getAttribute('aria-disabled')).toBe('true');

      (api.status as jest.Mock).mockResolvedValue(
        voiceStatus({
          preparation: {
            narrator: {
              state: 'failed',
              step: null,
              error: 'the clip cannot be cleaned'
            }
          }
        })
      );
      jest.advanceTimersByTime(500);
      await flush();

      expect(rowSpinner(card, 'narrator').hidden).toBe(false);
      expect(ring(card, 'narrator').hidden).toBe(true);
      expect(
        rowSpinner(card, 'narrator').classList.contains('jp-mod-error')
      ).toBe(true);
      expect(rowSpinner(card, 'narrator').textContent).toBe(
        'Voice preparation failed: the clip cannot be cleaned'
      );
      expect(play(card).getAttribute('aria-disabled')).toBe('false');
    } finally {
      jest.useRealTimers();
    }
  });

  it('ACC-VOICE-217-UNSAVED-MARK: an edit shows the mark in the row and it clears on save', async () => {
    const { api } = server();
    const card = await open(api);
    expect(unsaved(card, 'setrakian').hidden).toBe(true);
    expect(unsaved(card, 'avasarala').hidden).toBe(true);

    speedInput(card).value = '1.5';
    speedInput(card).dispatchEvent(new Event('input', { bubbles: true }));
    expect(unsaved(card, 'setrakian').hidden).toBe(false);
    expect(unsaved(card, 'setrakian').textContent).toBe('Unsaved changes');
    // The mark belongs to the selected row alone.
    expect(unsaved(card, 'avasarala').hidden).toBe(true);

    saveButton(card).click();
    await flush();
    await flush();
    expect(unsaved(card, 'setrakian').hidden).toBe(true);

    // A new edit marks the row again; Discard changes on a row switch clears both marks.
    speedInput(card).value = '1.7';
    speedInput(card).dispatchEvent(new Event('input', { bubbles: true }));
    expect(unsaved(card, 'setrakian').hidden).toBe(false);
    choose(card, 'avasarala').click();
    expect(prompt(card).hidden).toBe(false);
    discardChanges(card).click();
    expect(unsaved(card, 'setrakian').hidden).toBe(true);
    expect(unsaved(card, 'avasarala').hidden).toBe(true);

    // Deleting another profile rebuilds the rows; the selected row keeps its mark.
    choose(card, 'setrakian').click();
    speedInput(card).value = '1.6';
    speedInput(card).dispatchEvent(new Event('input', { bubbles: true }));
    remove(card, 'avasarala').click();
    remove(card, 'avasarala').click();
    await flush();
    await flush();
    expect(unsaved(card, 'setrakian').hidden).toBe(false);

    saveButton(card).click();
    await flush();
    await flush();
    expect(unsaved(card, 'setrakian').hidden).toBe(true);
  });

  it('ACC-VOICE-218-PROCESS-SPINNER: a pending save shows the row spinner with its words and the spinner clears when it resolves', async () => {
    jest.useFakeTimers({ doNotFake: ['setTimeout'] });
    try {
      const { api } = server(
        voiceStatus({
          preparation: {
            avasarala: {
              state: 'preparing',
              step: 'Loading the voice models',
              error: null
            }
          }
        }),
        { ...DEFAULTS, default_profile: 'avasarala' },
        PROFILES
      );
      let release: (config: IVoiceConfig) => void = () => undefined;
      (api.saveProfile as jest.Mock).mockImplementationOnce(
        () =>
          new Promise<IVoiceConfig>(resolve => {
            release = resolve;
          })
      );
      const card = await open(api);
      // The card polls while avasarala prepares.
      expect(rowSpinner(card, 'avasarala').textContent).toBe(
        'Loading the voice models'
      );

      speedInput(card).value = '1.5';
      speedInput(card).dispatchEvent(new Event('input', { bubbles: true }));
      saveButton(card).click();

      expect(rowSpinner(card, 'avasarala').hidden).toBe(false);
      expect(rowSpinner(card, 'avasarala').textContent).toBe(
        'Saving the profile'
      );

      // A poll reporting the preparation ready cannot hide the pending save's words.
      (api.status as jest.Mock).mockResolvedValue(
        voiceStatus({ preparation: {} })
      );
      jest.advanceTimersByTime(500);
      await flush();
      expect(rowSpinner(card, 'avasarala').textContent).toBe(
        'Saving the profile'
      );

      // The save resolves into a status that reports the server's preparation step.
      (api.status as jest.Mock).mockResolvedValue(
        voiceStatus({
          preparation: {
            avasarala: {
              state: 'preparing',
              step: 'Cleaning the reference clip',
              error: null
            }
          }
        })
      );
      release({
        source: 'predefined',
        preset: 'alba',
        speed: 1.5,
        pitch: 1,
        enhance: false,
        normalise: false
      });
      await flush();
      await flush();
      expect(rowSpinner(card, 'avasarala').hidden).toBe(false);
      expect(rowSpinner(card, 'avasarala').textContent).toBe(
        'Cleaning the reference clip'
      );

      (api.status as jest.Mock).mockResolvedValue(
        voiceStatus({ preparation: {} })
      );
      jest.advanceTimersByTime(500);
      await flush();
      expect(rowSpinner(card, 'avasarala').hidden).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('ACC-VOICE-219-RENAME: the editor renames and the list shows the new name', async () => {
    const { api } = server();
    const card = await open(api);

    choose(card, 'avasarala').click();
    renameButton(card).click();
    expect(renameRow(card).hidden).toBe(false);
    // The row's confirm carries the only visible Rename while the row is open.
    expect(renameButton(card).hidden).toBe(true);
    expect(renameInput(card).value).toBe('avasarala');
    expect(document.activeElement).toBe(renameInput(card));

    // Escape closes the row, keeps the name and returns focus to Rename.
    renameInput(card).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    );
    expect(renameRow(card).hidden).toBe(true);
    expect(renameButton(card).hidden).toBe(false);
    expect(captionName(card)).toBe('avasarala');
    expect(document.activeElement).toBe(renameButton(card));
    expect(api.renameProfile).not.toHaveBeenCalled();

    renameButton(card).click();
    renameInput(card).value = 'asa';
    renameInput(card).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
    );
    await flush();
    await flush();

    expect(api.renameProfile).toHaveBeenCalledWith('avasarala', 'asa');
    expect(rows(card).map(entry => entry.dataset.profile)).toEqual([
      'setrakian',
      'asa'
    ]);
    expect(summary(card, 'asa')).toBe(
      'preset Alba - 1.2x - enhancer off - normalise off'
    );
    expect(renameRow(card).hidden).toBe(true);
    expect(captionName(card)).toBe('asa');
    expect(document.activeElement).toBe(choose(card, 'asa'));
  });

  it('ACC-VOICE-219-RENAME: a row switch during the rename request keeps the new selection and its editor', async () => {
    const { api } = server();
    let release: (config: IVoiceConfig) => void = () => undefined;
    (api.renameProfile as jest.Mock).mockImplementationOnce(
      () =>
        new Promise<IVoiceConfig>(resolve => {
          release = resolve;
        })
    );
    const card = await open(api);

    choose(card, 'avasarala').click();
    renameButton(card).click();
    renameInput(card).value = 'asa';
    renameInput(card).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
    );
    await flush();

    // The rename is in flight; the user switches to the other profile.
    choose(card, 'setrakian').click();
    expect(captionName(card)).toBe('setrakian');
    release(PROFILES.avasarala);
    await flush();
    await flush();

    // The list carries the new name, and the editor stays on the profile the user chose.
    expect(rows(card).map(entry => entry.dataset.profile)).toEqual([
      'setrakian',
      'asa'
    ]);
    expect(captionName(card)).toBe('setrakian');
    expect(sourceRadio(card, 'clone').checked).toBe(true);
    expect(speedInput(card).value).toBe('1.0');
  });

  it('ACC-VOICE-219-RENAME: a rename with the row-switch prompt open clears the prompt and keeps the edits', async () => {
    const { api } = server();
    const card = await open(api);

    speedInput(card).value = '1.5';
    speedInput(card).dispatchEvent(new Event('input', { bubbles: true }));
    choose(card, 'avasarala').click();
    expect(prompt(card).hidden).toBe(false);
    expect(prompt(card).textContent).toContain('Unsaved changes to setrakian.');

    renameButton(card).click();
    renameInput(card).value = 'asa';
    renameInput(card).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
    );
    await flush();
    await flush();

    expect(prompt(card).hidden).toBe(true);
    expect(captionName(card)).toBe('asa');
    expect(speedInput(card).value).toBe('1.5');
    expect(dirty(card).hidden).toBe(false);
    expect(unsaved(card, 'asa').hidden).toBe(false);
  });

  it('ACC-VOICE-219-RENAME: a Play waiting for its downloads speaks the profile under its new name', async () => {
    jest.useFakeTimers({ doNotFake: ['setTimeout'] });
    try {
      let current = voiceStatus({
        core: voiceGroup(),
        enhancer: voiceGroup(),
        usable: false,
        licence_accepted: false
      });
      const { api } = server(current);
      (api.status as jest.Mock).mockImplementation(async () => current);
      (api.configure as jest.Mock).mockImplementation(
        async (group: VoiceGroup) => {
          current = {
            ...current,
            [group]: voiceGroup({ state: 'running' }),
            licence_accepted: true
          };
          return current;
        }
      );
      const card = await open(api);

      // Play waits behind the two missing groups and their licence dialog.
      play(card).click();
      await flush();
      agree().checked = true;
      agree().dispatchEvent(new Event('input', { bubbles: true }));
      accept().click();
      await flush();
      await flush();
      await flush();
      expect(api.speak).not.toHaveBeenCalled();

      // The user renames the waiting profile while the downloads run.
      renameButton(card).click();
      renameInput(card).value = 'asa';
      renameInput(card).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
      );
      await flush();
      await flush();

      // The downloads finish, and the waiting Play speaks the new name.
      current = voiceStatus();
      jest.advanceTimersByTime(500);
      await flush();
      await flush();
      expect(api.speak).toHaveBeenCalledWith(SAMPLE, 'asa', SETRAKIAN_VOICE);
    } finally {
      jest.useRealTimers();
    }
  });

  it('ACC-VOICE-219-RENAME: a clip upload still splitting when the profile is renamed answers under the new name', async () => {
    const { api } = server();
    const gate: { open?: (answer: typeof THREE) => void } = {};
    (api.clip as jest.Mock).mockReturnValueOnce(
      new Promise(resolve => {
        gate.open = resolve;
      })
    );
    const card = await open(api);
    await uploadClip(card, 'three.wav');
    // The split is still running when the user renames its profile.
    expect(candidateSpinner(card).hidden).toBe(false);
    expect(candidateSpinnerText(card)).toBe('Finding parts at silence');

    renameButton(card).click();
    renameInput(card).value = 'asa';
    renameInput(card).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
    );
    await flush();
    await flush();
    expect(rows(card).map(entry => entry.dataset.profile)).toEqual([
      'asa',
      'avasarala'
    ]);
    expect(captionName(card)).toBe('asa');

    // The answer follows the rename: the candidates show in the renamed profile's editor and
    // the split cue clears.
    gate.open!(THREE);
    await flush();
    await flush();
    expect(candidateSpinner(card).hidden).toBe(true);
    expect(squares(card).map(entry => entry.textContent)).toEqual([
      '1',
      '2',
      '3'
    ]);
    expect(marked(card)).toEqual(['1']);
    expect(clipName(card)).toBe('/srv/voice/clips/clip-3/received.wav');

    // The candidates belong to the renamed profile, so its Save sends them.
    saveButton(card).click();
    await flush();
    await flush();
    expect(api.saveProfile).toHaveBeenLastCalledWith(
      'asa',
      expect.objectContaining({ clip: 'clip-3', candidate: 1 })
    );
  });

  it("ACC-VOICE-219-RENAME: a Save during the split keeps the renamed profile's upload answer", async () => {
    const { api } = server();
    const gate: { open?: (answer: typeof THREE) => void } = {};
    (api.clip as jest.Mock).mockReturnValueOnce(
      new Promise(resolve => {
        gate.open = resolve;
      })
    );
    const card = await open(api);
    const speed = speedInput(card);
    speed.value = '1.5';
    speed.dispatchEvent(new Event('input', { bubbles: true }));
    await uploadClip(card, 'three.wav');
    expect(candidateSpinner(card).hidden).toBe(false);

    // The user renames the splitting profile and saves the speed edit while it runs.
    renameButton(card).click();
    renameInput(card).value = 'asa';
    renameInput(card).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
    );
    await flush();
    await flush();
    expect(captionName(card)).toBe('asa');
    expect(rows(card).map(entry => entry.dataset.profile)).toEqual([
      'asa',
      'avasarala'
    ]);
    saveButton(card).click();
    await flush();
    await flush();
    expect(api.saveProfile).toHaveBeenCalledTimes(1);

    // The answer attaches under the new name and its candidates become the profile's.
    gate.open!(THREE);
    await flush();
    await flush();
    expect(candidateSpinner(card).hidden).toBe(true);
    expect(squares(card).map(entry => entry.textContent)).toEqual([
      '1',
      '2',
      '3'
    ]);
    expect(marked(card)).toEqual(['1']);
    expect(clipName(card)).toBe('/srv/voice/clips/clip-3/received.wav');

    saveButton(card).click();
    await flush();
    await flush();
    expect(api.saveProfile).toHaveBeenLastCalledWith(
      'asa',
      expect.objectContaining({ clip: 'clip-3', candidate: 1 })
    );
  });

  it('ACC-VOICE-219-RENAME: an answer landing during the Save request survives the save', async () => {
    const { api } = server();
    const gate: { open?: (answer: typeof THREE) => void } = {};
    (api.clip as jest.Mock).mockReturnValueOnce(
      new Promise(resolve => {
        gate.open = resolve;
      })
    );
    let releaseSave: (config: IVoiceConfig) => void = () => undefined;
    (api.saveProfile as jest.Mock).mockImplementationOnce(
      () =>
        new Promise<IVoiceConfig>(resolve => {
          releaseSave = resolve;
        })
    );
    const card = await open(api);
    const speed = speedInput(card);
    speed.value = '1.5';
    speed.dispatchEvent(new Event('input', { bubbles: true }));
    await uploadClip(card, 'three.wav');

    // The user renames the splitting profile and saves while it runs.
    renameButton(card).click();
    renameInput(card).value = 'asa';
    renameInput(card).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
    );
    await flush();
    await flush();
    saveButton(card).click();
    await flush();
    await flush();
    expect(api.saveProfile).toHaveBeenCalledTimes(1);

    // The split answers while the save request is held: the answer attaches under the new name.
    gate.open!(THREE);
    await flush();
    await flush();
    expect(squares(card).map(entry => entry.textContent)).toEqual([
      '1',
      '2',
      '3'
    ]);
    expect(clipName(card)).toBe('/srv/voice/clips/clip-3/received.wav');

    // The save resolves and must not reset the editor to the click-time clip.
    releaseSave(PROFILES.setrakian);
    await flush();
    await flush();
    expect(squares(card).map(entry => entry.textContent)).toEqual([
      '1',
      '2',
      '3'
    ]);
    expect(clipName(card)).toBe('/srv/voice/clips/clip-3/received.wav');

    // The answer is still the editor's, so its Save sends it under the new name.
    saveButton(card).click();
    await flush();
    await flush();
    expect(api.saveProfile).toHaveBeenLastCalledWith(
      'asa',
      expect.objectContaining({ clip: 'clip-3', candidate: 1 })
    );
  });

  it('ACC-VOICE-219-RENAME: a save that finishes after a rename leaves no row for the old name', async () => {
    const { api } = server();
    let releaseSave: (config: IVoiceConfig) => void = () => undefined;
    (api.saveProfile as jest.Mock).mockImplementationOnce(
      () =>
        new Promise<IVoiceConfig>(resolve => {
          releaseSave = resolve;
        })
    );
    const card = await open(api);
    const speed = speedInput(card);
    speed.value = '1.5';
    speed.dispatchEvent(new Event('input', { bubbles: true }));
    saveButton(card).click();
    await flush();
    await flush();
    expect(api.saveProfile).toHaveBeenCalledTimes(1);

    // The user renames the profile while the save request is held.
    renameButton(card).click();
    renameInput(card).value = 'asa';
    renameInput(card).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
    );
    await flush();
    await flush();
    expect(captionName(card)).toBe('asa');

    // The save resolves: the old name must not come back as a row.
    releaseSave(PROFILES.setrakian);
    await flush();
    await flush();
    expect(rows(card).map(entry => entry.dataset.profile)).toEqual([
      'asa',
      'avasarala'
    ]);
  });

  it('ACC-VOICE-219-RENAME: a second Enter while the rename request runs sends no second PUT', async () => {
    const { api } = server();
    let release: (config: IVoiceConfig) => void = () => undefined;
    (api.renameProfile as jest.Mock).mockImplementationOnce(
      () =>
        new Promise<IVoiceConfig>(resolve => {
          release = resolve;
        })
    );
    const card = await open(api);
    choose(card, 'avasarala').click();
    renameButton(card).click();
    renameInput(card).value = 'asa';
    const enter = () =>
      renameInput(card).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
      );
    // The second Enter lands while the PUT and the defaults GET are in flight.
    enter();
    enter();
    await flush();
    expect(api.renameProfile).toHaveBeenCalledTimes(1);

    release(PROFILES.avasarala);
    await flush();
    await flush();
    expect(captionName(card)).toBe('asa');
    expect(rows(card).map(entry => entry.dataset.profile)).toEqual([
      'setrakian',
      'asa'
    ]);
  });

  it('DEF-VOICE-48-RENAME-CANCEL: Cancel while the rename request runs leaves the row open and the rename lands', async () => {
    const { api } = server();
    let release: (config: IVoiceConfig) => void = () => undefined;
    (api.renameProfile as jest.Mock).mockImplementationOnce(
      () =>
        new Promise<IVoiceConfig>(resolve => {
          release = resolve;
        })
    );
    const card = await open(api);
    choose(card, 'avasarala').click();
    renameButton(card).click();
    renameInput(card).value = 'asa';
    renameConfirm(card).click();
    await flush();

    // The reply is held: Cancel must not hide the row while the rename runs.
    renameCancel(card).click();
    expect(renameRow(card).hidden).toBe(false);

    release(PROFILES.avasarala);
    await flush();
    await flush();
    expect(captionName(card)).toBe('asa');
    expect(renameRow(card).hidden).toBe(true);
    expect(rows(card).map(entry => entry.dataset.profile)).toEqual([
      'setrakian',
      'asa'
    ]);
  });

  it('ACC-VOICE-168-CLIP-PATH: two uploads on one profile show the later answer', async () => {
    const { api } = server();
    const gate: Array<(answer: unknown) => void> = [];
    (api.clip as jest.Mock)
      .mockReturnValueOnce(new Promise(resolve => gate.push(resolve)))
      .mockReturnValueOnce(new Promise(resolve => gate.push(resolve)));
    const card = await open(api);
    await uploadClip(card, 'one.wav');
    await uploadClip(card, 'two.wav');

    // Same-profile answers apply in arrival order, so the last answer to land wins.
    gate[0](THREE);
    await flush();
    await flush();
    expect(clipName(card)).toBe('/srv/voice/clips/clip-3/received.wav');
    gate[1](LATER);
    await flush();
    await flush();
    expect(clipName(card)).toBe('/srv/voice/clips/clip-9/received.wav');
  });

  it('ACC-VOICE-168-CLIP-PATH: a switch to another profile drops the earlier upload answer', async () => {
    const { api } = server();
    const gate: Array<(answer: unknown) => void> = [];
    (api.clip as jest.Mock)
      .mockReturnValueOnce(new Promise(resolve => gate.push(resolve)))
      .mockReturnValueOnce(new Promise(resolve => gate.push(resolve)));
    const card = await open(api);

    // An upload on setrakian is still splitting when the user switches to avasarala and
    // starts another upload there.
    await uploadClip(card, 'one.wav');
    choose(card, 'avasarala').click();
    expect(captionName(card)).toBe('avasarala');
    sourceRadio(card, 'clone').checked = true;
    sourceRadio(card, 'clone').dispatchEvent(
      new Event('change', { bubbles: true })
    );
    await uploadClip(card, 'two.wav');

    // The setrakian answer is discarded; avasarala's own answer attaches, and no Save runs.
    gate[0](THREE);
    await flush();
    await flush();
    expect(clipName(card)).toBe('two.wav');
    gate[1](LATER);
    await flush();
    await flush();
    expect(clipName(card)).toBe('/srv/voice/clips/clip-9/received.wav');
    expect(api.saveProfile).not.toHaveBeenCalled();
  });

  it('ACC-VOICE-168-CLIP-PATH: a Save during the split keeps the upload answer', async () => {
    const { api } = server();
    const gate: { open?: (answer: typeof THREE) => void } = {};
    (api.clip as jest.Mock).mockReturnValueOnce(
      new Promise(resolve => {
        gate.open = resolve;
      })
    );
    const card = await open(api);
    const speed = speedInput(card);
    speed.value = '1.5';
    speed.dispatchEvent(new Event('input', { bubbles: true }));
    await uploadClip(card, 'three.wav');
    expect(candidateSpinner(card).hidden).toBe(false);

    // A Save completes while the clip is still splitting; the answer that lands after it
    // still attaches, because the Save keeps the same profile name.
    saveButton(card).click();
    await flush();
    await flush();
    expect(api.saveProfile).toHaveBeenCalledTimes(1);
    gate.open!(THREE);
    await flush();
    await flush();
    expect(clipName(card)).toBe('/srv/voice/clips/clip-3/received.wav');
  });

  it('ACC-VOICE-168-CLIP-PATH: an upload in the new-voice editor keeps its clip', async () => {
    const { api } = server(voiceStatus(), DEFAULTS, {});
    (api.clip as jest.Mock).mockResolvedValueOnce(THREE);
    const card = await open(api);
    expect(captionName(card)).toBe('new voice');
    sourceRadio(card, 'clone').checked = true;
    sourceRadio(card, 'clone').dispatchEvent(
      new Event('change', { bubbles: true })
    );
    await uploadClip(card, 'three.wav');
    expect(clipName(card)).toBe('/srv/voice/clips/clip-3/received.wav');
  });

  it('ACC-VOICE-166-ALWAYS-DEFAULT: deleting the marked default marks the next row default without a reload', async () => {
    const { api } = server(
      voiceStatus(),
      { ...DEFAULTS, default_profile: 'narrator' },
      LISTED
    );
    const card = await open(api);
    expect(defaultRadio(card, 'narrator').checked).toBe(true);

    remove(card, 'narrator').click();
    remove(card, 'narrator').click();
    await flush();
    await flush();

    expect(rows(card).map(entry => entry.dataset.profile)).toEqual([
      'partless'
    ]);
    expect(defaultRadio(card, 'partless').checked).toBe(true);
    expect(captionName(card)).toBe('partless');
  });

  it('ACC-VOICE-125-DEFAULT-PROFILE: the default radio marks one row and PUTs the saved defaults with default_profile', async () => {
    const { api } = server();
    const card = await open(api);

    expect(defaultRadio(card, 'setrakian').checked).toBe(true);
    expect(defaultRadio(card, 'avasarala').checked).toBe(false);

    const radio = defaultRadio(card, 'avasarala');
    radio.checked = true;
    radio.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();

    expect(api.save).toHaveBeenCalledTimes(1);
    expect(api.save).toHaveBeenCalledWith({
      source: 'predefined',
      preset: 'anna',
      speed: 1,
      enhance: true,
      normalise: true,
      default_profile: 'avasarala'
    });
    expect(defaultRadio(card, 'avasarala').checked).toBe(true);
    expect(defaultRadio(card, 'setrakian').checked).toBe(false);
  });

  it('ACC-VOICE-125-DEFAULT-PROFILE: Play speaks the selected default profile by name, and another row by its own name', async () => {
    const { api } = server();
    const card = await open(api);

    play(card).click();
    await flush();
    await flush();
    expect(api.speak).toHaveBeenNthCalledWith(
      1,
      SAMPLE,
      'setrakian',
      SETRAKIAN_VOICE
    );

    choose(card, 'avasarala').click();
    play(card).click();
    await flush();
    await flush();
    expect(api.speak).toHaveBeenNthCalledWith(
      2,
      SAMPLE,
      'avasarala',
      AVASARALA_VOICE
    );
    expect(Notification.error).not.toHaveBeenCalled();
  });

  it('ACC-VOICE-126-PROFILE-EDIT: selecting a row loads that profile into the bound editor', async () => {
    const { api } = server();
    const card = await open(api);
    expect(captionName(card)).toBe('setrakian');
    expect(sourceRadio(card, 'clone').checked).toBe(true);
    expect(sourceField(card, 'clone').hidden).toBe(false);

    choose(card, 'avasarala').click();

    expect(captionName(card)).toBe('avasarala');
    expect(sourceRadio(card, 'predefined').checked).toBe(true);
    expect(preset(card).value).toBe('alba');
    expect(description(card).value).toBe('');
    expect(speedInput(card).value).toBe('1.2');
    expect(enhanceToggle(card).checked).toBe(false);
    expect(normaliseToggle(card).checked).toBe(false);
    expect(sourceField(card, 'predefined').hidden).toBe(false);
    expect(sourceField(card, 'clone').hidden).toBe(true);
    expect(sourceField(card, 'describe').hidden).toBe(true);
    expect(dirty(card).hidden).toBe(true);
    expect(saveButton(card).disabled).toBe(true);
    expect(api.saveProfile).not.toHaveBeenCalled();
  });

  it('ACC-VOICE-210-ROW-SELECT: a row click selects it and focuses its checked source radio, and no row offers an Edit action', async () => {
    const { api } = server(voiceStatus(), DEFAULTS, {
      ...PROFILES,
      described: {
        source: 'describe',
        description: 'a calm narrator',
        speed: 1,
        enhance: true,
        normalise: true
      }
    });
    const card = await open(api);
    const buttons = Array.from(card.node.querySelectorAll('button'));
    expect(buttons.some(button => button.textContent === 'Edit')).toBe(false);

    choose(card, 'described').click();

    expect(captionName(card)).toBe('described');
    expect(sourceRadio(card, 'describe').checked).toBe(true);
    expect(document.activeElement).toBe(sourceRadio(card, 'describe'));
  });

  it('ACC-VOICE-131-DISCARD-PROMPT: an edit shows Unsaved changes, switching rows asks first, and Discard changes loads the other row', async () => {
    const { api } = server();
    const card = await open(api);

    speedInput(card).value = '1.5';
    speedInput(card).dispatchEvent(new Event('input', { bubbles: true }));
    expect(dirty(card).hidden).toBe(false);
    expect(saveButton(card).disabled).toBe(false);
    expect(api.saveProfile).not.toHaveBeenCalled();

    // The switch waits on the inline prompt; nothing is dropped yet.
    choose(card, 'avasarala').click();
    expect(prompt(card).hidden).toBe(false);
    expect(prompt(card).textContent).toContain('Unsaved changes to setrakian.');
    expect(document.activeElement).toBe(keepEditing(card));
    expect(captionName(card)).toBe('setrakian');
    expect(speedInput(card).value).toBe('1.5');

    discardChanges(card).click();
    expect(prompt(card).hidden).toBe(true);
    expect(captionName(card)).toBe('avasarala');
    expect(row(card, 'avasarala').classList.contains('jp-mod-selected')).toBe(
      true
    );
    expect(speedInput(card).value).toBe('1.2');
    expect(dirty(card).hidden).toBe(true);
    expect(saveButton(card).disabled).toBe(true);
    expect(document.activeElement).toBe(sourceRadio(card, 'predefined'));

    // A clean editor switches at once.
    choose(card, 'setrakian').click();
    expect(prompt(card).hidden).toBe(true);
    expect(captionName(card)).toBe('setrakian');
    expect(speedInput(card).value).toBe('1.0');
    expect(api.saveProfile).not.toHaveBeenCalled();
  });

  it('ACC-VOICE-131-DISCARD-PROMPT: Keep editing keeps the edits and the selection and returns focus to the clicked row', async () => {
    const { api } = server();
    const card = await open(api);

    speedInput(card).value = '1.5';
    speedInput(card).dispatchEvent(new Event('input', { bubbles: true }));
    choose(card, 'avasarala').click();
    expect(prompt(card).hidden).toBe(false);

    keepEditing(card).click();
    expect(prompt(card).hidden).toBe(true);
    expect(captionName(card)).toBe('setrakian');
    expect(row(card, 'setrakian').classList.contains('jp-mod-selected')).toBe(
      true
    );
    expect(row(card, 'avasarala').classList.contains('jp-mod-selected')).toBe(
      false
    );
    expect(speedInput(card).value).toBe('1.5');
    expect(dirty(card).hidden).toBe(false);
    expect(saveButton(card).disabled).toBe(false);
    expect(document.activeElement).toBe(choose(card, 'avasarala'));
    expect(api.saveProfile).not.toHaveBeenCalled();
  });

  it('ACC-VOICE-131-DISCARD-PROMPT: a dirty fresh New profile draft asks before a row switch or another New profile click, Keep editing keeps it, and Discard resets it and clears the old row mark', async () => {
    const { api } = server();
    const card = await open(api);

    // Discarding an edited profile through New profile opens the fresh editor and clears the mark.
    choose(card, 'avasarala').click();
    speedInput(card).value = '1.5';
    speedInput(card).dispatchEvent(new Event('input', { bubbles: true }));
    expect(dirty(card).hidden).toBe(false);
    expect(unsaved(card, 'avasarala').hidden).toBe(false);

    newProfile(card).click();
    expect(prompt(card).hidden).toBe(false);
    expect(
      prompt(card).querySelector('.jp-Dictation-profilePromptText')!.textContent
    ).toBe('Unsaved changes to avasarala.');
    discardChanges(card).click();
    expect(prompt(card).hidden).toBe(true);
    expect(addRow(card).hidden).toBe(false);
    expect(document.activeElement).toBe(nameInput(card));
    expect(captionName(card)).toBe('new voice');
    expect(dirty(card).hidden).toBe(true);
    expect(unsaved(card, 'avasarala').hidden).toBe(true);

    // Editing the fresh draft is an unsaved change, and switching to a row asks first.
    styleInput(card).value = 'dry and precise';
    styleInput(card).dispatchEvent(new Event('input', { bubbles: true }));
    nameInput(card).value = 'fresh';
    expect(dirty(card).hidden).toBe(false);

    choose(card, 'setrakian').click();
    expect(prompt(card).hidden).toBe(false);
    expect(
      prompt(card).querySelector('.jp-Dictation-profilePromptText')!.textContent
    ).toBe('Unsaved changes to new voice.');
    expect(document.activeElement).toBe(keepEditing(card));
    expect(addRow(card).hidden).toBe(false);
    expect(nameInput(card).value).toBe('fresh');
    expect(captionName(card)).toBe('new voice');

    keepEditing(card).click();
    expect(prompt(card).hidden).toBe(true);
    expect(addRow(card).hidden).toBe(false);
    expect(nameInput(card).value).toBe('fresh');
    expect(styleInput(card).value).toBe('dry and precise');
    expect(captionName(card)).toBe('new voice');
    expect(dirty(card).hidden).toBe(false);
    expect(row(card, 'setrakian').classList.contains('jp-mod-selected')).toBe(
      false
    );
    expect(document.activeElement).toBe(choose(card, 'setrakian'));

    // Discarding a row click from the dirty fresh draft loads the clicked row and hides the name row.
    choose(card, 'avasarala').click();
    expect(prompt(card).hidden).toBe(false);
    expect(
      prompt(card).querySelector('.jp-Dictation-profilePromptText')!.textContent
    ).toBe('Unsaved changes to new voice.');
    discardChanges(card).click();
    expect(prompt(card).hidden).toBe(true);
    expect(captionName(card)).toBe('avasarala');
    expect(row(card, 'avasarala').classList.contains('jp-mod-selected')).toBe(
      true
    );
    expect(addRow(card).hidden).toBe(true);
    expect(speedInput(card).value).toBe('1.2');
    expect(dirty(card).hidden).toBe(true);

    // A second New profile click while the fresh draft is dirty asks and Discard resets the draft.
    newProfile(card).click();
    expect(addRow(card).hidden).toBe(false);
    expect(nameInput(card).value).toBe('');
    nameInput(card).value = 'fresh';
    speedInput(card).value = '1.5';
    speedInput(card).dispatchEvent(new Event('input', { bubbles: true }));
    expect(dirty(card).hidden).toBe(false);

    newProfile(card).click();
    expect(prompt(card).hidden).toBe(false);
    expect(
      prompt(card).querySelector('.jp-Dictation-profilePromptText')!.textContent
    ).toBe('Unsaved changes to new voice.');
    discardChanges(card).click();
    expect(prompt(card).hidden).toBe(true);
    expect(addRow(card).hidden).toBe(false);
    expect(nameInput(card).value).toBe('');
    expect(document.activeElement).toBe(nameInput(card));
    expect(styleInput(card).value).toBe('');
    expect(speedInput(card).value).toBe('1.0');
    expect(captionName(card)).toBe('new voice');
    expect(dirty(card).hidden).toBe(true);
    expect(api.saveProfile).not.toHaveBeenCalled();
  });

  it('ACC-VOICE-255-NEW-FRESH: clicking a profile row from a clean fresh draft switches at once and hides the name row', async () => {
    const { api } = server();
    const card = await open(api);

    expect(captionName(card)).toBe('setrakian');
    newProfile(card).click();
    expect(addRow(card).hidden).toBe(false);
    nameInput(card).value = 'copy';

    choose(card, 'avasarala').click();
    expect(prompt(card).hidden).toBe(true);
    expect(captionName(card)).toBe('avasarala');
    expect(row(card, 'avasarala').classList.contains('jp-mod-selected')).toBe(
      true
    );
    expect(addRow(card).hidden).toBe(true);
    expect(speedInput(card).value).toBe('1.2');
    expect(api.saveProfile).not.toHaveBeenCalled();
  });

  it('ACC-VOICE-126-PROFILE-EDIT: Save posts the profile under the same name and rewrites its row summary', async () => {
    const { api } = server();
    const card = await open(api);
    const count = rows(card).length;

    choose(card, 'avasarala').click();
    preset(card).value = 'anna';
    preset(card).dispatchEvent(new Event('change', { bubbles: true }));
    speedInput(card).value = '2';
    speedInput(card).dispatchEvent(new Event('input', { bubbles: true }));

    saveButton(card).click();
    await flush();
    await flush();

    expect(api.saveProfile).toHaveBeenCalledTimes(1);
    expect(api.saveProfile).toHaveBeenCalledWith('avasarala', {
      source: 'predefined',
      preset: 'anna',
      speed: 2,
      pitch: 1,
      enhance: false,
      normalise: false
    });
    // The row is rewritten in place, with the same name and no extra row.
    expect(rows(card)).toHaveLength(count);
    expect(profileName(card, 'avasarala')).toBe('avasarala');
    expect(summary(card, 'avasarala')).toBe(
      'preset Anna - 2.0x - enhancer off - normalise off'
    );
    expect(captionName(card)).toBe('avasarala');
    expect(dirty(card).hidden).toBe(true);
    expect(saveButton(card).disabled).toBe(true);
    expect(Notification.error).not.toHaveBeenCalled();
  });

  it('ACC-VOICE-195-STYLE-PROFILE: the editor shows the style hint with a live word count, saves it, and blocks Save over 100 words', async () => {
    const { api } = server();
    const card = await open(api);

    expect(styleInput(card).value).toBe('');
    expect(styleCount(card).textContent).toBe('0 / 100 words');

    styleInput(card).value = 'warm, measured and slow';
    styleInput(card).dispatchEvent(new Event('input', { bubbles: true }));
    expect(styleCount(card).textContent).toBe('4 / 100 words');
    expect(saveButton(card).disabled).toBe(false);

    saveButton(card).click();
    await flush();
    await flush();
    expect(api.saveProfile).toHaveBeenCalledWith('setrakian', {
      source: 'clone',
      clip: 'setrakian-clip',
      candidate: 1,
      speed: 1,
      pitch: 1,
      enhance: true,
      normalise: true,
      ref_enhance: false,
      style: 'warm, measured and slow'
    });

    // 101 words: the count says so, the field is marked and Save stays blocked.
    styleInput(card).value = Array.from(
      { length: 101 },
      (_, index) => `w${index}`
    ).join(' ');
    styleInput(card).dispatchEvent(new Event('input', { bubbles: true }));
    expect(styleCount(card).textContent).toBe('101 / 100 words');
    expect(styleInput(card).getAttribute('aria-invalid')).toBe('true');
    expect(saveButton(card).disabled).toBe(true);
    expect(api.saveProfile).toHaveBeenCalledTimes(1);
  });

  it('ACC-VOICE-195-STYLE-PROFILE: a saved style hint loads into the editor and counts its words', async () => {
    const { api } = server(voiceStatus(), DEFAULTS, {
      ...PROFILES,
      avasarala: { ...PROFILES.avasarala, style: 'dry and precise' }
    });
    const card = await open(api);

    choose(card, 'avasarala').click();
    expect(styleInput(card).value).toBe('dry and precise');
    expect(styleCount(card).textContent).toBe('3 / 100 words');
    expect(saveButton(card).disabled).toBe(true);
  });

  it('ACC-VOICE-196-STYLE-SPEAK: the card names the style the speak request applies, neutral when none, and Play sends the hint', async () => {
    const { api } = server(voiceStatus(), DEFAULTS, {
      ...PROFILES,
      avasarala: { ...PROFILES.avasarala, style: 'dry and precise' }
    });
    const card = await open(api);
    expect(styleNote(card).textContent).toBe(
      'The hint only instructs the agent; it is not used to generate the speech.'
    );
    const recommended = () =>
      editor(card).querySelector<HTMLElement>('.jp-Dictation-styleApplied')!;

    // The selected profile, setrakian, stores no hint: neutral.
    expect(recommended().textContent).toBe('Recommended style: neutral');

    choose(card, 'avasarala').click();
    expect(recommended().textContent).toBe(
      'Recommended style: dry and precise'
    );
    play(card).click();
    await flush();
    await flush();
    expect(api.speak).toHaveBeenCalledWith(SAMPLE, 'avasarala', {
      ...AVASARALA_VOICE,
      style: 'dry and precise'
    });

    // An unsaved hint, or no hint, changes the name the next speak carries.
    styleInput(card).value = 'warm and measured';
    styleInput(card).dispatchEvent(new Event('input', { bubbles: true }));
    expect(recommended().textContent).toBe(
      'Recommended style: warm and measured'
    );
    styleInput(card).value = '';
    styleInput(card).dispatchEvent(new Event('input', { bubbles: true }));
    expect(recommended().textContent).toBe('Recommended style: neutral');
  });

  it('ACC-VOICE-126-PROFILE-EDIT: Save puts focus on the selected row choose button', async () => {
    const { api } = server();
    const card = await open(api);

    choose(card, 'avasarala').click();
    speedInput(card).value = '1.5';
    speedInput(card).dispatchEvent(new Event('input', { bubbles: true }));
    saveButton(card).click();
    await flush();
    await flush();

    expect(row(card, 'avasarala').classList.contains('jp-mod-selected')).toBe(
      true
    );
    expect(document.activeElement).toBe(choose(card, 'avasarala'));
  });

  it('ACC-VOICE-127-PROFILE-AUDIO: the editor shows the profile enhancer, speed and normalisation, and saves all three with the profile', async () => {
    const { api, storedProfiles } = server();
    const card = await open(api);

    choose(card, 'avasarala').click();
    expect(speedInput(card).value).toBe('1.2');
    expect(enhanceToggle(card).checked).toBe(false);
    expect(normaliseToggle(card).checked).toBe(false);

    speedInput(card).value = '1.5';
    speedInput(card).dispatchEvent(new Event('input', { bubbles: true }));
    enhanceToggle(card).checked = true;
    enhanceToggle(card).dispatchEvent(new Event('change', { bubbles: true }));
    normaliseToggle(card).checked = true;
    normaliseToggle(card).dispatchEvent(new Event('change', { bubbles: true }));

    saveButton(card).click();
    await flush();
    await flush();

    expect(api.saveProfile).toHaveBeenCalledWith('avasarala', {
      source: 'predefined',
      preset: 'alba',
      speed: 1.5,
      pitch: 1,
      enhance: true,
      normalise: true
    });
    expect(storedProfiles().avasarala).toEqual({
      source: 'predefined',
      preset: 'alba',
      speed: 1.5,
      pitch: 1,
      enhance: true,
      normalise: true
    });
    expect(summary(card, 'avasarala')).toBe('preset Alba - 1.5x - enhancer on');
    expect(Notification.error).not.toHaveBeenCalled();
  });

  it('ACC-VOICE-188-LICENCE-DIALOG: Download opens a JupyterLab dialog with the tick and Accept, and nothing downloads before the tick', async () => {
    const { api } = server(
      voiceStatus({ licence_accepted: false, core: voiceGroup() })
    );
    const card = await open(api);
    expect(dialog()).toBeNull();

    action(card, 'core').click();
    await flush();
    const shown = dialog();
    expect(shown).not.toBeNull();
    expect(shown!.classList.contains('jp-Dialog')).toBe(true);
    expect(shown!.querySelector('.jp-Dictation-voiceChip')!.textContent).toBe(
      'weights not MIT or Apache'
    );
    expect(shown!.querySelector('.jp-Dictation-voiceCode')!.textContent).toBe(
      'Apache-2.0'
    );
    expect(
      shown!.querySelector('.jp-Dictation-voiceWeights')!.textContent
    ).toBe('CC-BY-4.0');
    // The dialog focuses its tick, and Accept waits for it (ACC-VOICE-109).
    expect(document.activeElement).toBe(agree());
    expect(accept().disabled).toBe(true);
    expect(api.configure).not.toHaveBeenCalled();

    agree().checked = true;
    agree().dispatchEvent(new Event('input', { bubbles: true }));
    expect(accept().disabled).toBe(false);
    accept().click();
    await flush();
    expect(api.configure).toHaveBeenCalledWith('core', true);
    expect(dialog()).toBeNull();
  });

  it('ACC-VOICE-109-LICENCE: Escape closes the licence dialog and downloads nothing', async () => {
    const { api } = server(
      voiceStatus({ licence_accepted: false, core: voiceGroup() })
    );
    const card = await open(api);
    action(card, 'core').click();
    await flush();
    expect(dialog()).not.toBeNull();

    dialog()!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    );
    await flush();
    expect(dialog()).toBeNull();
    expect(api.configure).not.toHaveBeenCalled();
  });

  it('ACC-VOICE-109-LICENCE: Close in the licence dialog cancels without a download', async () => {
    const { api } = server(
      voiceStatus({ licence_accepted: false, core: voiceGroup() })
    );
    const card = await open(api);
    action(card, 'core').click();
    await flush();
    expect(dialog()).not.toBeNull();

    cancel()!.click();
    await flush();
    expect(dialog()).toBeNull();
    expect(api.configure).not.toHaveBeenCalled();
  });

  it('ACC-VOICE-130-REFENHANCE-GATE: the VoiceFixer Download opens its own licence dialog naming VoiceFixer, Haohe Liu, MIT code and CC-BY-4.0 weights, and Accept sends that group', async () => {
    // VelvetVoice is accepted; VoiceFixer's licensor is accepted apart.
    const { api } = server(
      voiceStatus({
        refenhancer: voiceGroup({ total: 415_500_000 }),
        refenhancer_licence_accepted: false,
        refenhancer_accepted_at: null
      })
    );
    const card = await open(api);
    expect(rowState(card, 'refenhancer')).toBe('Not downloaded');
    expect(action(card, 'refenhancer').disabled).toBe(false);

    action(card, 'refenhancer').click();
    await flush();
    expect(dialog()).not.toBeNull();
    expect(
      dialog()!.querySelector('.jp-Dictation-voiceDialogModel')!.textContent
    ).toBe('VoiceFixer reference enhancer by Haohe Liu');
    expect(
      dialog()!.querySelector('.jp-Dictation-voiceCode')!.textContent
    ).toBe('MIT');
    expect(
      dialog()!.querySelector('.jp-Dictation-voiceWeights')!.textContent
    ).toBe('CC-BY-4.0');
    expect(
      dialog()!.querySelector('.jp-Dictation-voiceChip')!.textContent
    ).toBe('weights not MIT or Apache');
    expect(api.configure).not.toHaveBeenCalled();

    agree().checked = true;
    agree().dispatchEvent(new Event('input', { bubbles: true }));
    accept().click();
    await flush();
    expect(api.configure).toHaveBeenCalledTimes(1);
    expect(api.configure).toHaveBeenCalledWith('refenhancer', true);

    // An accepted VoiceFixer licence downloads at once, with no dialog and no new acceptance.
    const acceptedServer = server(
      voiceStatus({ refenhancer: voiceGroup({ total: 415_500_000 }) })
    );
    const acceptedCard = await open(acceptedServer.api);
    action(acceptedCard, 'refenhancer').click();
    await flush();
    expect(dialog()).toBeNull();
    expect(acceptedServer.api.configure).toHaveBeenCalledWith(
      'refenhancer',
      false
    );

    // The VelvetVoice dialog names its own Apache-2.0 code.
    const velvet = await open(
      server(voiceStatus({ licence_accepted: false, core: voiceGroup() })).api
    );
    action(velvet, 'core').click();
    await flush();
    expect(
      dialog()!.querySelector('.jp-Dictation-voiceCode')!.textContent
    ).toBe('Apache-2.0');
  });

  it('ACC-VOICE-128-REFENHANCE: the Enhance reference clip checkbox shows in the Sound group for the cloned source only, off by default', async () => {
    const { api } = server();
    const card = await open(api);

    expect(refEnhanceLabel(card).textContent).toBe(
      'Enhance reference clip (VoiceFixer)'
    );
    expect(refEnhanceLabel(card).parentElement!.textContent).toContain('Sound');
    expect(refEnhanceToggle(card).type).toBe('checkbox');
    expect(refEnhanceLabel(card).hidden).toBe(false);
    expect(refEnhanceToggle(card).checked).toBe(false);

    choose(card, 'avasarala').click();
    expect(refEnhanceLabel(card).hidden).toBe(true);
    choose(card, 'setrakian').click();
    expect(refEnhanceLabel(card).hidden).toBe(false);

    for (const [source, hidden] of [
      ['predefined', true],
      ['describe', true],
      ['clone', false]
    ] as const) {
      sourceRadio(card, source).checked = true;
      sourceRadio(card, source).dispatchEvent(
        new Event('change', { bubbles: true })
      );
      expect(refEnhanceLabel(card).hidden).toBe(hidden);
    }
  });

  it('ACC-VOICE-129-OPTIONS-SAVE: toggling Enhance reference marks the editor dirty, only Save posts ref_enhance, and a card opened again shows it checked', async () => {
    const { api, storedProfiles } = server();
    const card = await open(api);

    refEnhanceToggle(card).checked = true;
    refEnhanceToggle(card).dispatchEvent(
      new Event('change', { bubbles: true })
    );
    expect(dirty(card).hidden).toBe(false);
    expect(saveButton(card).disabled).toBe(false);
    expect(api.saveProfile).not.toHaveBeenCalled();

    // Back to the saved value is clean again.
    refEnhanceToggle(card).checked = false;
    refEnhanceToggle(card).dispatchEvent(
      new Event('change', { bubbles: true })
    );
    expect(dirty(card).hidden).toBe(true);
    expect(saveButton(card).disabled).toBe(true);

    refEnhanceToggle(card).checked = true;
    refEnhanceToggle(card).dispatchEvent(
      new Event('change', { bubbles: true })
    );
    saveButton(card).click();
    await flush();
    await flush();

    expect(api.saveProfile).toHaveBeenCalledTimes(1);
    expect(api.saveProfile).toHaveBeenCalledWith('setrakian', {
      source: 'clone',
      clip: 'setrakian-clip',
      candidate: 1,
      speed: 1,
      pitch: 1,
      enhance: true,
      normalise: true,
      ref_enhance: true
    });
    expect(storedProfiles().setrakian.ref_enhance).toBe(true);
    expect(dirty(card).hidden).toBe(true);
    expect(summary(card, 'setrakian')).toBe(
      'cloned clip - 1.0x - enhancer on - clip enhanced'
    );

    const reopened = await open(api);
    expect(refEnhanceToggle(reopened).checked).toBe(true);
    expect(dirty(reopened).hidden).toBe(true);
    expect(Notification.error).not.toHaveBeenCalled();
  });

  it('ACC-VOICE-130-REFENHANCE-GATE: Play on a profile with reference enhancement routes into the VoiceFixer dialog or download until it is ready and accepted, and speaks nothing', async () => {
    const flagged: Record<string, IVoiceConfig> = {
      ...PROFILES,
      setrakian: { ...PROFILES.setrakian, ref_enhance: true }
    };

    // Absent and not accepted: the VoiceFixer licence dialog, then that group's acceptance.
    const absent = server(
      voiceStatus({
        refenhancer: voiceGroup({ total: 415_500_000 }),
        refenhancer_licence_accepted: false,
        refenhancer_accepted_at: null
      }),
      DEFAULTS,
      flagged
    );
    const card = await open(absent.api);
    play(card).click();
    await flush();
    expect(dialog()).not.toBeNull();
    expect(
      dialog()!.querySelector('.jp-Dictation-voiceDialogModel')!.textContent
    ).toBe('VoiceFixer reference enhancer by Haohe Liu');
    expect(document.activeElement).toBe(agree());
    agree().checked = true;
    agree().dispatchEvent(new Event('input', { bubbles: true }));
    accept().click();
    await flush();
    expect(absent.api.configure).toHaveBeenCalledWith('refenhancer', true);
    expect(absent.api.speak).not.toHaveBeenCalled();

    // On disk but not accepted: the dialog still asks; the server would refuse the speak.
    const unaccepted = server(
      voiceStatus({
        refenhancer_licence_accepted: false,
        refenhancer_accepted_at: null
      }),
      DEFAULTS,
      flagged
    );
    const second = await open(unaccepted.api);
    play(second).click();
    await flush();
    expect(dialog()).not.toBeNull();
    expect(unaccepted.api.speak).not.toHaveBeenCalled();
    cancel()!.click();
    await flush();

    // Accepted but absent: the download starts without a dialog.
    const missing = server(
      voiceStatus({ refenhancer: voiceGroup({ total: 415_500_000 }) }),
      DEFAULTS,
      flagged
    );
    const third = await open(missing.api);
    play(third).click();
    await flush();
    expect(dialog()).toBeNull();
    expect(missing.api.configure).toHaveBeenCalledWith('refenhancer', false);
    expect(missing.api.speak).not.toHaveBeenCalled();

    // A profile without the flag does not need VoiceFixer.
    choose(third, 'avasarala').click();
    play(third).click();
    await flush();
    await flush();
    expect(missing.api.speak).toHaveBeenCalledWith(
      SAMPLE,
      'avasarala',
      AVASARALA_VOICE
    );
    expect(Notification.error).not.toHaveBeenCalled();
  });

  it('ACC-VOICE-132-EMPTY-STATE: with no profiles the editor is live on the saved defaults, Play speaks the server default, and New profile saves the edited source', async () => {
    const { api, storedProfiles } = server(
      voiceStatus(),
      {
        source: 'predefined',
        preset: 'alba',
        speed: 1.2,
        enhance: true,
        normalise: true,
        ref_enhance: false
      },
      {}
    );
    const card = await open(api);

    expect(rows(card)).toHaveLength(0);
    expect(note(card)).toBe('Set the voice, then save it with New profile.');
    const controls = Array.from(
      editor(card).querySelectorAll<
        HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
      >('input, select, textarea')
    );
    expect(controls.filter(control => control.disabled)).toEqual([]);
    expect(sourceRadio(card, 'predefined').checked).toBe(true);
    expect(preset(card).value).toBe('alba');
    expect(speedInput(card).value).toBe('1.2');
    // New profile saves the editor; Save has no profile to write to and is hidden.
    expect(saveButton(card).hidden).toBe(true);

    expect(play(card).getAttribute('aria-disabled')).toBe('false');
    play(card).click();
    await flush();
    await flush();
    expect(api.speak).toHaveBeenCalledWith(SAMPLE, undefined, {
      source: 'predefined',
      preset: 'alba',
      speed: 1.2,
      pitch: 1,
      enhance: true,
      normalise: true
    });

    sourceRadio(card, 'describe').checked = true;
    sourceRadio(card, 'describe').dispatchEvent(
      new Event('change', { bubbles: true })
    );
    description(card).value = 'a calm narrator';
    description(card).dispatchEvent(new Event('input', { bubbles: true }));
    newProfile(card).click();
    nameInput(card).value = 'luke';
    addButton(card).click();
    await flush();
    await flush();

    const config = {
      source: 'describe',
      description: 'a calm narrator',
      speed: 1.2,
      pitch: 1,
      enhance: true,
      normalise: true
    };
    expect(api.saveProfile).toHaveBeenCalledWith('luke', config);
    expect(storedProfiles().luke).toEqual(config);
    expect(rows(card).map(entry => entry.dataset.profile)).toEqual(['luke']);
    expect(captionName(card)).toBe('luke');
    expect(sourceRadio(card, 'describe').checked).toBe(true);
    expect(saveButton(card).hidden).toBe(false);
    expect(note(card)).toBe('Requests without a profile use the default.');
    expect(Notification.error).not.toHaveBeenCalled();
  });

  it("ACC-VOICE-178-PLAY-EDITOR: Play speaks the editor's unsaved speed and saves nothing", async () => {
    const { api, storedProfiles } = server();
    const card = await open(api);

    speedInput(card).value = '1.5';
    speedInput(card).dispatchEvent(new Event('input', { bubbles: true }));
    expect(dirty(card).hidden).toBe(false);

    play(card).click();
    await flush();
    await flush();

    expect(api.speak).toHaveBeenCalledWith(SAMPLE, 'setrakian', {
      ...SETRAKIAN_VOICE,
      speed: 1.5
    });
    // Play writes nothing: the saved profile keeps its speed.
    expect(api.saveProfile).not.toHaveBeenCalled();
    expect(storedProfiles().setrakian.speed).toBe(1);
  });

  it('ACC-VOICE-178-PLAY-EDITOR: the download gate follows the unsaved enhancer flag, not the saved profile', async () => {
    // The enhancer is not on disk, and the saved profile enables it.
    const { api } = server(
      voiceStatus({ enhancer: voiceGroup({ state: 'absent' }) })
    );
    const card = await open(api);

    enhanceToggle(card).checked = false;
    enhanceToggle(card).dispatchEvent(new Event('change', { bubbles: true }));
    play(card).click();
    await flush();
    await flush();

    // The voice spoken needs no enhancer, so no download is asked for.
    expect(api.configure).not.toHaveBeenCalled();
    expect(api.speak).toHaveBeenCalledWith(SAMPLE, 'setrakian', {
      ...SETRAKIAN_VOICE,
      enhance: false
    });
  });

  it('ACC-VOICE-180-PLAY-DOWNLOADS: one Play and one Accept start both missing groups and the card speaks once they finish', async () => {
    let current = voiceStatus({
      core: voiceGroup(),
      enhancer: voiceGroup(),
      usable: false,
      licence_accepted: false
    });
    const { api } = server(current);
    (api.status as jest.Mock).mockImplementation(async () => current);
    (api.configure as jest.Mock).mockImplementation(
      async (group: VoiceGroup, licence: boolean) => {
        current = {
          ...current,
          [group]: voiceStatus()[group],
          licence_accepted: current.licence_accepted || licence
        };
        return current;
      }
    );
    const card = await open(api);

    // The saved profile has the enhancer on, so Play needs core and enhancer.
    play(card).click();
    await flush();
    expect(dialog()).not.toBeNull();
    expect(
      dialog()!.querySelector('.jp-Dictation-voiceDialogModel')!.textContent
    ).toBe('VelvetVoice small by Yatharth Sharma');
    expect(api.configure).not.toHaveBeenCalled();

    // One acceptance covers both groups of the licensor and starts both downloads.
    agree().checked = true;
    agree().dispatchEvent(new Event('input', { bubbles: true }));
    accept().click();
    await flush();
    await flush();
    await flush();

    expect(api.configure).toHaveBeenCalledWith('core', true);
    expect(api.configure).toHaveBeenCalledWith('enhancer', true);
    expect(dialog()).toBeNull();
    // No second press: the card speaks the voice the Play asked for.
    expect(api.speak).toHaveBeenCalledTimes(1);
    expect(api.speak).toHaveBeenCalledWith(
      SAMPLE,
      'setrakian',
      SETRAKIAN_VOICE
    );
  });

  it('ACC-VOICE-181-PLAY-REASON: the Selected profile line names unconfigured, generating speech and downloading while Play is disabled', async () => {
    const line = (target: VoiceCard) =>
      target.node.querySelector<HTMLElement>(
        '.jp-Dictation-voicePlayRow .jp-Dictation-voiceSelected'
      )!;
    const { api } = server(
      voiceStatus(),
      { ...DEFAULTS, default_profile: 'narrator' },
      LISTED
    );
    const card = await open(api);

    // An unconfigured profile.
    choose(card, 'partless').click();
    expect(line(card).textContent).toBe(
      'Selected profile: partless - unconfigured'
    );
    expect(play(card).getAttribute('aria-disabled')).toBe('true');

    // A pending speak; the partless editor is dirty, so Discard changes switches.
    let finish: () => void = () => undefined;
    (api.speak as jest.Mock).mockImplementation(
      () =>
        new Promise(resolve => {
          finish = () => resolve({ path: 'voice.wav', seconds: 1 });
        })
    );
    choose(card, 'narrator').click();
    discardChanges(card).click();
    expect(line(card).textContent).toBe('Selected profile: narrator');
    play(card).click();
    await flush();
    await flush();
    expect(line(card).textContent).toBe(
      'Selected profile: narrator - generating speech'
    );
    expect(play(card).getAttribute('aria-disabled')).toBe('true');
    finish();
    await flush();
    await flush();
    expect(line(card).textContent).toBe('Selected profile: narrator');

    // A running download the spoken voice needs.
    const running = voiceStatus();
    running.core = { ...running.core, state: 'running', usable: false };
    (api.status as jest.Mock).mockResolvedValue(running);
    play(card).click();
    await flush();
    await flush();
    expect(line(card).textContent).toBe(
      'Selected profile: narrator - downloading VelvetVoice small'
    );
    expect(play(card).getAttribute('aria-disabled')).toBe('true');
  });

  it('ACC-VOICE-184-CALM-STATES: the Unsaved changes label takes the normal text colour, the discard prompt the warn colour and the needed Upload clip mark the brand colour, and the aria-invalid mark stays', async () => {
    const rule = (selector: string) =>
      css().match(new RegExp(`${selector}\\s*\\{([^}]*)\\}`))?.[1] ?? '';

    expect(rule('.jp-Dictation-profileDirty')).toMatch(
      /color:\s*var\(--jp-ui-font-color1\)/
    );
    const prompt = rule('.jp-Dictation-profilePrompt');
    expect(prompt).toMatch(/border-left:\s*2px solid var\(--jp-warn-color1\)/);
    expect(prompt).toContain('var(--jp-warn-color1) 8%');
    const upload = rule(
      `\\.jp-Dictation-profileAction\\[aria-invalid='true'\\]`
    );
    expect(upload).toMatch(/border-color:\s*var\(--jp-brand-color1\)/);
    expect(upload).toMatch(/outline:\s*1px solid var\(--jp-brand-color1\)/);

    // ACC-VOICE-164's marking stays: Cloned clip with no clip still marks Upload clip.
    const { api } = server(
      voiceStatus(),
      { ...DEFAULTS, default_profile: 'narrator' },
      { narrator: NARRATOR }
    );
    const card = await open(api);
    sourceRadio(card, 'clone').checked = true;
    sourceRadio(card, 'clone').dispatchEvent(
      new Event('change', { bubbles: true })
    );
    expect(uploadButton(card).getAttribute('aria-invalid')).toBe('true');
  });

  it('ACC-VOICE-185-ONE-PRIMARY: Save is an outlined profile action like New profile, and Play keeps the filled style', async () => {
    const { api } = server();
    const card = await open(api);

    expect(saveButton(card).classList).toContain('jp-Dictation-profileAction');
    expect(saveButton(card).classList).toContain('jp-Dictation-profileSave');
    expect(play(card).classList).not.toContain('jp-Dictation-profileAction');
    // The filled rule names Play alone; Save's surface style is the profile action's.
    const filled = css().match(/\.jp-Dictation-voicePlay\s*\{([^}]*)\}/)?.[1];
    expect(filled).toMatch(/background:\s*var\(--jp-brand-color1\)/);
    expect(css()).not.toMatch(
      /\.jp-Dictation-voicePlay,\s*\.jp-Dictation-profileSave/
    );
  });

  it('ACC-VOICE-186-PRESET-WORDS: the Anna and Alba entries read female with no history words', async () => {
    const { api } = server();
    const card = await open(api);
    const option = (value: string) =>
      Array.from(preset(card).options).find(entry => entry.value === value)!
        .textContent!;

    for (const name of ['anna', 'alba']) {
      expect(option(name)).toContain('female');
      expect(option(name)).not.toMatch(/tried first|default preset/);
    }
  });

  it('ACC-VOICE-187-MODEL-FACTS: each row reads licence and size in the transcription form, and the optional groups name their option', async () => {
    const { api } = server();
    const card = await open(api);

    expect(factsOf(card, 'core')).toBe('CC BY 4.0 weights · 297.0 MB');
    expect(factsOf(card, 'enhancer')).toBe(
      'CC BY 4.0 weights · 3.4 MB · Enable enhancer'
    );
    expect(factsOf(card, 'refenhancer')).toBe(
      'CC BY 4.0 weights · 415.5 MB · Enhance reference clip'
    );
  });

  it('ACC-VOICE-189-DARK-DIVIDERS: the row dividers and the line above the editor take the layout step that stays visible in Dark and is unchanged in Light', async () => {
    const sheet = css();
    const row = sheet.match(
      /\.jp-Dictation-voiceModel \+ \.jp-Dictation-voiceModel\s*\{([^}]*)\}/
    )?.[1];
    const editorRule = sheet.match(
      /\.jp-Dictation-profileEditor\s*\{([^}]*)\}/
    )?.[1];
    expect(row).toMatch(/border-top:\s*1px solid var\(--jp-layout-color2\)/);
    expect(editorRule).toMatch(
      /border-top:\s*1px solid var\(--jp-layout-color2\)/
    );
  });

  it('ACC-VOICE-190-CANDIDATE-TIP: each candidate square carries its time range as a tooltip equal to its accessible label', async () => {
    const { api } = server(voiceStatus(), DEFAULTS, {
      setrakian: { ...PROFILES.setrakian, candidate: 2 }
    });
    (api.storedClip as jest.Mock).mockResolvedValueOnce({
      ...THREE,
      clip_id: 'setrakian-clip'
    });
    const card = await open(api);
    await flush();

    expect(squares(card)).toHaveLength(3);
    for (const entry of squares(card)) {
      expect(entry.title).toBe(entry.getAttribute('aria-label'));
    }
  });

  it('ACC-VOICE-192-DOWNLOAD-BARS: each bar is a labelled progressbar with its value, after the numbers in the right group so parallel bars share one x', async () => {
    const card = await open(
      server(
        voiceStatus({
          core: voiceGroup({ state: 'running', done: 148_500_000 }),
          enhancer: voiceGroup({
            total: 3_400_000,
            state: 'running',
            done: 1_020_000
          })
        })
      ).api
    );

    for (const [group, value, label] of [
      ['core', '50', 'VelvetVoice small download'],
      ['enhancer', '30', 'LavaSR enhancer download']
    ] as const) {
      const track = modelRow(card, group).querySelector<HTMLElement>(
        '.jp-Dictation-voiceTrack'
      )!;
      expect(track.getAttribute('role')).toBe('progressbar');
      expect(track.getAttribute('aria-label')).toBe(label);
      expect(track.getAttribute('aria-valuenow')).toBe(value);
      // The bar follows the numbers and precedes the action in the right group, so its left
      // edge is fixed from the row's right on every row.
      const end = track.parentElement!;
      expect(end.classList).toContain('jp-Dictation-voiceModelEnd');
      expect(track.previousElementSibling!.classList).toContain(
        'jp-Dictation-voiceModelState'
      );
      expect(track.nextElementSibling!.classList).toContain(
        'jp-Dictation-modelAction'
      );
    }
    // A bar at rest reports zero and stays hidden.
    const rest = modelRow(card, 'refenhancer').querySelector<HTMLElement>(
      '.jp-Dictation-voiceTrack'
    )!;
    expect(rest.hidden).toBe(true);
    expect(rest.getAttribute('aria-valuenow')).toBe('0');
  });

  it('ACC-VOICE-193-SAMPLE-LINE: the standard speech line is neutral, and the field returns to it when emptied', async () => {
    const { api } = server();
    const card = await open(api);
    const text = card.node.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Text to speak"]'
    )!;

    expect(text.value).toBe('This is a sample of the selected voice.');
    text.value = '   ';
    text.dispatchEvent(new Event('blur'));
    expect(text.value).toBe('This is a sample of the selected voice.');
  });

  it('ACC-VOICE-194-NEW-VOICE: with no profile the editor caption reads Editing new voice', async () => {
    const { api } = server(voiceStatus(), DEFAULTS, {});
    const card = await open(api);

    expect(captionName(card)).toBe('new voice');
    expect(
      editor(card).querySelector('.jp-Dictation-profileCaption')!.textContent
    ).toBe('Editing new voice');
  });
});

describe('voiceApi', () => {
  it('ACC-VOICE-135-SEED-KEEP: a card upload posts the clip to clips with its file name, so the server keeps the extension', async () => {
    const request = jest
      .spyOn(ServerConnection, 'makeRequest')
      .mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ clip_id: 'clip', duration: 8, candidates: [] })
      } as unknown as Response);
    const settings = {
      baseUrl: 'http://localhost:8888/'
    } as ServerConnection.ISettings;
    const file = new File(['audio'], 'seed clip #1.mp3', {
      type: 'audio/mpeg'
    });

    await voiceApi(settings).clip(file);

    const [url, init] = request.mock.calls[0];
    expect(url).toBe(
      'http://localhost:8888/jupyterlab-dictation-extension/voice/clips?name=seed%20clip%20%231.mp3'
    );
    expect(init.method).toBe('POST');
    request.mockRestore();
  });

  it('ACC-VOICE-196-STYLE-SPEAK: a card Play sends the profile style hint in the speak body', async () => {
    const request = jest
      .spyOn(ServerConnection, 'makeRequest')
      .mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          path: 'voice.wav',
          seconds: 1,
          style: 'dry and precise'
        })
      } as unknown as Response);
    const settings = {
      baseUrl: 'http://localhost:8888/'
    } as ServerConnection.ISettings;

    await voiceApi(settings).speak('Hello', 'avasarala', {
      ...AVASARALA_VOICE,
      style: 'dry and precise'
    });

    const [url, init] = request.mock.calls[0];
    expect(url).toBe(
      'http://localhost:8888/jupyterlab-dictation-extension/voice/speak'
    );
    expect(JSON.parse(init.body as string)).toEqual({
      text: 'Hello',
      profile: 'avasarala',
      speed: 1.2,
      pitch: 1,
      enhance: false,
      normalise: false,
      preset: 'alba',
      style: 'dry and precise'
    });
    request.mockRestore();
  });

  it('ACC-VOICE-219-RENAME: the client renames through PUT voice/profiles/<name>', async () => {
    const request = jest
      .spyOn(ServerConnection, 'makeRequest')
      .mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ name: 'new name' })
      } as unknown as Response);
    const settings = {
      baseUrl: 'http://localhost:8888/'
    } as ServerConnection.ISettings;

    await voiceApi(settings).renameProfile('old name', 'new name');

    const [url, init] = request.mock.calls[0];
    expect(url).toBe(
      'http://localhost:8888/jupyterlab-dictation-extension/voice/profiles/old%20name'
    );
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body as string)).toEqual({ name: 'new name' });
    request.mockRestore();
  });
});
