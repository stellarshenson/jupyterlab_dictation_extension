/**
 * The Voice generation card dictation adds to the settings panel of jupyterlab_audio_extension.
 */

import { Notification } from '@jupyterlab/apputils';

import { URLExt } from '@jupyterlab/coreutils';

import { ServerConnection } from '@jupyterlab/services';

import type { TranslationBundle } from '@jupyterlab/translation';

import { caretDownEmptyIcon } from '@jupyterlab/ui-components';

import { Widget } from '@lumino/widgets';

import { add, megabytes } from './init';

/** One voice model group: the core model, the enhancer or the reference enhancer. */
export type VoiceGroup = 'core' | 'enhancer' | 'refenhancer';

const GROUPS: VoiceGroup[] = ['core', 'enhancer', 'refenhancer'];

/** Where the spoken voice comes from. */
export type VoiceSource = 'predefined' | 'clone' | 'describe';

/** The 27 presets of the model: six described ones first, then the rest by name alone. */
const PRESETS: Array<{ name: string; gender?: string; description?: string }> =
  [
    { name: 'anna', gender: 'female', description: 'the voice tried first' },
    { name: 'alba', gender: 'female', description: 'default preset' },
    { name: 'bill_boerst', gender: 'male', description: 'deep narrator' },
    { name: 'caro_davy', gender: 'female', description: 'warm narrator' },
    {
      name: 'peter_yearsley',
      gender: 'male',
      description: 'measured narrator'
    },
    { name: 'stuart_bell', gender: 'male', description: 'gravelly narrator' },
    ...[
      'azelma',
      'charles',
      'cosette',
      'daan',
      'eponine',
      'estelle',
      'eve',
      'fantine',
      'george',
      'giovanni',
      'jane',
      'javert',
      'jean',
      'juergen',
      'lola',
      'marius',
      'mary',
      'michael',
      'paul',
      'rafael',
      'vera'
    ].map(name => ({ name }))
  ];

const PRESET_NAMES = new Set(PRESETS.map(entry => entry.name));

/** A preset id as the card shows it: caro_davy reads Caro Davy (ACC-VOICE-163). */
const displayName = (id: string) =>
  id
    .split('_')
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');

const DEFAULT_PRESET = 'anna';

/** The text the text to speak field starts with. */
const SAMPLE =
  'Status report, Star Colonel. This is a sample of the selected voice.';

/** Milliseconds between status polls while a download runs. */
const POLL = 500;

/** Milliseconds a Delete stays armed before it disarms itself again. */
const ARMED = 5000;

/** The double-click guard: a second click this soon after arming does not delete. */
const DOUBLE_CLICK = 600;

/** The weights licence every voice group carries. */
const LICENCE = 'CC-BY-4.0 weights';

/** The fixed facts the rows and the licence dialog show per group. */
const MODELS: Record<
  VoiceGroup,
  { name: string; author: string; code: string }
> = {
  core: {
    name: 'VelvetVoice small',
    author: 'Yatharth Sharma',
    code: 'Apache-2.0'
  },
  enhancer: {
    name: 'LavaSR enhancer',
    author: 'Yatharth Sharma (LavaSR v2)',
    code: 'Apache-2.0'
  },
  refenhancer: {
    name: 'VoiceFixer reference enhancer',
    author: 'Haohe Liu',
    code: 'MIT'
  }
};

/** One model group of GET voice/status: its files, state, reported size and own download. */
export interface IVoiceGroupStatus {
  files: number;
  count: number;
  bytes: number;
  total: number;
  state: 'running' | 'failed' | 'ready' | 'partial' | 'absent';
  usable: boolean;
  /** The bytes this group's download has on disk. */
  done: number;
  /** Why this group's download failed. */
  error: string | null;
}

/** The voice status GET voice/status answers under "voice". */
export interface IVoiceStatus {
  core: IVoiceGroupStatus;
  enhancer: IVoiceGroupStatus;
  refenhancer: IVoiceGroupStatus;
  onnxruntime: string;
  /** The VelvetVoice acceptance, which covers core and enhancer. */
  licence_accepted: boolean;
  accepted_at: string | null;
  /** The VoiceFixer acceptance, apart because its licensor differs. */
  refenhancer_licence_accepted: boolean;
  refenhancer_accepted_at: string | null;
  enhance: boolean;
  usable: boolean;
}

/** A saved voice: a named profile, or the saved default voice with its default profile. */
export interface IVoiceConfig {
  /** Absent on a profile saved with no voice yet. */
  source?: VoiceSource;
  preset?: string;
  clip?: string;
  candidate?: number;
  full?: boolean;
  description?: string;
  speed: number;
  /** The frequency ratio of the voice; absent on a profile saved before it existed, which reads 1.0. */
  pitch?: number;
  enhance: boolean;
  normalise?: boolean;
  /** Clean a cloned clip's reference with VoiceFixer before cloning. */
  ref_enhance?: boolean;
  default_profile?: string | null;
  /** A listed profile's status, computed by the server (ACC-VOICE-150); the card's own saves are complete. */
  status?: 'ready' | 'unconfigured';
}

/** One silence-bounded reference candidate of an uploaded clip. */
export interface IClipCandidate {
  index: number;
  /** Absent for a clip uploaded before the server kept the candidates' times. */
  start?: number;
  end?: number;
}

/** The answer of POST voice/clips and of GET voice/clips/<clip_id>. */
export interface IClipAnswer {
  clip_id: string;
  duration: number;
  candidates: IClipCandidate[];
  /** The server path of the clip file as uploaded (ACC-VOICE-168). */
  path: string;
}

/** The server calls the card makes; a test stands in its own implementation. */
export interface IVoiceApi {
  status: () => Promise<IVoiceStatus>;
  defaults: () => Promise<IVoiceConfig>;
  save: (config: IVoiceConfig) => Promise<IVoiceConfig>;
  profiles: () => Promise<Record<string, IVoiceConfig>>;
  saveProfile: (name: string, config: IVoiceConfig) => Promise<IVoiceConfig>;
  deleteProfile: (name: string) => Promise<void>;
  configure: (group: VoiceGroup, accept: boolean) => Promise<IVoiceStatus>;
  reset: (group: VoiceGroup) => Promise<void>;
  speak: (text: string, profile?: string) => Promise<unknown>;
  clip: (file: File) => Promise<IClipAnswer>;
  storedClip: (clipId: string) => Promise<IClipAnswer>;
}

