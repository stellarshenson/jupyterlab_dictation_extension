/**
 * The Transcription card dictation adds to the settings panel of jupyterlab_audio_extension.
 */

import { Notification } from '@jupyterlab/apputils';

import type { ISettingRegistry } from '@jupyterlab/settingregistry';

import type { TranslationBundle } from '@jupyterlab/translation';

import { caretDownEmptyIcon, deleteIcon } from '@jupyterlab/ui-components';

import { CommandRegistry } from '@lumino/commands';

import type { ISignal } from '@lumino/signaling';

import { Widget } from '@lumino/widgets';

import { add, IModel, megabytes } from './init';

const languageNames = new Intl.DisplayNames(['en'], { type: 'language' });

// Prefix of the card's control ids, unique for the cards built on the page.
let nextCardId = 0;

/** What the card's Download and Reset buttons do, and the model dictation runs with. */
export interface IModelActions {
  /** Opens the initialisation dialog for the model; resolves when the dialog has ended. */
  download: (model: IModel) => Promise<unknown>;
  /** Deletes the model's downloaded files and its self-test pass on the server. */
  reset: (model: IModel) => Promise<unknown>;
  /** The id of the model dictation runs with; undefined while no dictation runs. */
  running: () => string | undefined;
  /** Emits when running() may have changed. */
  changed: ISignal<unknown, unknown>;
}

/**
 * The model list, each entry with its name, licence and download size, and the languages of
 * the chosen model (ACC-STATUS-68). A choice is saved to the dictation settings, which the
 * next start reads;
 * a change of the settings made elsewhere shows in the card. Under each model the card says
 * whether its files are on the server's disk, with a Download button for one that is not
 * (ACC-STATUS-71) and a Reset button for one that is (ACC-STATUS-72); neither changes the
 * chosen model. The jp-AudioSettings classes are the audio extension's, which styles the
 * card header and the rows.
 */
