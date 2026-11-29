/**
 * The grey draft in a CodeMirror editor: a widget after the caret that the next draft
 * replaces, that a caret move removes, and that never becomes document text.
 */

import { EditorView } from '@codemirror/view';

import { clearDraft, draftInEditor } from '../draft';

function editor(doc: string, caret: number): EditorView {
  return new EditorView({
    doc,
    selection: { anchor: caret },
    parent: document.body
  });
}

const drafts = (view: EditorView) =>
  Array.from(view.contentDOM.querySelectorAll('.jp-Dictation-draft')).map(
    draft => draft.textContent
  );

// jsdom has no layout and no scrollIntoView.
const scrollIntoView = jest.fn();
HTMLElement.prototype.scrollIntoView = scrollIntoView;

describe('ACC-TEXT-70-DRAFT: the draft in an editor', () => {
  let view: EditorView;

  afterEach(() => {
    clearDraft();
    view.destroy();
  });

  it('shows after the caret with the space written text would get, and the document keeps its text', () => {
    view = editor('ab', 1);
    draftInEditor(view, 'hello');
    expect(drafts(view)).toEqual([' hello']);
    // The widget sits between "a" and "b".
    expect(view.contentDOM.textContent).toBe('a hellob');
    expect(view.state.doc.toString()).toBe('ab');

    view.dispatch({ selection: { anchor: 0 } });
    draftInEditor(view, 'hello');
    expect(drafts(view)).toEqual(['hello']);
    expect(view.contentDOM.textContent).toBe('helloab');
  });

  it('a draft replaces the draft shown, and the editor is configured for it once', () => {
    let configured = 0;
    view = new EditorView({
      doc: 'ab',
      parent: document.body,
      extensions: EditorView.updateListener.of(update => {
        if (
          (update.state as any).config !== (update.startState as any).config
        ) {
          configured += 1;
        }
      })
    });
    draftInEditor(view, 'hello');
    draftInEditor(view, 'hello world');
    expect(drafts(view)).toEqual(['hello world']);
    expect(configured).toBe(1);
  });

  it('ACC-TEXT-48-OPENER: the draft after a closing quote takes the space the written text gets', () => {
    view = editor('his gospel "hello"', 'his gospel "hello"'.length);
    draftInEditor(view, 'world');
    expect(drafts(view)).toEqual([' world']);
    expect(view.state.doc.toString()).toBe('his gospel "hello"');
  });

  it('DEF-TEXT-6-SCROLL: the draft element is scrolled into view by the least distance', () => {
    view = editor('ab', 2);
    scrollIntoView.mockClear();
    draftInEditor(view, 'hello');
    expect(scrollIntoView.mock.contexts).toEqual([
      view.contentDOM.querySelector('.jp-Dictation-draft')
    ]);
    expect(scrollIntoView).toHaveBeenCalledWith({
      block: 'nearest',
      inline: 'nearest'
    });
  });

  it('clearDraft removes it', () => {
    view = editor('ab', 2);
    draftInEditor(view, 'hello');
    clearDraft();
    expect(drafts(view)).toEqual([]);
    expect(view.state.doc.toString()).toBe('ab');
  });

  it('a caret that moves away removes it', () => {
    view = editor('ab', 2);
    draftInEditor(view, 'hello');
    view.dispatch({ selection: { anchor: 0 } });
    expect(drafts(view)).toEqual([]);
  });

  it('a change elsewhere in the document keeps it at the caret', () => {
    view = editor('ab', 2);
    draftInEditor(view, 'hello');
    // Text another user of a shared document inserts at the start.
    view.dispatch({ changes: { from: 0, insert: 'xy' } });
    expect(view.contentDOM.textContent).toBe('xyab hello');
    expect(view.state.doc.toString()).toBe('xyab');
  });
});
