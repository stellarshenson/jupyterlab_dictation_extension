/**
 * The Voice generation card dictation adds to the settings panel of jupyterlab_audio_extension.
 */

import { Dialog, Notification, showDialog } from '@jupyterlab/apputils';

import { URLExt } from '@jupyterlab/coreutils';

import { ServerConnection } from '@jupyterlab/services';

import type { TranslationBundle } from '@jupyterlab/translation';

import { caretDownEmptyIcon, deleteIcon } from '@jupyterlab/ui-components';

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
    { name: 'anna', gender: 'female', description: 'female' },
    { name: 'alba', gender: 'female', description: 'female' },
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
const SAMPLE = 'This is a sample of the selected voice.';

/** The most words a profile's style hint holds (ACC-VOICE-195). */
const STYLE_WORDS = 100;

/** Milliseconds between status polls while a download runs. */
const POLL = 500;

/** Milliseconds a Delete stays armed before it disarms itself again. */
const ARMED = 5000;

/** The double-click guard: a second click this soon after arming does not delete. */
const DOUBLE_CLICK = 600;

/** The weights licence every voice group carries. */
const LICENCE = 'CC BY 4.0 weights';

/** The fixed facts the rows and the licence dialog show per group. */
const MODELS: Record<
  VoiceGroup,
  { name: string; author: string; code: string; needed?: string }
> = {
  core: {
    name: 'VelvetVoice small',
    author: 'Yatharth Sharma',
    code: 'Apache-2.0'
  },
  enhancer: {
    name: 'LavaSR enhancer',
    author: 'Yatharth Sharma (LavaSR v2)',
    code: 'Apache-2.0',
    needed: 'Enable enhancer'
  },
  refenhancer: {
    name: 'VoiceFixer reference enhancer',
    author: 'Haohe Liu',
    code: 'MIT',
    needed: 'Enhance reference clip'
  }
};

/**
 * The body of the licence gate (ACC-VOICE-188): on attach it checks the required acceptance
 * tick, so the dialog's Accept starts disabled until the tick is set (ACC-VOICE-109).
 */
class LicenceBody extends Widget {
  tick!: HTMLInputElement;

  onAfterAttach(): void {
    // The Dialog adds its input listener after its children attach; the microtask reaches it.
    queueMicrotask(() =>
      this.tick.dispatchEvent(new Event('input', { bubbles: true }))
    );
  }
}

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

/** A saved profile's voice preparation since the server started (ACC-VOICE-173). */
export interface IVoicePreparation {
  state: 'preparing' | 'ready' | 'failed';
  /** The step that runs while preparing. */
  step: string | null;
  error: string | null;
}