export class TranscriptionCard extends Widget {
  constructor(
    settings: Promise<ISettingRegistry.ISettings>,
    models: () => Promise<IModel[]>,
    actions: IModelActions,
    trans: TranslationBundle
  ) {
    super({ node: document.createElement('section') });
    this.addClass('jp-AudioSettings-card');
    this.addClass('jp-Dictation-card');
    add(this.node, 'header', 'jp-AudioSettings-cardHeader', 'Transcription');

    Promise.all([settings, models()])
      .then(([loaded, list]) => {
        // The panel closed, and disposed the card, while the list loaded.
        if (this.isDisposed) {
          return;
        }
        const label = (text: string) =>
          add(
            add(this.node, 'div', 'jp-AudioSettings-row'),
            'span',
            'jp-AudioSettings-label',
            text
          );

        label('Model');
        const group = add(this.node, 'div', 'jp-Dictation-models');
        group.setAttribute('role', 'radiogroup');
        group.setAttribute('aria-label', trans.__('Model'));
        // The latest list from the server: which models are on its disk.
        let listed = list;
        const onDisk = (model: IModel) =>
          listed.some(entry => entry.id === model.id && entry.downloaded);
        const rows = list.map(model => {
          const row = add(group, 'div', 'jp-Dictation-model');
          const option = add(row, 'label', '');
          const radio = add(option, 'input', '');
          radio.type = 'radio';
          radio.name = 'jp-dictation-model';
          radio.value = model.id;
          radio.dataset.setting = 'model';
          add(option, 'span', 'jp-Dictation-modelName', model.name);
          add(
            option,
            'span',
            'jp-Dictation-modelFacts',
            `${model.licence} · ${megabytes(model.size)}`
          );
          // Outside the label: a click on the button does not choose the model.
          const disk = add(row, 'div', 'jp-Dictation-modelDisk');
          const state = add(disk, 'span', 'jp-Dictation-modelState');
          const action = add(disk, 'button', 'jp-Dictation-modelAction');
          action.type = 'button';
          action.onclick = event => {
            // The second click of a double-click would land on the button its first click
            // has turned from Reset into Download.
            if (event.detail > 1) {
              return;
            }
            (onDisk(model) ? actions.reset : actions.download)(model)
              .then(async () => {
                // The panel closes, and disposes the card, at a click in the dialog.
                if (!this.isDisposed) {
                  listed = await models();
                  showDisk();
                }
              })
              .catch((reason: Error) => Notification.error(reason.message));
          };
          return { model, radio, state, action };
        });
        const showDisk = () => {
          for (const { model, state, action } of rows) {
            const there = onDisk(model);
            state.textContent = there
              ? trans.__('Downloaded')
              : trans.__('Not downloaded');
            action.textContent = there
              ? trans.__('Reset')
              : trans.__('Download');
            action.setAttribute(
              'aria-label',
              `${action.textContent} ${model.name}`
            );
            action.classList.toggle('jp-mod-danger', there);
            // The model dictation runs with keeps its files.
            action.disabled = actions.running() === model.id;
          }
        };
        showDisk();
        actions.changed.connect(showDisk, this);

        // A normal dropdown whose list opens below its control (ACC-STATUS-86): JupyterLab's
        // HTMLSelect (ui-components), a native select in its wrapper with its caret, built
        // as its DOM because the card is not React; right of its label (DEF-STATUS-11).
        const languageRow = label('Language').parentElement!;
        const wrapper = add(
          languageRow,
          'div',
          'jp-HTMLSelect jp-DefaultStyle'
        );
        const select = add(wrapper, 'select', '');
        select.dataset.setting = 'language';
        select.setAttribute('aria-label', trans.__('Language'));
        // HTMLSelect's caret, 2px from the top of the 20px control (style/base.css).
        wrapper.append(
          caretDownEmptyIcon.element({
            tag: 'span',
            stylesheet: 'select',
            right: '4px',
            top: '2px'
          })
        );

        // The terminal finishing phrase controls (ACC-TEXT-238, ACC-TEXT-239,
        // ACC-TEXT-240, ACC-TEXT-241): a title and description with an enable switch,
        // then the phrase field and the key dropdown.
        const phraseTip = trans.__(
          'The last words you say when dictating into a terminal. The phrase is not typed.'
        );
        const keyTip = trans.__(
          'Written into the terminal after the command. Enter runs it; Shift+Enter sends a line feed; Ctrl+Enter and Cmd+Enter send Enter.'
        );
        const finish = add(this.node, 'section', 'jp-Dictation-finish');
        const head = add(finish, 'div', 'jp-Dictation-finishHead');
        const intro = add(head, 'div', 'jp-Dictation-finishIntro');
        add(
          intro,
          'div',
          'jp-AudioSettings-settingTitle jp-Dictation-finishTitle',
          trans.__('Send transcription for execution')
        );
        add(
          intro,
          'div',
          'jp-AudioSettings-settingDescription jp-Dictation-finishDescription',
          trans.__(
            'Say this phrase last when dictating into a terminal to run the command. The phrase is not typed.'
          )
        );
        const finishSwitch = add(
          head,
          'button',
          'jp-switch jp-Dictation-finishSwitch'
        );
        finishSwitch.type = 'button';
        finishSwitch.setAttribute('role', 'switch');
        finishSwitch.setAttribute(
          'aria-label',
          trans.__('Enable send transcription for execution')
        );
        finishSwitch.title = trans.__(
          'Turn the finishing phrase on or off. Off keeps the phrase saved and types it as ordinary text.'
        );
        const track = add(finishSwitch, 'div', 'jp-switch-track');
        track.setAttribute('aria-hidden', 'true');

        const id = `jp-dictation-${++nextCardId}`;
        const phraseRow = add(
          finish,
          'div',
          'jp-Dictation-finishRow jp-Dictation-phraseRow'
        );
        const phraseLabel = add(
          phraseRow,
          'label',
          'jp-Dictation-finishLabel',
          trans.__('Phrase')
        );
        phraseLabel.htmlFor = `${id}-phrase`;
        phraseLabel.title = phraseTip;
        // One field per finishing phrase, each with its delete button, then Add phrase
        // (ACC-TEXT-248, ACC-TEXT-250).
        const phraseList = add(phraseRow, 'div', 'jp-Dictation-phrases');
        const addPhrase = add(
          phraseList,
          'button',
          'jp-Dictation-phraseAdd',
          trans.__('Add phrase')
        );
        addPhrase.type = 'button';
        const phraseFields = () =>
          Array.from(phraseList.querySelectorAll('input'));
        // The non-blank phrases, trimmed, in order: what the card saves and compares.
        const phrases = (values: readonly string[]) =>
          values.map(value => value.trim()).filter(Boolean);
        // The phrase list the card last saved or showed, as JSON. A saved list equal to it
        // leaves the lines, so the card's own save keeps a line the user types in
        // (DEF-TEXT-60-PHRASE-RACE).
        let shown = '';
        // The phrases of the fields, which the card saves and from then on counts as shown.
        const saving = () => {
          const list = phrases(phraseFields().map(field => field.value));
          shown = JSON.stringify(list);
          return list;
        };
        const phraseField = (value: string) => {
          const field = add(phraseList, 'input', 'jp-Dictation-phraseInput');
          field.type = 'text';
          field.dataset.setting = 'terminalFinishPhrases';
          field.placeholder = trans.__('please execute command');
          field.title = phraseTip;
          field.value = value;
          const remove = add(phraseList, 'button', 'jp-Dictation-phraseDelete');
          remove.type = 'button';
          remove.title = trans.__('Delete phrase');
          remove.setAttribute('aria-label', remove.title);
          deleteIcon.element({ container: remove });
          addPhrase.before(field, remove);
          // The last line deleted leaves one empty line, which the Phrase label names.
          remove.onclick = () => {
            field.remove();
            remove.remove();
            if (!phraseFields().length) {
              phraseField('');
            }
            phraseFields()[0].id = `${id}-phrase`;
            loaded
              .set('terminalFinishPhrases', saving())
              .catch((reason: Error) => {
                show(); // the card shows the saved value, not the refused one
                Notification.error(reason.message);
              });
          };
          return field;
        };
        // Add phrase saves nothing: an empty line is no phrase until text is typed in it.
        addPhrase.onclick = () => phraseField('').focus();
        // The fields show the saved phrases, one empty field with none; a saved list the card
        // last saved or showed leaves the fields, so a save does not move the focus.
        const showPhrases = () => {
          const saved = phrases(
            (loaded.composite.terminalFinishPhrases as string[]) ?? []
          );
          if (JSON.stringify(saved) === shown) {
            return;
          }
          shown = JSON.stringify(saved);
          phraseList
            .querySelectorAll('input, .jp-Dictation-phraseDelete')
            .forEach(line => line.remove());
          for (const value of saved.length ? saved : ['']) {
            phraseField(value);
          }
          phraseFields()[0].id = `${id}-phrase`;
        };

        const keyRow = add(finish, 'div', 'jp-Dictation-finishRow');
        const keyLabel = add(
          keyRow,
          'label',
          'jp-Dictation-finishLabel',
          trans.__('Key to send')
        );
        keyLabel.htmlFor = `${id}-key`;
        keyLabel.title = keyTip;
        const keyWrapper = add(
          keyRow,
          'div',
          'jp-HTMLSelect jp-DefaultStyle jp-Dictation-finishSelect'
        );
        const keySelect = add(keyWrapper, 'select', '');
        keySelect.id = `${id}-key`;
        keySelect.dataset.setting = 'terminalFinishKey';
        keySelect.title = keyTip;
        const finishKeys: Array<[string, string]> = [
          ['enter', trans.__('Enter')],
          ['shift+enter', trans.__('Shift+Enter')],
          ['ctrl+enter', trans.__('Ctrl+Enter')],
          ['cmd+enter', trans.__('Cmd+Enter')]
        ];
        for (const [value, text] of finishKeys) {
          add(keySelect, 'option', '', text).value = value;
        }
        // HTMLSelect's caret, centered in the 26px control (style/base.css).
        keyWrapper.append(
          caretDownEmptyIcon.element({
            tag: 'span',
            stylesheet: 'select',
            right: '4px',
            top: '5px'
          })
        );
        // Record key: the next key combination pressed, named as JupyterLab's keyboard
        // shortcut editor names it, is saved as the finishing key; Escape alone cancels
        // (ACC-TEXT-251).
        const record = add(
          keyRow,
          'button',
          'jp-Dictation-keyRecord',
          trans.__('Record key')
        );
        record.type = 'button';
        record.setAttribute('aria-pressed', 'false');
        record.title = trans.__(
          'Press the key combination to send. Escape cancels.'
        );
        const stopRecording = () => {
          window.removeEventListener('keydown', recorded, true);
          record.textContent = trans.__('Record key');
          record.setAttribute('aria-pressed', 'false');
        };
        // On the window, before JupyterLab's shortcuts and dictation's any-key stop.
        const recorded = (event: KeyboardEvent) => {
          if (!record.isConnected) {
            stopRecording(); // the panel closed: the key does what it does
            return;
          }
          if (CommandRegistry.isModifierKeyPressed(event)) {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          stopRecording();
          const keystroke = CommandRegistry.keystrokeForKeydownEvent(event);
          if (keystroke === 'Escape') {
            return;
          }
          const key = keystroke.toLowerCase().split(' ').join('+');
          // Ctrl+C stops the running command, so it is never the finishing key (ACC-TEXT-253).
          if (key === 'ctrl+c') {
            Notification.error(
              trans.__(
                'Ctrl+C cannot be the terminal finishing key because it stops the running command.'
              )
            );
            return;
          }
          loaded.set('terminalFinishKey', key).catch((reason: Error) => {
            show(); // the card shows the saved value, not the refused one
            Notification.error(reason.message);
          });
        };
        record.onclick = () => {
          record.focus();
          record.textContent = trans.__('Press keys');
          record.setAttribute('aria-pressed', 'true');
          window.addEventListener('keydown', recorded, true);
        };
        record.onblur = stopRecording;

        const continueTip = trans.__(
          'When on, dictation continues after the finishing phrase runs the command. Off finishes dictation.'
        );
        const continueRow = add(finish, 'div', 'jp-Dictation-finishRow');
        const continueLabel = add(
          continueRow,
          'label',
          'jp-Dictation-finishLabel',
          trans.__('Continue after phrase')
        );
        continueLabel.htmlFor = `${id}-continue`;
        continueLabel.title = continueTip;
        const continueSwitch = add(
          continueRow,
          'button',
          'jp-switch jp-Dictation-continueSwitch'
        );
        continueSwitch.type = 'button';
        continueSwitch.id = `${id}-continue`;
        continueSwitch.setAttribute('role', 'switch');
        continueSwitch.dataset.setting = 'terminalFinishContinue';
        continueSwitch.setAttribute(
          'aria-label',
          trans.__('Continue transcription after the finishing phrase')
        );
        continueSwitch.title = continueTip;
        const continueTrack = add(continueSwitch, 'div', 'jp-switch-track');
        continueTrack.setAttribute('aria-hidden', 'true');

        // The controls below the enable switch are usable only while it is on
        // (ACC-TEXT-244).
        const syncDisabled = () => {
          const on = finishSwitch.getAttribute('aria-checked') !== 'false';
          // The phrase fields, their delete buttons and Add phrase.
          phraseList
            .querySelectorAll<HTMLInputElement | HTMLButtonElement>(
              'input, button'
            )
            .forEach(control => {
              control.disabled = !on;
            });
          keySelect.disabled = record.disabled = continueSwitch.disabled = !on;
          for (const row of [phraseRow, keyRow, continueRow]) {
            row.classList.toggle('jp-Dictation-finishRowDisabled', !on);
          }
        };
        const show = () => {
          for (const { radio } of rows) {
            radio.checked = radio.value === loaded.composite.model;
          }
          select.replaceChildren();
          const chosen = list.find(
            entry => entry.id === loaded.composite.model
          );
          const offered = chosen?.languages ?? [];
          // A model with one language value has no choice to show (ACC-STATUS-134).
          languageRow.hidden = offered.length < 2;
          for (const code of offered) {
            // Intl.DisplayNames refuses auto, which is no language code.
            const name = code === 'auto' ? 'Auto' : languageNames.of(code)!;
            add(select, 'option', '', name).value = code;
          }
          select.value = loaded.composite.language as string;
          showPhrases();
          const key = loaded.composite.terminalFinishKey as string;
          // A recorded combination is listed after the four keys, as Ctrl+J (ACC-TEXT-251).
          keySelect.options[finishKeys.length]?.remove();
          if (!finishKeys.some(([value]) => value === key)) {
            add(
              keySelect,
              'option',
              '',
              key.replace(/(^|\+)./g, start => start.toUpperCase())
            ).value = key;
          }
          keySelect.value = key;
          finishSwitch.setAttribute(
            'aria-checked',
            String(loaded.composite.terminalFinishEnabled !== false)
          );
          syncDisabled();
          continueSwitch.setAttribute(
            'aria-checked',
            String(loaded.composite.terminalFinishContinue !== false)
          );
        };
        finishSwitch.onclick = () => {
          const enabled = finishSwitch.getAttribute('aria-checked') !== 'true';
          finishSwitch.setAttribute('aria-checked', String(enabled));
          syncDisabled();
          loaded
            .set('terminalFinishEnabled', enabled)
            .catch((reason: Error) => {
              show(); // the card shows the saved value, not the refused one
              Notification.error(reason.message);
            });
        };
        continueSwitch.onclick = () => {
          const checked =
            continueSwitch.getAttribute('aria-checked') !== 'true';
          continueSwitch.setAttribute('aria-checked', String(checked));
          loaded
            .set('terminalFinishContinue', checked)
            .catch((reason: Error) => {
              show(); // the card shows the saved value, not the refused one
              Notification.error(reason.message);
            });
        };
        show();
        // Widget.dispose() disconnects this, so a closed panel's card stops following.
        loaded.changed.connect(show, this);

        this.node.addEventListener('change', event => {
          const control = event.target as HTMLInputElement | HTMLSelectElement;
          const setting = control.dataset.setting!;
          loaded
            .set(
              setting,
              setting === 'terminalFinishPhrases' ? saving() : control.value
            )
            .catch((reason: Error) => {
              show(); // the card shows the saved value, not the refused one
              Notification.error(reason.message);
            });
        });
      })
      .catch((reason: Error) => {
        add(this.node, 'div', 'jp-AudioSettings-row', reason.message);
      });
  }
}
