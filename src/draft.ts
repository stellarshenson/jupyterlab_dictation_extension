/**
 * The grey draft: the words the model has heard but not yet made final. It shows at the
 * text target and is never written into it: a widget decoration after the caret of a
 * CodeMirror editor, built like JupyterLab's inline-completer ghost text
 * (packages/completer/src/ghost.ts), and a label of the extension's own at a terminal or
 * a text field.
 */

import { StateEffect, StateField } from '@codemirror/state';

import {
  Decoration,
  DecorationSet,
  EditorView,
  WidgetType
} from '@codemirror/view';

import { pageBox, spaced } from './text';

// Sets the draft of an editor; an empty string removes it.
const setDraft = StateEffect.define<string>();

class DraftWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }

  eq(other: DraftWidget): boolean {
    return other.text === this.text;
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'jp-Dictation-draft';
    span.textContent = this.text;
    return span;
  }
}

// The draft of one editor: a widget, so neither document text nor a step of the undo history.
const draftField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(shown, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setDraft)) {
        return effect.value
          ? Decoration.set(
              Decoration.widget({
                widget: new DraftWidget(effect.value),
                side: 1
              }).range(transaction.newSelection.main.from)
            )
          : Decoration.none;
      }
    }
    // A caret that moves away removes the draft; a change elsewhere in the document moves it along.
    return transaction.selection
      ? Decoration.none
      : shown.map(transaction.changes);
  },
  provide: field => EditorView.decorations.from(field)
});

// The editor that shows the draft, and the label that shows it at a terminal or a text field.
let editor: EditorView | null = null;
const label = document.createElement('div');
label.className = 'jp-Dictation-draftLabel';

/** Removes the draft, wherever it shows. */
export function clearDraft(): void {
  editor?.dispatch({ effects: setDraft.of('') });
  editor = null;
  label.remove();
}

/**
 * Shows `text` as the draft after the caret of a CodeMirror editor, with the space a
 * written segment would get (text.ts).
 */
export function draftInEditor(view: EditorView, text: string): void {
  const caret = view.state.selection.main.from;
  const effects: StateEffect<unknown>[] = [
    setDraft.of(
      spaced(view.state.sliceDoc(Math.max(0, caret - 2), caret), text).replace(
        /\n/g,
        ' '
      )
    )
  ];
  if (!view.state.field(draftField, false)) {
    effects.push(StateEffect.appendConfig.of(draftField));
  }
  editor = view;
  view.dispatch({ effects });
  // The whole draft in view, as typing keeps the caret: it can wrap past the caret row.
  view.contentDOM
    .querySelector('.jp-Dictation-draft')
    ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

/**
 * Shows `text` as the draft in the label: in the bottom right corner of `anchor` when
 * `inside` is set, which keeps a terminal's prompt in view, else under its left edge, or
 * above it where the window ends under it, as under the message field of a chat page.
 */
export function draftLabel(
  anchor: Element,
  text: string,
  inside: boolean
): void {
  const box = pageBox(anchor);
  label.textContent = text;
  label.style.maxWidth = `${box.right - box.left}px`;
  document.body.appendChild(label);
  label.style.left = `${inside ? box.right - label.offsetWidth : box.left}px`;
  const height = label.offsetHeight;
  const above = inside || box.bottom + height > window.innerHeight;
  label.style.top = `${above ? (inside ? box.bottom : box.top) - height : box.bottom}px`;
}