/** The voice status GET voice/status answers under "voice". */
export interface IVoiceStatus {
  /** Each profile saved since the server started; a profile with no entry counts as ready. */
  preparation?: Record<string, IVoicePreparation>;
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
  /** The style the speech is phrased in (ACC-VOICE-195); absent when no style. */
  style?: string;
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
  renameProfile: (name: string, newName: string) => Promise<IVoiceConfig>;
  configure: (group: VoiceGroup, accept: boolean) => Promise<IVoiceStatus>;
  reset: (group: VoiceGroup) => Promise<void>;
  speak: (
    text: string,
    profile?: string,
    voice?: IVoiceConfig
  ) => Promise<unknown>;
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
    renameProfile: (name, newName) =>
      call<IVoiceConfig>(`profiles/${encodeURIComponent(name)}`, 'PUT', {
        name: newName
      }),
    configure: (group, accept) =>
      call<IVoiceStatus>('configure', 'POST', {
        model: group,
        accept_licence: accept
      }),
    reset: group => call<void>(`models/${group}`, 'DELETE'),
    // The editor's voice travels as inline fields the server merges over the profile, so
    // Play never writes saved state (ACC-VOICE-178); description reaches it as describe.
    speak: (text, profile, voice) => {
      const body: Record<string, unknown> = { text };
      if (profile) {
        body.profile = profile;
      }
      if (voice) {
        body.speed = voice.speed;
        body.pitch = voice.pitch ?? 1;
        body.enhance = voice.enhance;
        body.normalise = voice.normalise;
        // The request's style hint is metadata for the assistant, never a speech model input
        // (ACC-VOICE-196).
        if (voice.style) {
          body.style = voice.style;
        }
        if (voice.source === 'predefined') {
          body.preset = voice.preset;
        } else if (voice.source === 'clone') {
          body.clip = voice.clip;
          body.ref_enhance = voice.ref_enhance === true;
          if (voice.full) {
            body.full = true;
          } else {
            body.candidate = voice.candidate;
          }
        } else if (voice.source === 'describe') {
          body.describe = voice.description;
        }
      }
      return call<unknown>('speak', 'POST', body);
    },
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

/** The design system's inline spinner: a 14 px ring beside the words of what runs, in one live region. */
interface ISpinner {
  /** The ring and the words; failed shows the words alone as an error; null hides both. */
  show: (words: string | null, failed?: boolean) => void;
}

const spinner = (parent: HTMLElement): ISpinner => {
  const node = add(parent, 'span', 'jp-Dictation-spinner');
  node.setAttribute('role', 'status');
  const ring = add(node, 'span', 'jp-Dictation-spinnerRing');
  ring.setAttribute('aria-hidden', 'true');
  const words = add(node, 'span', 'jp-Dictation-spinnerText');
  node.hidden = true;
  return {
    show: (text, failed = false) => {
      node.hidden = text === null;
      ring.hidden = failed;
      node.classList.toggle('jp-mod-error', failed);
      words.textContent = text ?? '';
    }
  };
};

/**
 * The Voice generation card of the audio settings panel. Three model rows with their licence,
 * reported size, state and Download, or Reset once downloaded (ACC-VOICE-103, ACC-VOICE-110,
 * ACC-VOICE-122, ACC-VOICE-140); the saved
 * profiles as rows above one editor bound to the selected row (ACC-VOICE-124, ACC-VOICE-126),
 * each row with its ready or unconfigured status chip (ACC-VOICE-152) and, after a save, a spinner with
 * the step of its voice preparation or the error it failed with (ACC-VOICE-174),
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
          // State, progress bar and Download wrap as one unit, so a wrapped row keeps them
          // together at the right. The bar follows the numbers and precedes the action, so
          // its left edge stays fixed from the row's right and parallel bars start at the
          // same x on every row (ACC-VOICE-192).
          const end = add(line, 'span', 'jp-Dictation-voiceModelEnd');
          const state = add(end, 'span', 'jp-Dictation-voiceModelState');
          const track = add(end, 'span', 'jp-Dictation-voiceTrack');
          track.setAttribute('role', 'progressbar');
          track.setAttribute(
            'aria-label',
            trans.__('%1 download', MODELS[group].name)
          );
          track.setAttribute('aria-valuemin', '0');
          track.setAttribute('aria-valuemax', '100');
          const fill = add(track, 'span', 'jp-Dictation-voiceFill');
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
        const renameButton = add(
          editorHead,
          'button',
          'jp-Dictation-profileAction jp-Dictation-profileRename',
          trans.__('Rename')
        );
        renameButton.type = 'button';

        const renameRow = add(editor, 'div', 'jp-Dictation-profileRenameRow');
        renameRow.hidden = true;
        const renameInput = add(
          renameRow,
          'input',
          'jp-Dictation-profileRenameInput'
        );
        renameInput.type = 'text';
        renameInput.setAttribute('aria-label', trans.__('Rename profile to'));
        const renameConfirm = add(
          renameRow,
          'button',
          'jp-Dictation-profileAction jp-Dictation-profileRenameConfirm',
          trans.__('Rename')
        );
        renameConfirm.type = 'button';
        const renameCancel = add(
          renameRow,
          'button',
          'jp-Dictation-profileAction jp-Dictation-profileRenameCancel',
          trans.__('Cancel')
        );
        renameCancel.type = 'button';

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
        const partOption = add(
          reference,
          'option',
          '',
          trans.__('Part at silence - 4-10 s')
        );
        partOption.value = 'part';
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
        // The Candidate line says what runs or why it cannot (ACC-VOICE-175, DEF-VOICE-36).
        const candidateSpinner = spinner(candidateField);
        const candidateNote = add(
          candidateField,
          'span',
          'jp-Dictation-spinnerText jp-Dictation-voiceProblem'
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
          trans.__('4-10 s parts; Full clip cut to fit the model.')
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

        // The style hint travels to the assistant, never to the speech model (ACC-VOICE-195).
        const styleGroup = add(editor, 'div', 'jp-Dictation-profileGroup');
        add(
          styleGroup,
          'span',
          'jp-Dictation-profileGroupLabel',
          trans.__('Style')
        );
        const styleLabel = add(
          styleGroup,
          'label',
          'jp-Dictation-profileField jp-Dictation-profileDescription',
          trans.__('Style hint')
        );
        const style = add(styleLabel, 'textarea', 'jp-Dictation-voiceTextarea');
        style.rows = 2;
        style.setAttribute('aria-label', trans.__('Style hint'));
        // The hint guides the agent that speaks; the speech model never reads it
        // (ACC-VOICE-196).
        add(
          styleLabel,
          'span',
          'jp-Dictation-voiceNote jp-Dictation-styleNote',
          trans.__(
            'The hint only instructs the agent; it is not used to generate the speech.'
          )
        );
        const styleCount = add(
          styleLabel,
          'span',
          'jp-Dictation-voiceMuted jp-Dictation-styleCount'
        );
        // The style the speak request names for the selected profile, neutral when the hint is
        // empty (ACC-VOICE-196).
        const styleApplied = add(
          styleLabel,
          'span',
          'jp-Dictation-voiceMuted jp-Dictation-styleApplied'
        );
        const markStyle = () => {
          styleApplied.textContent = trans.__(
            'Recommended style: %1',
            style.value.trim() || trans.__('neutral')
          );
        };

        const editorActions = add(
          editor,
          'div',
          'jp-Dictation-profileEditorActions'
        );
        const saveButton = add(
          editorActions,
          'button',
          'jp-Dictation-profileAction jp-Dictation-profileSave',
          trans.__('Save')
        );
        saveButton.type = 'button';
        saveButton.disabled = true;
        // A failure of the card shows here, under the Save row, as well as in the notification
        // centre, whose toast this JupyterLab build does not render (DEF-VOICE-37).
        const failure = add(editor, 'div', 'jp-Dictation-voiceFailure');
        failure.hidden = true;
        failure.setAttribute('role', 'alert');
        const fail = (reason: unknown) => {
          failure.textContent = message(reason);
          failure.hidden = false;
          Notification.error(message(reason));
        };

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
        // An emptied field returns to the standard line when the focus leaves it (ACC-VOICE-176).
        text.addEventListener('blur', () => {
          if (!text.value.trim()) {
            text.value = SAMPLE;
          }
        });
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

        // The card's profile state: the rows, the selection, the saved defaults.
        let status = first;
        let savedDefaults = initialDefaults;
        let profiles = { ...savedProfiles };
        let selected: string | null = null;
        let busy = false;
        let clipId: string | null = null;
        let full = false;
        let candidate = 1;
        let knownCandidates: IClipCandidate[] = [];
        let splitting = false; // an uploaded clip is being split
        let noParts = false; // the clip was split and has no part
        let clipPath = '';
        let saving: Promise<void> = Promise.resolve();
        const spinners = new Map<string, ISpinner>();
        const pendingSaves = new Set<string>();
        let renaming = false; // a rename request is in flight
        const uploads = new Set<{ name: string | null }>();

        // The Play waiting for its model groups: it speaks when the last one is ready
        // (ACC-VOICE-180). started and prompted keep one Play from repeating a download or a
        // licence dialog; both hold until that Play ends or the selection changes.
        let queued: {
          text: string;
          profile?: string;
          voice: IVoiceConfig;
        } | null = null;
        const started = new Set<VoiceGroup>();
        const prompted = new Set<string>();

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
          let summary = `${label} - ${rate.toFixed(1)}x`;
          // The pitch shows only when it changes the voice, as the other flags do (ACC-VOICE-182).
          const pitch = Number(config.pitch ?? 1);
          if (pitch !== 1) {
            summary += ` - ${trans.__('pitch')} ${pitch}`;
          }
          summary += ` - ${trans.__('enhancer')} ${
            config.enhance === false ? trans.__('off') : trans.__('on')
          }`;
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
        // While an upload is split for Part at silence the line shows the spinner, and a clip
        // with no part says so instead of offering a part that does not exist (ACC-VOICE-175,
        // DEF-VOICE-36).
        const renderCandidates = () => {
          candidateGroup.replaceChildren();
          const finding = splitting && reference.value === 'part';
          candidateSpinner.show(
            finding ? trans.__('Finding parts at silence') : null
          );
          candidateNote.textContent = noParts
            ? trans.__('No part found at silence; using the full clip.')
            : '';
          candidateNote.hidden = !noParts;
          partOption.disabled = noParts;
          candidateField.hidden =
            !finding && !noParts && knownCandidates.length === 0;
          if (candidateField.hidden || finding || noParts) {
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
            const label =
              known?.start !== undefined && known.end !== undefined
                ? `${trans.__('Candidate')} ${index}, ${known.start.toFixed(
                    1
                  )}-${known.end.toFixed(1)} s`
                : `${trans.__('Candidate')} ${index}`;
            square.setAttribute('aria-label', label);
            // The same text on hover (ACC-VOICE-190).
            square.title = label;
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
          const hint = style.value.trim();
          if (hint) {
            config.style = hint;
          }
          return config;
        };

        const sameData = (left: IVoiceConfig, right: IVoiceConfig) =>
          left.source === right.source &&
          (left.preset ?? '') === (right.preset ?? '') &&
          (left.clip ?? '') === (right.clip ?? '') &&
          (left.description ?? '') === (right.description ?? '') &&
          (left.style ?? '') === (right.style ?? '') &&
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

        const styleWords = () =>
          style.value.trim() ? style.value.trim().split(/\s+/).length : 0;

        const syncDirty = () => {
          // The zero-profile empty state has no profile to write to: New profile saves the editor (ACC-VOICE-132).
          saveButton.hidden = !selected;
          // The head Rename opener hides while the rename row holds its own Rename.
          renameButton.hidden = !selected || !renameRow.hidden;
          const words = styleWords();
          styleCount.textContent = trans.__(
            '%1 / %2 words',
            words,
            STYLE_WORDS
          );
          if (words > STYLE_WORDS) {
            style.setAttribute('aria-invalid', 'true');
          } else {
            style.removeAttribute('aria-invalid');
          }
          if (!selected && Object.keys(profiles).length === 0) {
            dirty.hidden = true;
            saveButton.disabled = true;
            markInvalid(false);
            refreshPlay();
            return;
          }
          const config = editorConfig();
          markInvalid(config === null);
          const baseline = selected ? profiles[selected] : savedDefaults;
          const changed = config === null || !sameData(config, baseline);
          dirty.hidden = !changed;
          for (const row of Array.from(list.children) as HTMLElement[]) {
            const mark = row.querySelector<HTMLElement>(
              '.jp-Dictation-profileUnsaved'
            );
            if (mark) {
              mark.hidden = !changed || row.dataset.profile !== selected;
            }
          }
          // A hint over the cap blocks the Save the server would refuse (ACC-VOICE-195).
          saveButton.disabled =
            !selected || config === null || !changed || words > STYLE_WORDS;
          // An edit changes the voice Play would speak, and with it the gate.
          refreshPlay();
        };

        const writeEditor = (saved: IVoiceConfig) => {
          splitting = false;
          noParts = false;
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
                  noParts = knownCandidates.length === 0;
                  if (noParts && !full) {
                    // The clip has no part, so the whole clip is the reference that exists.
                    full = true;
                    reference.value = 'full';
                    candidate = 1;
                    syncDirty();
                  }
                  renderCandidates();
                  showClip();
                }
              },
              () => undefined
            );
          }
          description.value = saved.description ?? '';
          style.value = saved.style ?? '';
          markStyle();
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

        // The voice Play speaks: the editor's settings, saved or not (ACC-VOICE-178); a profile
        // whose editor voice is incomplete falls back to its saved voice.
        const spokenVoice = (): IVoiceConfig =>
          editorConfig() ?? (selected ? profiles[selected] : savedDefaults);

        // The groups that voice needs: its own flags, not the saved profile's.
        const required = (config: IVoiceConfig): VoiceGroup[] => {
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

        const preparing = (next: IVoiceStatus, name?: string) =>
          Object.entries(next.preparation ?? {}).some(
            ([entry, state]) =>
              (name === undefined || entry === name) &&
              state.state === 'preparing'
          );

        // Why Play is disabled, or null while it can speak (ACC-VOICE-181). An unconfigured
        // profile cannot speak (ACC-VOICE-151); a saved profile's preparation blocks only the
        // voice it prepares, so unsaved edits play at once (ACC-VOICE-174).
        const playReason = (): string | null => {
          if (
            selected !== null &&
            profiles[selected].status === 'unconfigured'
          ) {
            return trans.__('unconfigured');
          }
          if (busy) {
            return trans.__('generating speech');
          }
          if (
            selected !== null &&
            dirty.hidden &&
            preparing(status, selected)
          ) {
            return trans.__('preparing');
          }
          const running = required(spokenVoice()).find(
            group => status[group].state === 'running'
          );
          return running
            ? trans.__('downloading %1', MODELS[running].name)
            : null;
        };

        const blocked = () => playReason() !== null;

        // aria-disabled, not disabled: a disabled button drops keyboard focus (ACC-VOICE-142).
        // The Selected profile line carries the reason after the name while Play is disabled.
        const refreshPlay = () => {
          const reason = playReason();
          play.setAttribute('aria-disabled', String(reason !== null));
          selectedLine.textContent = `${trans.__(
            'Selected profile: %1',
            selected ?? trans.__('none')
          )}${reason ? ` - ${reason}` : ''}`;
          selectedLine.title = selectedLine.textContent;
        };

        let armed: {
          name: string;
          button: HTMLButtonElement;
          at: number;
          timer: number;
        } | null = null;

        // A row's Delete is the stock delete glyph; arming swaps it for the word Confirm
        // (ACC-VOICE-213).
        const deleteGlyph = (button: HTMLButtonElement) => {
          deleteIcon.element({ container: button });
        };

        const disarm = () => {
          if (!armed) {
            return;
          }
          window.clearTimeout(armed.timer);
          armed.button.classList.remove('jp-mod-confirm');
          deleteGlyph(armed.button);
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
          if (selected) {
            addRow.hidden = true;
          }
          pending = null;
          // A change of selection ends any Play that waited for its downloads.
          queued = null;
          started.clear();
          prompted.clear();
          prompt.hidden = true;
          renameRow.hidden = true;
          failure.hidden = true;
          disarm();
          markSelection();
          captionName.textContent = selected ?? trans.__('new voice');
          // CSS truncates a long name; the title keeps it whole.
          writeEditor(selected ? profiles[selected] : savedDefaults);
          refreshPlay();
        };

        // A clean editor switches at once; unsaved edits ask first (ACC-VOICE-131).
        const switchTo = (
          name: string | null,
          trigger: HTMLElement,
          then: () => void
        ) => {
          if ((selected === name && name !== null) || dirty.hidden) {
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
          promptText.textContent = `${trans.__('Unsaved changes to')} ${selected ?? trans.__('new voice')}.`;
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
          const unconfigured = profiles[name].status === 'unconfigured';
          add(choose, 'span', 'jp-Dictation-profileName', name);
          add(
            choose,
            'span',
            'jp-Dictation-profileSummary',
            summaryOf(profiles[name])
          );
          // The selected row shows the editor's unsaved state (ACC-VOICE-217).
          const unsavedMark = add(
            head,
            'span',
            'jp-Dictation-profileUnsaved',
            trans.__('Unsaved changes')
          );
          unsavedMark.hidden = true;
          // A line of its own under the row head, so the step never cuts the name.
          spinners.set(name, spinner(row));
          // The actions and the status wrap together as one unit under a narrow name.
          const tail = add(head, 'div', 'jp-Dictation-profileTail');
          // The status sits first in the tail, left of the actions (ACC-VOICE-254, 212).
          const chip = add(tail, 'span', 'jp-Dictation-profileStatus');
          chip.dataset.status = unconfigured ? 'unconfigured' : 'ready';
          add(chip, 'span', 'jp-Dictation-profileStatusDot');
          chip.append(
            unconfigured ? trans.__('unconfigured') : trans.__('ready')
          );
          const actions = add(tail, 'div', 'jp-Dictation-profileActions');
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
          // The server refuses an unconfigured default, so the card does not offer it (ACC-VOICE-183).
          radio.disabled = unconfigured;
          radio.setAttribute(
            'aria-label',
            `${trans.__('Default profile')} ${name}`
          );
          add(defaultLabel, 'span', '', trans.__('Default'));
          const remove = add(
            actions,
            'button',
            'jp-Dictation-profileAction jp-Dictation-profileDelete'
          );
          remove.type = 'button';
          deleteGlyph(remove);
          remove.setAttribute(
            'aria-label',
            `${trans.__('Delete profile')} ${name}`
          );
          // The row click selects the profile and lands on its own source (ACC-VOICE-210).
          choose.onclick = () =>
            switchTo(name, choose, () =>
              (sources.find(input => input.checked) ?? choose).focus()
            );
          remove.onclick = event => twoStep(name, remove, event);
          radio.onchange = () => {
            disarm();
            setDefault(name);
          };
          return row;
        };

        // Each row's spinner shows the step of its voice preparation, or the error it failed
        // with (ACC-VOICE-174).
        const markPreparation = () => {
          for (const [name, row] of spinners) {
            if (pendingSaves.has(name)) {
              row.show(trans.__('Saving the profile'));
              continue;
            }
            const entry = status.preparation?.[name];
            if (entry?.state === 'preparing') {
              row.show(entry.step);
            } else if (entry?.state === 'failed') {
              row.show(
                trans.__('Voice preparation failed: %1', entry.error),
                true
              );
            } else {
              row.show(null);
            }
          }
        };

        const render = () => {
          disarm();
          list.replaceChildren();
          spinners.clear();
          for (const name of Object.keys(profiles)) {
            buildRow(name);
          }
          markPreparation();
          const count = Object.keys(profiles).length;
          counter.textContent = String(count);
          profilesNote.textContent = count
            ? trans.__('Requests without a profile use the default.')
            : trans.__('Set the voice, then save it with New profile.');
          markSelection();
          // Every rebuild restores the row mark from the editor's actual state (ACC-VOICE-217).
          syncDirty();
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
          const clipAtSave = clipId;
          if (!config) {
            return;
          }
          pendingSaves.add(name);
          markPreparation();
          try {
            await api.saveProfile(name, config);
          } catch (reason) {
            pendingSaves.delete(name);
            markPreparation();
            fail(reason);
            return;
          }
          pendingSaves.delete(name);
          if (this.isDisposed) {
            return;
          }
          // A rename during the save moves the profile; the old name must not return as a row.
          if (profiles[name]) {
            profiles[name] = config;
            // An upload answer that landed during the request stays in the editor (DEF-VOICE-49).
            if (selected === name && clipId === clipAtSave) {
              select(name);
            }
          }
          render();
          if (selected) {
            chooseButton(selected)?.focus();
          }
          followPreparation();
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
            fail(reason);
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
          followPreparation();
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
          const record: { name: string | null } = { name: selected };
          uploads.add(record);
          clipName.textContent = chosen.name;
          clipName.title = '';
          // While the clip is split for Part at silence the Candidate line shows the spinner;
          // no square shows until the answer lists them (ACC-VOICE-165, ACC-VOICE-175).
          splitting = true;
          noParts = false;
          showCandidates([]);
          try {
            const answer = await api.clip(chosen);
            if (this.isDisposed || record.name !== selected) {
              return;
            }
            splitting = false;
            clipId = answer.clip_id;
            clipPath = answer.path;
            noParts = answer.candidates.length === 0;
            if (noParts) {
              // full.wav always exists when no part was found, and Save must not ask for part 1.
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
            splitting = false;
            Notification.error(message(reason));
            showCandidates([]);
            showClip();
          } finally {
            uploads.delete(record);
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
            // Licence and size in the transcription card's form, plus the option that needs
            // the group (ACC-VOICE-187, finding 19).
            row.facts.textContent = MODELS[group].needed
              ? `${LICENCE} · ${megabytes(entry.total)} · ${
                  MODELS[group].needed
                }`
              : `${LICENCE} · ${megabytes(entry.total)}`;
            const running = entry.state === 'running';
            if (running) {
              const percent = entry.total
                ? Math.floor((100 * entry.done) / entry.total)
                : 0;
              row.state.textContent = `${megabytes(entry.done)} / ${megabytes(
                entry.total
              )} - ${percent}%`;
              row.track.hidden = false;
              row.track.setAttribute('aria-valuenow', String(percent));
              row.fill.style.width = `${percent}%`;
            } else {
              row.state.textContent = STATE[entry.state] ?? entry.state;
              row.track.hidden = true;
              row.track.setAttribute('aria-valuenow', '0');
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
          markPreparation();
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
            if (queued) {
              await continuePlay();
            }
            if (!downloading(next) && !preparing(next)) {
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
        // A saved profile's voice preparation shows at once, then the polls follow it (ACC-VOICE-174).
        const followPreparation = () => {
          startPolling();
          void poll();
        };

        // The rename row of the editor: an open, prefilled name field (ACC-VOICE-219).
        const closeRename = () => {
          // Cancel and Escape do nothing while the rename request runs; its success path closes
          // the row itself and its failure path leaves it open (DEF-VOICE-48).
          if (renaming) {
            return;
          }
          renameRow.hidden = true;
          renameButton.hidden = false;
          renameButton.focus();
        };

        const openRename = () => {
          if (!selected) {
            return;
          }
          renameInput.value = selected;
          renameRow.hidden = false;
          renameButton.hidden = true;
          renameInput.focus();
        };

        const confirmRename = async () => {
          // A second Enter or double-click while the PUT and defaults GET run sends no second PUT.
          if (!selected || renaming) {
            return;
          }
          const oldName = selected;
          const newName = renameInput.value.trim();
          if (!newName || newName === oldName) {
            closeRename();
            return;
          }
          renaming = true;
          try {
            await api.renameProfile(oldName, newName);
          } catch (reason) {
            renaming = false;
            fail(reason);
            return;
          }
          try {
            savedDefaults = await api.defaults();
          } catch {
            // The profile is renamed; a failed defaults refresh only skips the radio mark.
          }
          renaming = false;
          if (this.isDisposed) {
            return;
          }
          // The selection can move during the two awaits; the row state must still re-key.
          const kept = selected === oldName;
          const renamed: Record<string, IVoiceConfig> = {};
          for (const [key, value] of Object.entries(profiles)) {
            renamed[key === oldName ? newName : key] = value;
          }
          profiles = renamed;
          // An in-flight clip upload follows the rename (ACC-VOICE-219).
          for (const record of uploads) {
            if (record.name === oldName) {
              record.name = newName;
            }
          }
          if (kept) {
            selected = newName;
          }
          renameRow.hidden = true;
          failure.hidden = true;
          render();
          if (kept) {
            captionName.textContent = newName;
          }
          syncDirty();
          // A Play that waited for its downloads speaks the profile under its new name.
          if (queued && queued.profile === oldName) {
            queued.profile = newName;
          }
          // The rename supersedes a row switch the prompt still holds.
          pending = null;
          prompt.hidden = true;
          if (kept) {
            chooseButton(newName)?.focus();
          }
          followPreparation();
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
            if (queued) {
              await continuePlay();
            }
          } catch (reason) {
            if (!this.isDisposed) {
              apply(status);
              Notification.error(message(reason));
            }
          }
        };

        // One group of a pending Play, remembered so no poll starts it twice.
        const startGroup = (group: VoiceGroup, acceptLicence: boolean) => {
          started.add(group);
          void configure(group, acceptLicence);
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

        // The licence gate of one model group: a JupyterLab dialog like the Transcription
        // card's, with the model's facts and the tick Accept waits for (ACC-VOICE-188).
        const licenceBody = (group: VoiceGroup) => {
          const body = new LicenceBody();
          body.addClass('jp-Dictation-voiceLicenceBody');
          const head = add(body.node, 'div', 'jp-Dictation-voiceDialogHead');
          add(
            head,
            'span',
            'jp-Dictation-voiceChip',
            trans.__('weights not MIT or Apache')
          );
          add(
            body.node,
            'div',
            'jp-Dictation-voiceDialogModel',
            `${MODELS[group].name} by ${MODELS[group].author}`
          );
          const codeRow = add(body.node, 'div', 'jp-Dictation-voiceLicence');
          add(codeRow, 'span', '', trans.__('Code'));
          add(codeRow, 'span', 'jp-Dictation-voiceCode', MODELS[group].code);
          const weightsRow = add(body.node, 'div', 'jp-Dictation-voiceLicence');
          add(weightsRow, 'span', '', trans.__('Weights'));
          add(weightsRow, 'span', 'jp-Dictation-voiceWeights', 'CC-BY-4.0');
          add(
            body.node,
            'p',
            'jp-Dictation-voiceNote',
            trans.__('The weights download once, only after you accept.')
          );
          const agreeLabel = add(body.node, 'label', 'jp-Dictation-voiceAgree');
          const agree = add(agreeLabel, 'input', '');
          agree.type = 'checkbox';
          // A required tick is invalid until checked; the Dialog disables Accept on invalid
          // input, so nothing downloads before the tick (ACC-VOICE-109).
          agree.required = true;
          add(agreeLabel, 'span', '', trans.__('I accept the weights licence'));
          body.tick = agree;
          return body;
        };

        // Opens the licence gate; resolves true once the user ticks and accepts.
        const ask = async (group: VoiceGroup): Promise<boolean> => {
          let accept = false;
          try {
            const answer = await showDialog({
              title: trans.__('Licence required'),
              body: licenceBody(group),
              buttons: [
                Dialog.cancelButton({ label: trans.__('Cancel') }),
                Dialog.okButton({ label: trans.__('Accept and download') })
              ],
              focusNodeSelector: '.jp-Dictation-voiceAgree input'
            });
            accept = answer.button.accept === true;
          } catch {
            // Escape or a click beside the dialog closes it without accepting.
          }
          if (!accept) {
            // Cancel abandons the Play the dialog was opened for.
            queued = null;
            refreshPlay();
            return false;
          }
          // One acceptance covers its licensor: a Play starts every missing group it needs
          // whose licence that acceptance unlocks, not only the one the dialog named
          // (ACC-VOICE-180). A row's dialog configures only its own group.
          if (queued && required(queued.voice).includes(group)) {
            for (const other of required(queued.voice)) {
              if (
                licensor(other) === licensor(group) &&
                status[other].state !== 'running' &&
                !started.has(other) &&
                (!status[other].usable || !accepted(status, other))
              ) {
                startGroup(other, true);
              }
            }
          } else {
            startGroup(group, true);
          }
          return true;
        };

        // Download opens the same gate as Play when the licence is not accepted yet.
        const download = async (group: VoiceGroup) => {
          if (status[group].usable || status[group].state === 'running') {
            return;
          }
          if (accepted(status, group)) {
            void configure(group, false);
          } else {
            await ask(group);
          }
        };

        // Core and enhancer share VelvetVoice's licence; the reference enhancer has its own.
        const licensor = (group: VoiceGroup) =>
          group === 'refenhancer' ? 'refenhancer' : 'velvet';

        // The speak a pending Play asked for, once its model groups are ready.
        const speakQueued = async (request: {
          text: string;
          profile?: string;
          voice: IVoiceConfig;
        }) => {
          busy = true;
          refreshPlay();
          try {
            await api.speak(request.text, request.profile, request.voice);
            failure.hidden = true;
          } catch (reason) {
            fail(reason);
          } finally {
            busy = false;
            if (!this.isDisposed) {
              refreshPlay();
            }
          }
        };

        // One Play starts every missing group the voice needs, asks one licence dialog per
        // licensor and speaks once the groups are ready, with no second press (ACC-VOICE-180).
        const continuePlay = async () => {
          if (!queued) {
            return;
          }
          const missing = required(queued.voice).filter(
            group =>
              !status[group].usable ||
              (group === 'refenhancer' && !accepted(status, group))
          );
          if (missing.length === 0) {
            const request = queued;
            queued = null;
            await speakQueued(request);
            return;
          }
          for (const group of missing) {
            if (
              accepted(status, group) &&
              status[group].state !== 'running' &&
              !started.has(group) &&
              !rows[group].action.disabled
            ) {
              startGroup(group, false);
            }
          }
          const licence = missing.find(group => !accepted(status, group));
          if (licence && !prompted.has(licensor(licence))) {
            prompted.add(licensor(licence));
            await ask(licence);
          }
        };

        const playText = async () => {
          if (blocked()) {
            return;
          }
          // Play speaks the text with the editor's voice, saved or not, and saves nothing
          // (ACC-VOICE-178). Its model groups and licences follow that same voice.
          queued = {
            text: text.value,
            profile: selected ?? undefined,
            voice: spokenVoice()
          };
          started.clear();
          prompted.clear();
          busy = true;
          refreshPlay();
          try {
            const next = await api.status();
            if (this.isDisposed) {
              return;
            }
            apply(next);
            await continuePlay();
          } catch (reason) {
            queued = null;
            fail(reason);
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
        style.oninput = () => {
          syncDirty();
          markStyle();
        };
        speed.oninput = () => syncDirty();
        pitch.oninput = () => syncDirty();
        enhance.onchange = () => syncDirty();
        normalise.onchange = () => syncDirty();
        refEnhance.onchange = () => syncDirty();
        discardButton.onclick = () => settle(true);
        keepButton.onclick = () => settle(false);
        saveButton.onclick = () => void saveEditor();
        renameButton.onclick = openRename;
        renameConfirm.onclick = () => void confirmRename();
        renameCancel.onclick = closeRename;
        renameInput.onkeydown = event => {
          if (event.key === 'Enter') {
            event.preventDefault();
            void confirmRename();
          } else if (event.key === 'Escape') {
            closeRename();
          }
        };
        newButton.onclick = () =>
          switchTo(null, newButton, () => {
            addRow.hidden = false;
            nameInput.value = '';
            nameInput.focus();
          });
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
        for (const group of GROUPS) {
          rows[group].action.onclick = event => {
            // The second click of a double-click would land on the Download a Reset turned into.
            if (event.detail > 1) {
              return;
            }
            if (status[group].usable) {
              void reset(group);
            } else {
              void download(group);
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
        if (downloading(first) || preparing(first)) {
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