/** The card's server calls over ServerConnection, under <base>jupyterlab-dictation-extension/voice. */
export function voiceApi(settings: ServerConnection.ISettings): IVoiceApi {
  const base = URLExt.join(
    settings.baseUrl,
    'jupyterlab-dictation-extension',
    'voice'
  );
  const call = async <T>(
    path: string,
    method = 'GET',
    body?: object | Blob,
    contentType = 'application/json'
  ): Promise<T> => {
    const init: RequestInit = { method };
    if (body !== undefined) {
      init.body = body instanceof Blob ? body : JSON.stringify(body);
      init.headers = { 'Content-Type': contentType };
    }
    const response = await ServerConnection.makeRequest(
      URLExt.join(base, path),
      init,
      settings
    );
    if (!response.ok) {
      let detail = `HTTP ${response.status}`;
      try {
        const answer = await response.json();
        if (typeof answer.message === 'string') {
          detail = answer.message;
        }
      } catch {
        // The body is not the API's JSON.
      }
      throw new Error(`The voice request to ${path} failed: ${detail}`);
    }
    if (response.status === 204) {
      return undefined as T;
    }
    return response.json();
  };
  return {
    status: async () => (await call<{ voice: IVoiceStatus }>('status')).voice,
    defaults: () => call<IVoiceConfig>('defaults'),
    save: config => call<IVoiceConfig>('defaults', 'PUT', config),
    profiles: () => call<Record<string, IVoiceConfig>>('profiles'),
    saveProfile: (name, config) =>
      call<IVoiceConfig>('profiles', 'POST', { name, ...config }),
    deleteProfile: name =>
      call<void>(`profiles/${encodeURIComponent(name)}`, 'DELETE'),
    configure: (group, accept) =>
      call<IVoiceStatus>('configure', 'POST', {
        model: group,
        accept_licence: accept
      }),
    reset: group => call<void>(`models/${group}`, 'DELETE'),
    speak: (text, profile) =>
      call<unknown>('speak', 'POST', profile ? { text, profile } : { text }),
    // The file name gives the kept upload its extension (ACC-VOICE-135).
    clip: file =>
      call<IClipAnswer>(
        `clips?name=${encodeURIComponent(file.name)}`,
        'POST',
        file,
        file.type || 'application/octet-stream'
      ),
    storedClip: clipId =>
      call<IClipAnswer>(`clips/${encodeURIComponent(clipId)}`)
  };
}

/** The elements of one model row the status updates. */
interface IRow {
  facts: HTMLElement;
  track: HTMLElement;
  fill: HTMLElement;
  state: HTMLElement;
  action: HTMLButtonElement;
}

/** The words of a group's state outside a download. */
const STATE: Record<string, string> = {
  ready: 'Downloaded',
  absent: 'Not downloaded',
  partial: 'Partly downloaded',
  failed: 'Download failed',
  running: 'Downloading'
};

const message = (reason: unknown) =>
  reason instanceof Error ? reason.message : String(reason);

/**
 * The Voice generation card of the audio settings panel. Three model rows with their licence,
 * reported size, state and Download, or Reset once downloaded (ACC-VOICE-103, ACC-VOICE-110,
 * ACC-VOICE-122, ACC-VOICE-140); the saved
 * profiles as rows above one editor bound to the selected row (ACC-VOICE-124, ACC-VOICE-126),
 * each row with its ready or unconfigured status chip (ACC-VOICE-152),
 * each profile carrying its source, speed, pitch (ACC-VOICE-170), enhancer, normalisation and
 * reference enhancement (ACC-VOICE-127, ACC-VOICE-128), saved only by Save (ACC-VOICE-129); a prompt before a row
 * switch drops unsaved edits (ACC-VOICE-131); a live editor on the saved defaults while no
 * profile exists (ACC-VOICE-132); the default profile radio (ACC-VOICE-125); playback through the
 * audio extension's player (ACC-VOICE-111) and the text to speak (ACC-VOICE-112). No weights
 * download before the licence dialog of their licensor is accepted (ACC-VOICE-109,
 * ACC-VOICE-130).
 */
