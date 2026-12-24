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
  // One of a page in an iframe is not the lab's; it takes text as any contenteditable field.
  if (active.closest('.cm-editor') && active.ownerDocument === document) {
    return 'editor';
  }
  // By name: an element of a page in an iframe is no instance of the lab window's classes.
  const field = active as HTMLInputElement;
  if (
    (field.localName === 'textarea' ||
      (field.localName === 'input' && TEXT_INPUT.test(field.type))) &&
    !field.readOnly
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
 * The box of `node` on the lab page: that of a node in an iframe counts from the inner edge
 * of the iframe's border.
 */
export function pageBox(node: Element) {
  let { left, top, right, bottom } = node.getBoundingClientRect();
  let view = node.ownerDocument.defaultView;
  let frame: Element | null | undefined;
  while (view !== window && (frame = view?.frameElement)) {
    const box = frame.getBoundingClientRect();
    left += box.left + frame.clientLeft;
    right += box.left + frame.clientLeft;
    top += box.top + frame.clientTop;
    bottom += box.top + frame.clientTop;
    view = frame.ownerDocument.defaultView;
  }
  return { left, top, right, bottom };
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

/** The text before a trailing candidate for the terminal finishing phrase, and the held candidate. */
export interface IFinishPhraseSplit {
  /** Text before the candidate phrase; safe to write. */
  safe: string;
  /** Trailing candidate text; held while it may finish the dictation. */
  held: string;
  /** The held words are the whole phrase. */
  complete: boolean;
}

/** The words of text for phrase matching, lower case, without spacing or punctuation. */
function phraseWords(text: string): string[] {
  const found: string[] = [];
  const pattern = /[A-Za-z0-9']+/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    found.push(match[0].toLowerCase());
  }
  return found;
}

/**
 * Splits text into the part before a trailing candidate for phrase and the held candidate. A
 * candidate is a suffix of at most the phrase's words that matches the phrase's start,
 * ignoring case, spacing and punctuation; it is complete when the suffix is all its words.
 */
export function finishPhrase(text: string, phrase: string): IFinishPhraseSplit {
  const target = phraseWords(phrase);
  if (!target.length) {
    return { safe: text, held: '', complete: false };
  }
  const words: Array<{ word: string; start: number }> = [];
  const pattern = /[A-Za-z0-9']+/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    words.push({ word: match[0].toLowerCase(), start: match.index });
  }
  for (let count = Math.min(target.length, words.length); count > 0; count--) {
    const tail = words.slice(words.length - count);
    if (tail.every((entry, index) => entry.word === target[index])) {
      let safe = text.slice(0, tail[0].start);
      // The single space before the phrase's first word is its separator, not text before it.
      if (safe.endsWith(' ')) {
        safe = safe.slice(0, -1);
      }
      return {
        safe,
        held: text.slice(tail[0].start),
        complete: count === target.length
      };
    }
  }
  return { safe: text, held: '', complete: false };
}

/**
 * Splits text against each of several phrases (ACC-TEXT-248): the split that holds the most
 * text wins, a complete one wins a tie; `phrase` names the phrase it matched, empty when none
 * holds text. A phrase without words holds nothing, so it never matches.
 */
export function finishPhrases(
  text: string,
  phrases: string[]
): IFinishPhraseSplit & { phrase: string } {
  let best = { safe: text, held: '', complete: false, phrase: '' };
  for (const phrase of phrases) {
    const split = finishPhrase(text, phrase);
    if (
      split.held.length > best.held.length ||
      (split.held.length === best.held.length &&
        split.complete &&
        !best.complete)
    ) {
      best = { ...split, phrase };
    }
  }
  return best;
}
