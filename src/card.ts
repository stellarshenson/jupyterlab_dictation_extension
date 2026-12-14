/**
 * The Transcription card dictation adds to the settings panel of jupyterlab_audio_extension.
 */

import { Notification } from '@jupyterlab/apputils';

import type { ISettingRegistry } from '@jupyterlab/settingregistry';

import type { TranslationBundle } from '@jupyterlab/translation';

import { caretDownEmptyIcon } from '@jupyterlab/ui-components';

import type { ISignal } from '@lumino/signaling';

import { Widget } from '@lumino/widgets';

import { add, IModel, megabytes } from './init';

const languageNames = new Intl.DisplayNames(['en'], { type: 'language' });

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

        // A text field: Enter or leaving it fires change, which saves the phrase
        // (ACC-TEXT-238).
        const phraseRow = label('Terminal finishing phrase').parentElement!;
        const phrase = add(phraseRow, 'input', 'jp-Dictation-phraseInput');
        phrase.type = 'text';
        phrase.dataset.setting = 'terminalFinishPhrase';
        phrase.setAttribute(
          'aria-label',
          trans.__('Terminal finishing phrase')
        );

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
          phrase.value =
            (loaded.composite.terminalFinishPhrase as string) ?? '';
        };
        show();
        // Widget.dispose() disconnects this, so a closed panel's card stops following.
        loaded.changed.connect(show, this);

        this.node.addEventListener('change', event => {
          const control = event.target as HTMLInputElement | HTMLSelectElement;
          loaded
            .set(control.dataset.setting!, control.value)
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