export class VoiceCard extends Widget {
  constructor(api: IVoiceApi, trans: TranslationBundle) {
    super({ node: document.createElement('section') });
    this.addClass('jp-AudioSettings-card');
    this.addClass('jp-Dictation-voiceCard');
    const title = add(
      this.node,
      'header',
      'jp-AudioSettings-cardHeader',
      'Voice generation'
    );
    title.id = 'jp-dictation-voice-title';
    // The licence dialog's focus fallback when its trigger is disabled; the header names it.
    this.node.tabIndex = -1;
    this.node.setAttribute('aria-labelledby', title.id);

    Promise.all([api.status(), api.defaults(), api.profiles()])
      .then(([first, initialDefaults, savedProfiles]) => {
        // The panel closed, and disposed the card, while the server answered.
        if (this.isDisposed) {
          return;
        }
        const body = add(this.node, 'div', 'jp-Dictation-voiceBody');

        // The three model rows, one line each at the default width.
        const models = add(
          body,
          'div',
          'jp-Dictation-voiceModels jp-Dictation-voiceWide'
        );
        const picker = (parent: HTMLElement, label: string) => {
          // JupyterLab's HTMLSelect: a native select in its wrapper with its caret.
          const wrapper = add(parent, 'div', 'jp-HTMLSelect jp-DefaultStyle');
          const control = add(wrapper, 'select', '');
          control.setAttribute('aria-label', label);
          wrapper.append(
            caretDownEmptyIcon.element({
              tag: 'span',
              stylesheet: 'select',
              right: '4px',
              top: '2px'
            })
          );
          return control;
        };
        const rows = {} as Record<VoiceGroup, IRow>;
        for (const group of GROUPS) {
          const line = add(models, 'div', 'jp-Dictation-voiceModel');
          line.dataset.group = group;
          add(line, 'span', 'jp-Dictation-voiceModelName', MODELS[group].name);
          const facts = add(line, 'span', 'jp-Dictation-voiceModelFacts');
          const track = add(line, 'span', 'jp-Dictation-voiceTrack');
          const fill = add(track, 'span', 'jp-Dictation-voiceFill');
          // State and Download or Reset wrap as one unit, so a wrapped row keeps them together at the right.
          const end = add(line, 'span', 'jp-Dictation-voiceModelEnd');
          const state = add(end, 'span', 'jp-Dictation-voiceModelState');
          // apply() names it Download or Reset from the status.
          const action = add(end, 'button', 'jp-Dictation-modelAction');
          action.type = 'button';
          rows[group] = { facts, track, fill, state, action };
        }

        // The profile list above its one bound editor (ACC-VOICE-124, ACC-VOICE-126).
        const profilesBlock = add(
          body,
          'div',
          'jp-Dictation-voiceProfiles jp-Dictation-voiceWide'
        );
        const band = add(profilesBlock, 'div', 'jp-Dictation-profileBand');
        add(
          band,
          'span',
          'jp-Dictation-profileBandLabel',
          trans.__('Profiles')
        );
        const counter = add(band, 'span', 'jp-Dictation-profileCount', '0');
        const newButton = add(
          band,
          'button',
          'jp-Dictation-profileAction jp-Dictation-profileNew',
          trans.__('New profile')
        );
        newButton.type = 'button';
        const profilesNote = add(profilesBlock, 'p', 'jp-Dictation-voiceNote');
        const addRow = add(profilesBlock, 'div', 'jp-Dictation-profileAdd');
        addRow.hidden = true;
        const nameInput = add(addRow, 'input', 'jp-Dictation-profileInput');
        nameInput.type = 'text';
        nameInput.placeholder = trans.__('name this voice');
        nameInput.setAttribute('aria-label', trans.__('New profile name'));
        const addButton = add(
          addRow,
          'button',
          'jp-Dictation-profileAction',
          trans.__('Add')
        );
        addButton.type = 'button';
        const list = add(profilesBlock, 'div', 'jp-Dictation-profileList');
        list.setAttribute('role', 'group');
        list.setAttribute('aria-label', trans.__('Profiles'));

        // Asked before a row switch would drop unsaved edits (ACC-VOICE-131).
        const prompt = add(profilesBlock, 'div', 'jp-Dictation-profilePrompt');
        prompt.hidden = true;
        prompt.setAttribute('role', 'group');
        prompt.setAttribute('aria-label', trans.__('Unsaved changes'));
        const promptText = add(
          prompt,
          'span',
          'jp-Dictation-profilePromptText'
        );
        const discardButton = add(
          prompt,
          'button',
          'jp-Dictation-profileAction jp-Dictation-profileDiscard',
          trans.__('Discard changes')
        );
        discardButton.type = 'button';
        const keepButton = add(
          prompt,
          'button',
          'jp-Dictation-profileAction',
          trans.__('Keep editing')
        );
        keepButton.type = 'button';

        const editor = add(profilesBlock, 'div', 'jp-Dictation-profileEditor');
        const editorHead = add(editor, 'div', 'jp-Dictation-profileEditorHead');
        const caption = add(
          editorHead,
          'span',
          'jp-Dictation-profileCaption',
          trans.__('Editing ')
        );
        const captionName = add(caption, 'b', '');
        const dirty = add(
          editorHead,
          'span',
          'jp-Dictation-profileDirty',
          trans.__('Unsaved changes')
        );
        dirty.hidden = true;

        const sourceGroup = add(editor, 'div', 'jp-Dictation-profileGroup');
        add(
          sourceGroup,
          'span',
          'jp-Dictation-profileGroupLabel',
          trans.__('Source')
        );
        const sourceOptions = add(
          sourceGroup,
          'div',
          'jp-Dictation-profileSourceOptions'
        );
        sourceOptions.setAttribute('role', 'radiogroup');
        sourceOptions.setAttribute('aria-label', trans.__('Voice source'));
        const sources: HTMLInputElement[] = [];
        const sourceChoices: Array<[VoiceSource, string]> = [
          ['predefined', trans.__('Predefined voice')],
          ['clone', trans.__('Cloned clip')],
          ['describe', trans.__('Described voice')]
        ];
        for (const [value, label] of sourceChoices) {
          const option = add(
            sourceOptions,
            'label',
            'jp-Dictation-profileOption'
          );
          const input = add(option, 'input', '');
          input.type = 'radio';
          input.name = 'jp-dictation-profile-source';
          input.value = value;
          add(option, 'span', '', label);
          sources.push(input);
        }

        const presetField = add(
          sourceGroup,
          'div',
          'jp-Dictation-profileSourceField'
        );
        presetField.dataset.sourceField = 'predefined';
        const presetLabel = add(
          presetField,
          'label',
          'jp-Dictation-profileField',
          trans.__('Preset')
        );
        const preset = picker(presetLabel, 'Preset');
        for (const entry of PRESETS) {
          const label = displayName(entry.name);
          add(
            preset,
            'option',
            '',
            entry.description
              ? `${label} - ${entry.gender} - ${entry.description}`
              : label
          ).value = entry.name;
        }

        const clipField = add(
          sourceGroup,
          'div',
          'jp-Dictation-profileSourceField'
        );
        clipField.dataset.sourceField = 'clone';
        // One label style for Clip, Reference and Candidate (ACC-VOICE-169).
        const clipLine = add(
          clipField,
          'span',
          'jp-Dictation-profileField jp-Dictation-profileClipLine',
          trans.__('Clip')
        );
        const clipName = add(clipLine, 'b', 'jp-Dictation-voiceClipName');
        const referenceLabel = add(
          clipField,
          'label',
          'jp-Dictation-profileField',
          trans.__('Reference')
        );
        const reference = picker(referenceLabel, 'Reference');
        add(
          reference,
          'option',
          '',
          trans.__('Part at silence - 4-10 s')
        ).value = 'part';
        add(reference, 'option', '', trans.__('Full clip - slower')).value =
          'full';
        // A div, not a label: a label would pass a click on its text to square 1.
        const candidateField = add(
          clipField,
          'div',
          'jp-Dictation-profileField',
          trans.__('Candidate')
        );
        const candidateGroup = add(
          candidateField,
          'div',
          'jp-Dictation-voiceCandidates'
        );
        candidateGroup.setAttribute('role', 'group');
        candidateGroup.setAttribute(
          'aria-label',
          trans.__('Reference candidate')
        );
        const uploadButton = add(
          clipField,
          'button',
          'jp-Dictation-profileAction',
          trans.__('Upload clip')
        );
        uploadButton.type = 'button';
        const clipInput = add(clipField, 'input', 'jp-Dictation-voiceFile');
        clipInput.type = 'file';
        clipInput.accept = 'audio/*';
        add(
          clipField,
          'p',
          'jp-Dictation-voiceNote',
          trans.__('WAV or MP3, 4-10 s recommended, 30 s maximum.')
        );

        const describeField = add(
          sourceGroup,
          'div',
          'jp-Dictation-profileSourceField'
        );
        describeField.dataset.sourceField = 'describe';
        const describeLabel = add(
          describeField,
          'label',
          'jp-Dictation-profileField jp-Dictation-profileDescription',
          trans.__('Description')
        );
        const description = add(
          describeLabel,
          'textarea',
          'jp-Dictation-voiceTextarea'
        );
        description.rows = 2;
        description.setAttribute('aria-label', trans.__('Description'));
        add(
          describeField,
          'p',
          'jp-Dictation-voiceNote',
          trans.__('Picks the nearest library voice; it does not clone.')
        );
        const fields = [presetField, clipField, describeField];

        const soundGroup = add(editor, 'div', 'jp-Dictation-profileGroup');
        add(
          soundGroup,
          'span',
          'jp-Dictation-profileGroupLabel',
          trans.__('Sound')
        );
        const speedLabel = add(
          soundGroup,
          'label',
          'jp-Dictation-profileField',
          trans.__('Speed')
        );
        const speed = add(speedLabel, 'input', 'jp-Dictation-voiceSpeedInput');
        speed.type = 'number';
        speed.step = '0.1';
        speed.min = '0.5';
        speed.max = '2.0';
        speed.inputMode = 'decimal';
        speed.setAttribute('aria-label', trans.__('Speed'));
        add(speedLabel, 'span', 'jp-Dictation-voiceMuted', 'x');
        const pitchLabel = add(
          soundGroup,
          'label',
          'jp-Dictation-profileField',
          trans.__('Pitch')
        );
        const pitch = add(pitchLabel, 'input', 'jp-Dictation-voicePitchInput');
        pitch.type = 'number';
        pitch.step = '0.01';
        pitch.min = '0.5';
        pitch.max = '2.0';
        pitch.inputMode = 'decimal';
        pitch.setAttribute('aria-label', trans.__('Pitch'));
        add(pitchLabel, 'span', 'jp-Dictation-voiceMuted', 'x');
        const enhanceLabel = add(
          soundGroup,
          'label',
          'jp-Dictation-profileField jp-Dictation-voiceEnhance'
        );
        const enhance = add(enhanceLabel, 'input', '');
        enhance.type = 'checkbox';
        add(enhanceLabel, 'span', '', trans.__('Enable enhancer'));
        const normaliseLabel = add(
          soundGroup,
          'label',
          'jp-Dictation-profileField'
        );
        const normalise = add(normaliseLabel, 'input', '');
        normalise.type = 'checkbox';
        add(normaliseLabel, 'span', '', trans.__('Normalise'));
        // Shown for the cloned source only: the other sources have no reference clip.
        const refEnhanceLabel = add(
          soundGroup,
          'label',
          'jp-Dictation-profileField jp-Dictation-voiceRefEnhance'
        );
        const refEnhance = add(refEnhanceLabel, 'input', '');
        refEnhance.type = 'checkbox';
        add(
          refEnhanceLabel,
          'span',
          '',
          trans.__('Enhance reference clip (VoiceFixer)')
        );

        const editorActions = add(
          editor,
          'div',
          'jp-Dictation-profileEditorActions'
        );
        const saveButton = add(
          editorActions,
          'button',
          'jp-Dictation-profileSave',
          trans.__('Save')
        );
        saveButton.type = 'button';
        saveButton.disabled = true;

        const playback = add(
          body,
          'div',
          'jp-AudioSettings-row jp-Dictation-voiceWide'
        );
        add(playback, 'span', 'jp-AudioSettings-label', trans.__('Playback'));
        add(
          playback,
          'span',
          'jp-AudioSettings-value',
          trans.__('Audio extension player')
        );

        const textField = add(
          body,
          'div',
          'jp-Dictation-voiceField jp-Dictation-voiceWide'
        );
        add(
          textField,
          'span',
          'jp-AudioSettings-label',
          trans.__('Text to speak')
        );
        const text = add(textField, 'textarea', 'jp-Dictation-voiceTextarea');
        text.rows = 2;
        text.value = SAMPLE;
        text.setAttribute('aria-label', trans.__('Text to speak'));
        // The Play row is the textarea's next sibling, directly under it, right-aligned; the
        // line on its left names the profile Play speaks (ACC-VOICE-146).
        const playRow = add(textField, 'div', 'jp-Dictation-voicePlayRow');
        const selectedLine = add(
          playRow,
          'span',
          'jp-Dictation-voiceSelected jp-Dictation-voiceMuted'
        );
        const play = add(
          playRow,
          'button',
          'jp-Dictation-voicePlay',
          trans.__('Play')
        );
        play.type = 'button';

        // The licence gate inside the card; nothing downloads before Accept.
        const dialog = add(this.node, 'div', 'jp-Dictation-voiceDialog');
        dialog.hidden = true;
        add(dialog, 'div', 'jp-Dictation-voiceScrim');
        const dialogCard = add(dialog, 'div', 'jp-Dictation-voiceDialogCard');
        dialogCard.setAttribute('role', 'dialog');
        dialogCard.setAttribute('aria-modal', 'true');
        const head = add(
          dialogCard,
          'div',
          'jp-Dictation-voiceDialogHead',
          trans.__('Licence required')
        );
        head.id = 'jp-dictation-voice-licence';
        dialogCard.setAttribute('aria-labelledby', head.id);
        add(
          head,
          'span',
          'jp-Dictation-voiceChip',
          trans.__('weights not MIT or Apache')
        );
        const dialogModel = add(
          dialogCard,
          'div',
          'jp-Dictation-voiceDialogModel'
        );
        const codeRow = add(dialogCard, 'div', 'jp-Dictation-voiceLicence');
        add(codeRow, 'span', '', trans.__('Code'));
        const dialogCode = add(codeRow, 'span', 'jp-Dictation-voiceCode');
        const weightsRow = add(dialogCard, 'div', 'jp-Dictation-voiceLicence');
        add(weightsRow, 'span', '', trans.__('Weights'));
        add(weightsRow, 'span', 'jp-Dictation-voiceWeights', 'CC-BY-4.0');
        add(
          dialogCard,
          'p',
          'jp-Dictation-voiceNote',
          trans.__('The weights download once, only after you accept.')
        );
        const agreeLabel = add(dialogCard, 'label', 'jp-Dictation-voiceAgree');
        const agree = add(agreeLabel, 'input', '');
        agree.type = 'checkbox';
        add(agreeLabel, 'span', '', trans.__('I accept the weights licence'));
        const dialogButtons = add(
          dialogCard,
          'div',
          'jp-Dictation-voiceButtons'
        );
        const accept = add(
          dialogButtons,
          'button',
          'jp-Dictation-voicePlay',
          trans.__('Accept and download')
        );
        accept.type = 'button';
        accept.disabled = true;
        const cancel = add(
          dialogButtons,
          'button',
          'jp-Dictation-voiceCancel',
          trans.__('Cancel')
        );
        cancel.type = 'button';

        // The card's profile state: the rows, the selection, the saved defaults.
        let status = first;
        let savedDefaults = initialDefaults;
        const profiles = { ...savedProfiles };
        let selected: string | null = null;
        let busy = false;
        let clipId: string | null = null;
        let full = false;
        let candidate = 1;
        let knownCandidates: IClipCandidate[] = [];
        let clipPath = '';
        let saving: Promise<void> = Promise.resolve();

        const summaryOf = (config: IVoiceConfig) => {
          const label =
            config.source === 'predefined'
              ? `${trans.__('preset')} ${displayName(config.preset ?? DEFAULT_PRESET)}`
              : config.source === 'clone'
                ? trans.__('cloned clip')
                : config.source === 'describe'
                  ? trans.__('described voice')
                  : trans.__('no voice');
          const rate = Number(config.speed ?? 1);
          let summary = `${label} - ${rate.toFixed(1)}x - ${trans.__(
            'enhancer'
          )} ${config.enhance === false ? trans.__('off') : trans.__('on')}`;
          if (config.normalise === false) {
            summary += ` - ${trans.__('normalise off')}`;
          }
          if (config.source === 'clone' && config.ref_enhance === true) {
            summary += ` - ${trans.__('clip enhanced')}`;
          }
          return summary;
        };

        const sourceValue = () =>
          (sources.find(input => input.checked)?.value ??
            'predefined') as VoiceSource;

        // The clip's server path, its title the whole path (ACC-VOICE-168).
        const showClip = () => {
          clipName.textContent =
            clipPath ||
            (clipId ? trans.__('Saved clip') : trans.__('No clip chosen'));
          clipName.title = clipPath;
        };

        const showField = (source: string) => {
          for (const field of fields) {
            field.hidden = field.dataset.sourceField !== source;
          }
          refEnhanceLabel.hidden = source !== 'clone';
        };

        // One square per candidate (ACC-VOICE-137); Full clip disables them and marks none.
        // Only a processed clip's listed candidates show, with their label (ACC-VOICE-165).
        const renderCandidates = () => {
          candidateGroup.replaceChildren();
          candidateField.hidden = knownCandidates.length === 0;
          if (candidateField.hidden) {
            return;
          }
          const last = Math.max(
            candidate,
            ...knownCandidates.map(entry => entry.index),
            1
          );
          for (let index = 1; index <= last; index += 1) {
            const known = knownCandidates.find(entry => entry.index === index);
            const square = add(
              candidateGroup,
              'button',
              'jp-Dictation-profileAction jp-Dictation-voiceCandidate',
              String(index)
            );
            square.type = 'button';
            square.disabled = full;
            square.setAttribute(
              'aria-pressed',
              String(!full && index === candidate)
            );
            square.setAttribute(
              'aria-label',
              known?.start !== undefined && known.end !== undefined
                ? `${trans.__('Candidate')} ${index}, ${known.start.toFixed(
                    1
                  )}-${known.end.toFixed(1)} s`
                : `${trans.__('Candidate')} ${index}`
            );
            // Marked in place, not re-rendered, so the clicked square keeps its focus.
            square.onclick = () => {
              candidate = index;
              for (const other of Array.from(candidateGroup.children)) {
                other.setAttribute('aria-pressed', String(other === square));
              }
              syncDirty();
            };
          }
        };

        // The editor as the server would store it; null while incomplete.
        const editorConfig = (): IVoiceConfig | null => {
          const value = Number(speed.value);
          const ratio = Number(pitch.value);
          if (
            !Number.isFinite(value) ||
            value <= 0 ||
            !Number.isFinite(ratio) ||
            ratio <= 0
          ) {
            return null;
          }
          const config: IVoiceConfig = {
            source: sourceValue(),
            speed: value,
            pitch: ratio,
            enhance: enhance.checked,
            normalise: normalise.checked
          };
          if (config.source === 'predefined') {
            config.preset = preset.value || DEFAULT_PRESET;
          } else if (config.source === 'clone') {
            if (!clipId) {
              return null;
            }
            config.clip = clipId;
            config.ref_enhance = refEnhance.checked;
            if (full) {
              config.full = true;
            } else {
              config.candidate = candidate;
            }
          } else {
            const described = description.value.trim();
            if (!described) {
              return null;
            }
            config.description = described;
          }
          return config;
        };

        const sameData = (left: IVoiceConfig, right: IVoiceConfig) =>
          left.source === right.source &&
          (left.preset ?? '') === (right.preset ?? '') &&
          (left.clip ?? '') === (right.clip ?? '') &&
          (left.description ?? '') === (right.description ?? '') &&
          Number(left.speed) === Number(right.speed) &&
          Number(left.pitch ?? 1) === Number(right.pitch ?? 1) &&
          left.enhance === right.enhance &&
          (left.normalise !== false) === (right.normalise !== false) &&
          (left.ref_enhance === true) === (right.ref_enhance === true) &&
          (left.full === true) === (right.full === true) &&
          // A clip saved with no part differs from the editor's marked square (ACC-VOICE-150).
          left.candidate === right.candidate;

        // A missing clip marks Upload clip, never the whole clip block (ACC-VOICE-164).
        const markInvalid = (on: boolean) => {
          if (!on) {
            speed.removeAttribute('aria-invalid');
            pitch.removeAttribute('aria-invalid');
            description.removeAttribute('aria-invalid');
            uploadButton.removeAttribute('aria-invalid');
            return;
          }
          const source = sourceValue();
          for (const field of [speed, pitch]) {
            const factor = Number(field.value);
            if (!Number.isFinite(factor) || factor <= 0) {
              field.setAttribute('aria-invalid', 'true');
            } else {
              field.removeAttribute('aria-invalid');
            }
          }
          if (source === 'describe' && !description.value.trim()) {
            description.setAttribute('aria-invalid', 'true');
          } else {
            description.removeAttribute('aria-invalid');
          }
          if (source === 'clone' && !clipId) {
            uploadButton.setAttribute('aria-invalid', 'true');
          } else {
            uploadButton.removeAttribute('aria-invalid');
          }
        };

        const syncDirty = () => {
          // No profile to write to: New profile saves the editor (ACC-VOICE-132).
          saveButton.hidden = !selected;
          if (!selected) {
            dirty.hidden = true;
            saveButton.disabled = true;
            markInvalid(false);
            return;
          }
          const config = editorConfig();
          markInvalid(config === null);
          const changed =
            config === null || !sameData(config, profiles[selected]);
          dirty.hidden = !changed;
          saveButton.disabled = config === null || !changed;
        };

        const writeEditor = (saved: IVoiceConfig) => {
          // A profile with no voice yet opens on the preset field.
          const source = saved.source ?? 'predefined';
          for (const input of sources) {
            input.checked = input.value === source;
          }
          preset.value =
            saved.preset && PRESET_NAMES.has(saved.preset)
              ? saved.preset
              : DEFAULT_PRESET;
          // The clip just saved keeps the squares and the path its upload reported.
          if ((saved.clip ?? null) !== clipId) {
            knownCandidates = [];
            clipPath = '';
          }
          clipId = saved.clip ?? null;
          full = saved.full === true;
          candidate = saved.candidate ?? 1;
          showClip();
          reference.value = full ? 'full' : 'part';
          renderCandidates();
          // A stored clip's squares and path come from the server; a failed read shows none.
          const stored = clipId;
          if (stored && (knownCandidates.length === 0 || !clipPath)) {
            void api.storedClip(stored).then(
              answer => {
                if (!this.isDisposed && clipId === stored) {
                  knownCandidates = answer.candidates;
                  clipPath = answer.path;
                  renderCandidates();
                  showClip();
                }
              },
              () => undefined
            );
          }
          description.value = saved.description ?? '';
          const rate = Number(saved.speed ?? 1);
          speed.value = Number.isInteger(rate) ? rate.toFixed(1) : String(rate);
          const ratio = Number(saved.pitch ?? 1);
          pitch.value = Number.isInteger(ratio)
            ? ratio.toFixed(1)
            : String(ratio);
          enhance.checked = saved.enhance !== false;
          normalise.checked = saved.normalise !== false;
          refEnhance.checked = saved.ref_enhance === true;
          showField(source);
          syncDirty();
        };

        // The groups Play needs: the selected profile's, or the server default's without one.
        const required = (): VoiceGroup[] => {
          const config = selected ? profiles[selected] : savedDefaults;
          const groups: VoiceGroup[] = ['core'];
          if (config.enhance !== false) {
            groups.push('enhancer');
          }
          if (config.source === 'clone' && config.ref_enhance === true) {
            groups.push('refenhancer');
          }
          return groups;
        };

        const accepted = (next: IVoiceStatus, group: VoiceGroup) =>
          group === 'refenhancer'
            ? next.refenhancer_licence_accepted
            : next.licence_accepted;

        // An unconfigured profile cannot speak (ACC-VOICE-151).
        const blocked = () =>
          busy ||
          (selected !== null && profiles[selected].status === 'unconfigured') ||
          required().some(group => status[group].state === 'running');
        // aria-disabled, not disabled: a disabled button drops keyboard focus (ACC-VOICE-142).
        const refreshPlay = () => {
          play.setAttribute('aria-disabled', String(blocked()));
        };

        let armed: {
          name: string;
          button: HTMLButtonElement;
          at: number;
          timer: number;
        } | null = null;

        const disarm = () => {
          if (!armed) {
            return;
          }
          window.clearTimeout(armed.timer);
          armed.button.classList.remove('jp-mod-confirm');
          armed.button.textContent = trans.__('Delete');
          armed.button.setAttribute(
            'aria-label',
            `${trans.__('Delete profile')} ${armed.name}`
          );
          armed = null;
        };

        const markSelection = () => {
          for (const row of Array.from(list.children) as HTMLElement[]) {
            const name = row.dataset.profile;
            const on = name !== undefined && name === selected;
            row.classList.toggle('jp-mod-selected', on);
            row
              .querySelector('.jp-Dictation-profileSelect')
              ?.setAttribute('aria-pressed', String(on));
            const radio = row.querySelector<HTMLInputElement>(
              'input[type="radio"]'
            );
            if (radio) {
              radio.checked = name === savedDefaults.default_profile;
            }
          }
        };

        // The row switch the prompt holds until Discard changes or Keep editing.
        let pending: { run: () => void; trigger: HTMLElement } | null = null;

        const select = (name: string | null) => {
          selected = name && profiles[name] ? name : null;
          pending = null;
          prompt.hidden = true;
          disarm();
          markSelection();
          captionName.textContent = selected ?? trans.__('no profile');
          // CSS truncates a long name; the title keeps it whole.
          selectedLine.textContent = trans.__(
            'Selected profile: %1',
            selected ?? trans.__('none')
          );
          selectedLine.title = selectedLine.textContent;
          writeEditor(selected ? profiles[selected] : savedDefaults);
          refreshPlay();
        };

        // A clean editor switches at once; unsaved edits ask first (ACC-VOICE-131).
        const switchTo = (
          name: string,
          trigger: HTMLElement,
          then: () => void
        ) => {
          if (selected === name || dirty.hidden) {
            if (selected !== name) {
              select(name);
            }
            then();
            return;
          }
          pending = {
            run: () => {
              select(name);
              then();
            },
            trigger
          };
          promptText.textContent = `${trans.__('Unsaved changes to')} ${selected}.`;
          prompt.hidden = false;
          keepButton.focus();
        };

        const settle = (discard: boolean) => {
          const chosen = pending;
          pending = null;
          prompt.hidden = true;
          if (discard) {
            chosen?.run();
          } else {
            chosen?.trigger.focus();
          }
        };

        const buildRow = (name: string) => {
          const row = add(list, 'div', 'jp-Dictation-profileRow');
          row.dataset.profile = name;
          const head = add(row, 'div', 'jp-Dictation-profileHead');
          const choose = add(head, 'button', 'jp-Dictation-profileSelect');
          choose.type = 'button';
          choose.setAttribute('aria-pressed', 'false');
          add(choose, 'span', 'jp-Dictation-profileName', name);
          // The design system's state tag; the word carries the state, not the colour (ACC-VOICE-152).
          const unconfigured = profiles[name].status === 'unconfigured';
          const chip = add(
            choose,
            'span',
            'jp-Dictation-profileStatus',
            unconfigured ? trans.__('unconfigured') : trans.__('ready')
          );
          chip.dataset.status = unconfigured ? 'unconfigured' : 'ready';
          add(
            choose,
            'span',
            'jp-Dictation-profileSummary',
            summaryOf(profiles[name])
          );
          const actions = add(head, 'div', 'jp-Dictation-profileActions');
          const defaultLabel = add(
            actions,
            'label',
            'jp-Dictation-profileDefault'
          );
          const radio = add(defaultLabel, 'input', '');
          radio.type = 'radio';
          radio.name = 'jp-dictation-default-profile';
          radio.value = name;
          radio.checked = name === savedDefaults.default_profile;
          radio.setAttribute(
            'aria-label',
            `${trans.__('Default profile')} ${name}`
          );
          add(defaultLabel, 'span', '', trans.__('Default'));
          const edit = add(
            actions,
            'button',
            'jp-Dictation-profileAction',
            trans.__('Edit')
          );
          edit.type = 'button';
          edit.setAttribute(
            'aria-label',
            `${trans.__('Edit profile')} ${name}`
          );
          const remove = add(
            actions,
            'button',
            'jp-Dictation-profileAction jp-Dictation-profileDelete',
            trans.__('Delete')
          );
          remove.type = 'button';
          remove.setAttribute(
            'aria-label',
            `${trans.__('Delete profile')} ${name}`
          );
          choose.onclick = () => switchTo(name, choose, () => choose.focus());
          edit.onclick = () => switchTo(name, edit, () => sources[0].focus());
          remove.onclick = event => twoStep(name, remove, event);
          radio.onchange = () => {
            disarm();
            setDefault(name);
          };
          return row;
        };

        const render = () => {
          disarm();
          list.replaceChildren();
          for (const name of Object.keys(profiles)) {
            buildRow(name);
          }
          const count = Object.keys(profiles).length;
          counter.textContent = String(count);
          profilesNote.textContent = count
            ? trans.__('Requests without a profile use the default.')
            : trans.__('Set the voice, then save it with New profile.');
          markSelection();
        };

        const chooseButton = (name: string) => {
          const target = Array.from(list.children).find(
            child => (child as HTMLElement).dataset.profile === name
          );
          return (
            target?.querySelector<HTMLButtonElement>(
              '.jp-Dictation-profileSelect'
            ) ?? null
          );
        };

        const notifyInvalid = () => {
          const source = sourceValue();
          Notification.error(
            source === 'clone'
              ? trans.__('Choose a clip first.')
              : source === 'describe'
                ? trans.__('Describe the voice first.')
                : trans.__('The speed and the pitch must be positive numbers.')
          );
        };

        const saveEditor = async () => {
          if (!selected) {
            return;
          }
          const name = selected;
          const config = editorConfig();
          if (!config) {
            return;
          }
          try {
            await api.saveProfile(name, config);
          } catch (reason) {
            Notification.error(message(reason));
            return;
          }
          if (this.isDisposed) {
            return;
          }
          profiles[name] = config;
          if (selected === name) {
            select(name);
          }
          render();
          if (selected) {
            chooseButton(selected)?.focus();
          }
        };

        const setDefault = (name: string) => {
          saving = saving.then(async () => {
            try {
              const config = await api.save({
                ...savedDefaults,
                default_profile: name
              });
              if (this.isDisposed) {
                return;
              }
              savedDefaults = config;
            } catch (reason) {
              Notification.error(message(reason));
            }
            if (!this.isDisposed) {
              markSelection();
            }
          });
        };

        const newProfile = async () => {
          const name = nameInput.value.trim();
          if (!name) {
            nameInput.focus();
            return;
          }
          const config = editorConfig();
          if (!config) {
            notifyInvalid();
            return;
          }
          try {
            await api.saveProfile(name, config);
          } catch (reason) {
            Notification.error(message(reason));
            return;
          }
          try {
            savedDefaults = await api.defaults();
          } catch {
            // The profile is saved; a failed defaults refresh only skips the radio mark.
          }
          if (this.isDisposed) {
            return;
          }
          profiles[name] = config;
          nameInput.value = '';
          addRow.hidden = true;
          render();
          select(name);
          chooseButton(name)?.focus();
        };

        const deleteProfile = async (name: string) => {
          try {
            await api.deleteProfile(name);
          } catch (reason) {
            Notification.error(message(reason));
            return;
          }
          try {
            // A deleted default passes to the next profile on the server (ACC-VOICE-166).
            savedDefaults = await api.defaults();
          } catch {
            // The profile is deleted; a failed defaults refresh only skips the radio mark.
          }
          if (this.isDisposed) {
            return;
          }
          delete profiles[name];
          if (selected === name) {
            const preferred = savedDefaults.default_profile;
            const next =
              preferred && profiles[preferred]
                ? preferred
                : (Object.keys(profiles)[0] ?? null);
            select(next);
          }
          render();
          if (selected) {
            chooseButton(selected)?.focus();
          } else {
            newButton.focus();
          }
          refreshPlay();
        };

        const twoStep = (
          name: string,
          button: HTMLButtonElement,
          event: MouseEvent
        ) => {
          if (!armed || armed.name !== name) {
            disarm();
            button.classList.add('jp-mod-confirm');
            button.textContent = trans.__('Confirm');
            button.setAttribute(
              'aria-label',
              `${trans.__('Confirm deleting profile')} ${name}`
            );
            armed = {
              name,
              button,
              at: event.timeStamp,
              timer: window.setTimeout(disarm, ARMED)
            };
            return;
          }
          // A double-click's second click arms and confirms within the same gesture.
          if (event.detail > 1 && event.timeStamp - armed.at < DOUBLE_CLICK) {
            return;
          }
          disarm();
          void deleteProfile(name);
        };

        const showCandidates = (entries: IClipCandidate[]) => {
          knownCandidates = entries;
          renderCandidates();
        };

        const upload = async (chosen: File) => {
          const owner = selected;
          clipName.textContent = chosen.name;
          clipName.title = '';
          // No squares while the upload runs, nor after it fails (ACC-VOICE-165).
          showCandidates([]);
          try {
            const answer = await api.clip(chosen);
            if (this.isDisposed || selected !== owner) {
              return;
            }
            clipId = answer.clip_id;
            clipPath = answer.path;
            if (answer.candidates.length === 0) {
              // full.wav always exists when no silence-bounded part was found.
              full = true;
              reference.value = 'full';
              candidate = 1;
            } else {
              // A later clip with parts must not keep the earlier clip's full-clip choice.
              full = false;
              reference.value = 'part';
              candidate = 1;
            }
            showClip();
            showCandidates(answer.candidates);
            syncDirty();
          } catch (reason) {
            Notification.error(message(reason));
            showClip();
          }
        };

        const downloading = (next: IVoiceStatus) =>
          GROUPS.some(group => next[group].state === 'running');

        // Each group downloads on its own; its row shows its own bytes and its own failure
        // (ACC-VOICE-148, ACC-VOICE-149).
        const apply = (next: IVoiceStatus) => {
          const previous = status;
          status = next;
          for (const group of GROUPS) {
            const row = rows[group];
            const entry = next[group];
            row.facts.textContent = `${LICENCE} - ${megabytes(entry.total)}`;
            const running = entry.state === 'running';
            if (running) {
              const percent = entry.total
                ? Math.floor((100 * entry.done) / entry.total)
                : 0;
              row.state.textContent = `${megabytes(entry.done)} / ${megabytes(
                entry.total
              )} - ${percent}%`;
              row.track.hidden = false;
              row.fill.style.width = `${percent}%`;
            } else {
              row.state.textContent = STATE[entry.state] ?? entry.state;
              row.track.hidden = true;
              row.fill.style.width = '0';
            }
            // A downloaded row offers Reset, as the Transcription card does (ACC-VOICE-140).
            const there = entry.usable;
            row.action.textContent = there
              ? trans.__('Reset')
              : trans.__('Download');
            row.action.setAttribute(
              'aria-label',
              `${row.action.textContent} ${MODELS[group].name}`
            );
            row.action.classList.toggle('jp-mod-danger', there);
            // Download waits only for its own group (ACC-VOICE-147); Reset for every download,
            // as the server does (ACC-VOICE-140).
            row.action.disabled = there ? downloading(next) : running;
            if (
              entry.state === 'failed' &&
              entry.error &&
              previous[group].state !== 'failed'
            ) {
              Notification.error(
                trans.__(
                  'The %1 download failed: %2',
                  MODELS[group].name,
                  entry.error
                )
              );
            }
          }
          refreshPlay();
        };

        const stopPolling = () => {
          if (this._timer) {
            window.clearInterval(this._timer);
            this._timer = 0;
          }
        };
        const poll = async () => {
          try {
            const next = await api.status();
            if (this.isDisposed) {
              return;
            }
            apply(next);
            if (!downloading(next)) {
              stopPolling();
            }
          } catch (reason) {
            stopPolling();
            Notification.error(message(reason));
          }
        };
        const startPolling = () => {
          if (!this._timer) {
            this._timer = window.setInterval(() => void poll(), POLL);
          }
        };

        const configure = async (group: VoiceGroup, acceptLicence: boolean) => {
          rows[group].action.disabled = true;
          try {
            const next = await api.configure(group, acceptLicence);
            if (this.isDisposed) {
              return;
            }
            apply(next);
            startPolling();
          } catch (reason) {
            if (!this.isDisposed) {
              apply(status);
              Notification.error(message(reason));
            }
          }
        };

        // The server keeps the licence acceptance and refuses while a download or speech runs.
        const reset = async (group: VoiceGroup) => {
          try {
            await api.reset(group);
            const next = await api.status();
            if (!this.isDisposed) {
              apply(next);
            }
          } catch (reason) {
            if (!this.isDisposed) {
              apply(status);
              Notification.error(message(reason));
            }
          }
        };

        let asked: VoiceGroup = 'core';
        let returnFocus: HTMLButtonElement | null = null;
        const close = () => {
          dialog.hidden = true;
          if (returnFocus?.isConnected && !returnFocus.disabled) {
            returnFocus.focus();
          } else {
            this.node.focus();
          }
          returnFocus = null;
        };
        const ask = (group: VoiceGroup, trigger: HTMLButtonElement) => {
          asked = group;
          dialogModel.textContent = `${MODELS[group].name} by ${MODELS[group].author}`;
          dialogCode.textContent = MODELS[group].code;
          agree.checked = false;
          accept.disabled = true;
          returnFocus = trigger;
          dialog.hidden = false;
          agree.focus();
        };
        // On the document, not the dialog: a click on the dialog's non-focusable text drops
        // focus to the body, and the card stays attached while its dock tab is hidden.
        const onKeydown = (event: KeyboardEvent) => {
          if (dialog.hidden || !this.isVisible) {
            return;
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            close();
          } else if (event.key === 'Tab') {
            const focusable = Array.from(
              dialogCard.querySelectorAll<HTMLElement>('button, input')
            ).filter(control => !(control as HTMLButtonElement).disabled);
            if (focusable.length === 0) {
              return;
            }
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (!dialogCard.contains(document.activeElement)) {
              event.preventDefault();
              (event.shiftKey ? last : first).focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first.focus();
            } else if (event.shiftKey && document.activeElement === first) {
              event.preventDefault();
              last.focus();
            }
          }
        };
        document.addEventListener('keydown', onKeydown, true);
        this.disposed.connect(() =>
          document.removeEventListener('keydown', onKeydown, true)
        );
        // Download opens the same gate as Play when the licence is not accepted yet.
        const download = (group: VoiceGroup) => {
          if (status[group].usable || status[group].state === 'running') {
            return;
          }
          if (accepted(status, group)) {
            void configure(group, false);
          } else {
            ask(group, rows[group].action);
          }
        };

        const playText = async () => {
          if (blocked()) {
            return;
          }
          const name = selected;
          const groups = required();
          busy = true;
          refreshPlay();
          try {
            const next = await api.status();
            if (this.isDisposed) {
              return;
            }
            apply(next);
            // The server refuses reference enhancement without VoiceFixer's own acceptance too.
            const missing = groups.find(
              group =>
                !next[group].usable ||
                (group === 'refenhancer' && !accepted(next, group))
            );
            if (missing) {
              if (accepted(next, missing)) {
                void configure(missing, false);
              } else {
                ask(missing, play);
              }
              return;
            }
            // Play speaks the selected profile, whatever the editor holds unsaved; without a
            // profile the server speaks its default.
            await api.speak(text.value, name ?? undefined);
          } catch (reason) {
            Notification.error(message(reason));
          } finally {
            busy = false;
            if (!this.isDisposed) {
              refreshPlay();
            }
          }
        };

        sources.forEach(input => {
          input.onchange = () => {
            showField(input.value);
            syncDirty();
          };
        });
        preset.onchange = () => syncDirty();
        reference.onchange = () => {
          full = reference.value === 'full';
          renderCandidates();
          syncDirty();
        };
        description.oninput = () => syncDirty();
        speed.oninput = () => syncDirty();
        pitch.oninput = () => syncDirty();
        enhance.onchange = () => syncDirty();
        normalise.onchange = () => syncDirty();
        refEnhance.onchange = () => syncDirty();
        discardButton.onclick = () => settle(true);
        keepButton.onclick = () => settle(false);
        saveButton.onclick = () => void saveEditor();
        newButton.onclick = () => {
          addRow.hidden = false;
          nameInput.value = '';
          nameInput.focus();
        };
        addButton.onclick = () => void newProfile();
        nameInput.onkeydown = event => {
          if (event.key === 'Enter') {
            event.preventDefault();
            void newProfile();
          }
        };
        uploadButton.onclick = () => clipInput.click();
        clipInput.onchange = () => {
          const chosen = clipInput.files?.[0];
          // Clearing the value makes choosing the same file fire change again.
          clipInput.value = '';
          if (chosen) {
            void upload(chosen);
          }
        };
        agree.onchange = () => {
          accept.disabled = !agree.checked;
        };
        accept.onclick = () => {
          // configure disables the row synchronously, so close() takes the card fallback.
          void configure(asked, true);
          close();
        };
        cancel.onclick = close;
        for (const group of GROUPS) {
          rows[group].action.onclick = event => {
            // The second click of a double-click would land on the Download a Reset turned into.
            if (event.detail > 1) {
              return;
            }
            if (status[group].usable) {
              void reset(group);
            } else {
              download(group);
            }
          };
        }
        play.onclick = () => void playText();

        apply(first);
        const savedDefault = savedDefaults.default_profile;
        const preferred: string | null =
          savedDefault && profiles[savedDefault]
            ? savedDefault
            : (Object.keys(profiles)[0] ?? null);
        render();
        select(preferred);
        if (downloading(first)) {
          startPolling();
        }
      })
      .catch((reason: Error) => {
        add(this.node, 'div', 'jp-AudioSettings-row', reason.message);
      });
  }

  dispose(): void {
    if (this._timer) {
      window.clearInterval(this._timer);
      this._timer = 0;
    }
    super.dispose();
  }

  private _timer = 0;
}
