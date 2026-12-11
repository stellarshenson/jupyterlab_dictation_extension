/**
 * Where transcribed text goes, and the space between consecutive segments.
 */

/** The kinds of focused element that take transcribed text. */
export type TargetKind = 'terminal' | 'editor' | 'input' | 'editable' | 'none';

// Input types whose value is free text; setRangeText throws on the others.
const TEXT_INPUT = /^(text|search|url|tel)$/;

/**
 * The kind of text target the focused element is. The terminal comes first: xterm takes
 * its keys through a hidden textarea.
 */
export function targetKind(active: Element | null): TargetKind {
  if (!active) {
    return 'none';
  }
  if (active.closest('.jp-Terminal')) {
    return 'terminal';
  }
  if (active.closest('.cm-editor')) {
    return 'editor';
  }
  if (
    (active instanceof HTMLTextAreaElement ||
      (active instanceof HTMLInputElement && TEXT_INPUT.test(active.type))) &&
    !active.readOnly
  ) {
    return 'input';
  }
  // A focused contenteditable field is its editing host, which carries the attribute; jsdom
  // has no isContentEditable. A CodeMirror editor is contenteditable too, so it comes first.
  if (active.matches('[contenteditable]:not([contenteditable="false"])')) {
    return 'editable';
  }
  return 'none';
}

/**
 * The segment to insert: one space first when the text before the caret ends in a
 * character that is neither whitespace nor an opening bracket or quote, and the segment
 * does not start with whitespace or a punctuation mark, which the server sends after the
 * word it closes. A leading double quote is a closing one, which attaches, unless the
 * word after it is glued to it, which makes it an opening one. A double quote after a
 * word character is a closing one, so the segment takes the space after it.
 */
export function spaced(before: string, text: string): string {
  const attaches =
    /^[\s.,?!:;)\]]/.test(text) || /^"(?=[\s.,?!:;)\]]|$)/.test(text);
  return (/[^\s([{"']$/.test(before) || /\w"$/.test(before)) && !attaches
    ? ` ${text}`
    : text;
}
