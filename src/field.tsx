/**
 * The Language field of the dictation settings in the Settings Editor, which lists the saved
 * model's languages. A condition in the settings schema cannot limit the list: the form of
 * JupyterLab 4.6 (@rjsf/core 5.14) validates with the condition of the model it opened with.
 */

import type { ISettingRegistry } from '@jupyterlab/settingregistry';

import { IFormRenderer, UseSignal } from '@jupyterlab/ui-components';

import React from 'react';

/**
 * `languages` gives the languages of a model id, or undefined while they are not known; the
 * field then lists every language of the schema.
 */
export function languageField(
  languages: (model: unknown) => string[] | undefined
): IFormRenderer {
  return {
    fieldRenderer: props => {
      const { StringField } = props.registry.fields;
      const settings: ISettingRegistry.ISettings = props.formContext.settings;
      // The form does not draw the field again when only the model changes. It draws no label
      // for a field with a renderer, so the label is drawn here.
      return (
        <UseSignal signal={settings.changed}>
          {() => (
            <div className="jp-FormGroup-contentNormal">
              <h3 className="jp-FormGroup-fieldLabel">{props.schema.title}</h3>
              <div className="jp-inputFieldWrapper jp-FormGroup-contentItem">
                <StringField
                  {...props}
                  schema={{
                    ...props.schema,
                    enum:
                      languages(settings.composite.model) ??
                      props.schema.oneOf
                        ?.map(choice =>
                          typeof choice === 'object' ? choice.const : undefined
                        )
                        .filter(
                          (value): value is string => typeof value === 'string'
                        )
                  }}
                />
              </div>
            </div>
          )}
        </UseSignal>
      );
    }
  };
}
