import {
  JupyterFrontEnd,
  JupyterFrontEndPlugin
} from '@jupyterlab/application';

import { ISettingRegistry } from '@jupyterlab/settingregistry';

import { requestAPI } from './request';

/**
 * Initialization data for the @stellarshenson/jupyterlab-dictation-extension extension.
 */
const plugin: JupyterFrontEndPlugin<void> = {
  id: '@stellarshenson/jupyterlab-dictation-extension:plugin',
  description:
    "Dictation for JupyterLab: speech to text from the audio extension's microphone, with a button, toggle and push-to-transcribe key bindings and an on-screen cue",
  autoStart: true,
  optional: [ISettingRegistry],
  activate: (
    app: JupyterFrontEnd,
    settingRegistry: ISettingRegistry | null
  ) => {
    console.log(
      'JupyterLab extension @stellarshenson/jupyterlab-dictation-extension is activated!'
    );

    if (settingRegistry) {
      settingRegistry
        .load(plugin.id)
        .then(settings => {
          console.log(
            '@stellarshenson/jupyterlab-dictation-extension settings loaded:',
            settings.composite
          );
        })
        .catch(reason => {
          console.error(
            'Failed to load settings for @stellarshenson/jupyterlab-dictation-extension.',
            reason
          );
        });
    }

    requestAPI<any>('hello', app.serviceManager.serverSettings)
      .then(data => {
        console.log(data);
      })
      .catch(reason => {
        console.error(
          `The jupyterlab_dictation_extension server extension appears to be missing.\n${reason}`
        );
      });
  }
};

export default plugin;
