/**
 * The Transcription card dictation adds to the settings panel of jupyterlab_audio_extension.
 */

import { Notification } from '@jupyterlab/apputils';

import type { ISettingRegistry } from '@jupyterlab/settingregistry';

import {
  jpOption,
  jpSelect,
  provideJupyterDesignSystem
} from '@jupyter/web-components';

import type { Select as LanguageSelect } from '@jupyter/web-components';

import type { ISignal } from '@lumino/signaling';

import { Widget } from '@lumino/widgets';

import { add, IModel, megabytes } from './init';

const languageNames = new Intl.DisplayNames(['en'], { type: 'language' });

// JupyterLab's own select (jp-select), which the lab shares and themes; register it once.
provideJupyterDesignSystem().register([jpSelect(), jpOption()]);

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
 * The model list, each entry with its name, licence and download size, and the language
 * (ACC-STATUS-68). A choice is saved to the dictation settings, which the next start reads;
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
    actions: IModelActions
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
        group.setAttribute('aria-label', 'Model');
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
            state.textContent = there ? 'On disk' : 'Not on disk';
            action.textContent = there ? 'Reset' : 'Download';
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

        const select = document.createElement('jp-select') as LanguageSelect;
        select.dataset.setting = 'language';
        select.setAttribute('aria-label', 'Language');
        // A normal select: the list opens below the control (ACC-STATUS-86). The placement
        // is forced below because the design system flips the list above whenever the
        // control sits lower than half the window, which it does in this panel; the small
        // scale is the 24px row of the card.
        select.setAttribute('position', 'below');
        select.setAttribute('scale', 'xsmall');
        for (const code of loaded.schema.properties!.language
          .enum as string[]) {
          const option = document.createElement('jp-option');
          option.setAttribute('value', code);
          option.textContent = languageNames.of(code)!;
          select.append(option);
        }
        // Escape closes the panel; while the list is open it closes the list alone, as
        // the native select it replaces did.
        select.addEventListener('keydown', event => {
          if (event.key === 'Escape' && select.open) {
            event.stopPropagation();
          }
        });
        label('Language').after(select);

        const show = () => {
          for (const { radio } of rows) {
            radio.checked = radio.value === loaded.composite.model;
          }
          select.value = loaded.composite.language as string;
        };
        show();
        // Widget.dispose() disconnects this, so a closed panel's card stops following.
        loaded.changed.connect(show, this);

        this.node.addEventListener('change', event => {
          const control = event.target as
            HTMLInputElement | HTMLSelectElement | LanguageSelect;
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
