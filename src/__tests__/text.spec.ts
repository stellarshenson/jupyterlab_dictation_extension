/**
 * Text targets: which focused element takes the transcribed text, and the space between
 * consecutive segments.
 */

import { finishPhrase, finishPhrases, spaced, targetKind } from '../text';

function focusable(html: string, selector: string): Element | null {
  document.body.innerHTML = html;
  return document.querySelector(selector);
}

describe('text target', () => {
  it('ACC-TEXT-28-EDITOR: the content of a CodeMirror editor is an editor target', () => {
    const content = focusable(
      '<div class="cm-editor"><div class="cm-content" contenteditable="true"></div></div>',
      '.cm-content'
    );
    expect(targetKind(content)).toBe('editor');
  });

  it('ACC-TEXT-29-TERMINAL: the xterm textarea inside a terminal is a terminal target, not an input', () => {
    const textarea = focusable(
      '<div class="jp-Terminal"><div class="xterm"><textarea class="xterm-helper-textarea"></textarea></div></div>',
      'textarea'
    );
    expect(targetKind(textarea)).toBe('terminal');
  });

  it('ACC-TEXT-30-INPUT: text inputs and textareas are input targets; other inputs and read-only fields are not', () => {
    expect(targetKind(focusable('<input type="text">', 'input'))).toBe('input');
    expect(targetKind(focusable('<input type="search">', 'input'))).toBe(
      'input'
    );
    expect(targetKind(focusable('<textarea></textarea>', 'textarea'))).toBe(
      'input'
    );
    expect(targetKind(focusable('<input type="checkbox">', 'input'))).toBe(
      'none'
    );
    expect(targetKind(focusable('<input type="number">', 'input'))).toBe(
      'none'
    );
    expect(targetKind(focusable('<input type="text" readonly>', 'input'))).toBe(
      'none'
    );
  });

  it('ACC-TEXT-225-EDITABLE: a contenteditable field is an editable target, contenteditable false is none, and the content of a CodeMirror editor stays an editor', () => {
    expect(
      targetKind(focusable('<div contenteditable="true"></div>', 'div'))
    ).toBe('editable');
    expect(targetKind(focusable('<div contenteditable></div>', 'div'))).toBe(
      'editable'
    );
    expect(
      targetKind(focusable('<div contenteditable="false"></div>', 'div'))
    ).toBe('none');
    expect(
      targetKind(
        focusable(
          '<div class="cm-editor"><div class="cm-content" contenteditable="true"></div></div>',
          '.cm-content'
        )
      )
    ).toBe('editor');
  });

  it('ACC-TEXT-31-NOTARGET: no focus, the page body or a button is no target', () => {
    expect(targetKind(null)).toBe('none');
    expect(targetKind(document.body)).toBe('none');
    expect(targetKind(focusable('<button>Run</button>', 'button'))).toBe(
      'none'
    );
  });

  it('ACC-TEXT-28-EDITOR ACC-TEXT-29-TERMINAL ACC-TEXT-30-INPUT: one space before a segment that follows a character other than whitespace', () => {
    expect(spaced('', 'hello')).toBe('hello');
    expect(spaced('say hello', 'world')).toBe(' world');
    expect(spaced('say hello ', 'world')).toBe('world');
    expect(spaced('first line\n', 'second')).toBe('second');
  });

  it('ACC-TEXT-48-OPENER: no space after an opening bracket or quote', () => {
    expect(spaced('print("', 'hello')).toBe('hello');
    for (const opener of ['(', '[', '{', '"', "'"]) {
      expect(spaced(`x = ${opener}`, 'hello')).toBe('hello');
    }
    expect(spaced('say', 'hello')).toBe(' hello');
    expect(spaced('call()', 'hello')).toBe(' hello');
    expect(spaced('a ', 'b')).toBe('b');
    // A double quote after a word character is a closing one and takes the space.
    expect(spaced('his gospel "hello"', 'world')).toBe(' world');
    expect(spaced('say "', 'hello')).toBe('hello');
  });

  it('DEF-TEXT-3-PUNCT: no space before a segment that starts with a punctuation mark', () => {
    expect(spaced('his gospel', '. Mister Quilter')).toBe('. Mister Quilter');
    expect(spaced('the middle classes', ', and we')).toBe(', and we');
    for (const mark of ['.', ',', '?', '!', ':', ';']) {
      expect(spaced('glad', mark)).toBe(mark);
    }
    expect(spaced('glad', 'to welcome')).toBe(' to welcome');
  });

  it('ACC-TEXT-85-PUNCTWORDS: no space before a segment that starts with a newline or a mark the server sends after the word it closes', () => {
    for (const text of [
      '\n',
      '\nnext line',
      ', and we',
      '. Mister',
      '?',
      ')',
      ']'
    ]) {
      expect(spaced('his gospel', text)).toBe(text);
    }
    // An opening quote comes glued to the word after it and takes the space before it; a
    // closing quote attaches to the word before it.
    expect(spaced('his gospel', '"Hello')).toBe(' "Hello');
    expect(spaced('his gospel', '"Hello world"')).toBe(' "Hello world"');
    expect(spaced('his gospel', '"')).toBe('"');
    expect(spaced('his gospel', '", and we')).toBe('", and we');
    // A dash keeps one space on each side.
    expect(spaced('his gospel', '- next')).toBe(' - next');
  });
});

describe('finishPhrase', () => {
  it('ACC-TEXT-242-FINISH-VARIANT: the finishing phrase matches with a comma, other punctuation and different capitalisation', () => {
    const phrase = 'please execute command';
    expect(finishPhrase('echo hi Please, execute command.', phrase)).toEqual({
      safe: 'echo hi',
      held: 'Please, execute command.',
      complete: true
    });
    expect(finishPhrase('PLEASE EXECUTE COMMAND', phrase)).toMatchObject({
      safe: '',
      complete: true
    });
    expect(
      finishPhrase('please execute command', 'Please, Execute, Command!')
    ).toMatchObject({ complete: true });
    expect(
      finishPhrase('echo hi, please, execute, command,', phrase)
    ).toMatchObject({ safe: 'echo hi,', complete: true });
    expect(finishPhrase('please execute command then', phrase).complete).toBe(
      false
    );
  });
});

describe('finishPhrases', () => {
  it('ACC-TEXT-248-FINISH-MULTI: the split against several phrases holds the most text and names its phrase', () => {
    expect(
      finishPhrases('echo hi please execute command', [
        'run it',
        'please execute command'
      ])
    ).toEqual({
      safe: 'echo hi',
      held: 'please execute command',
      complete: true,
      phrase: 'please execute command'
    });
    // "it" starts "it now" and ends "run it": the longer hold wins.
    expect(finishPhrases('ls run it', ['it now', 'run it'])).toMatchObject({
      held: 'run it',
      phrase: 'run it'
    });
    expect(finishPhrases('ls run', ['run it', 'go'])).toEqual({
      safe: 'ls',
      held: 'run',
      complete: false,
      phrase: 'run it'
    });
    expect(finishPhrases('echo hi', ['run it'])).toEqual({
      safe: 'echo hi',
      held: '',
      complete: false,
      phrase: ''
    });
  });

  it('ACC-TEXT-248-FINISH-MULTI: a complete split wins a tie of the same held text, in either order', () => {
    const complete = {
      safe: 'ls',
      held: 'run it',
      complete: true,
      phrase: 'run it'
    };
    expect(finishPhrases('ls run it', ['run it now', 'run it'])).toEqual(
      complete
    );
    expect(finishPhrases('ls run it', ['run it', 'run it now'])).toEqual(
      complete
    );
  });

  it('ACC-TEXT-248-FINISH-MULTI: empty and blank phrases are ignored, and no phrase holds nothing', () => {
    expect(finishPhrases('echo run it', ['', '  ', 'run it'])).toEqual({
      safe: 'echo',
      held: 'run it',
      complete: true,
      phrase: 'run it'
    });
    expect(finishPhrases('echo hi', ['', ' '])).toEqual({
      safe: 'echo hi',
      held: '',
      complete: false,
      phrase: ''
    });
    expect(finishPhrases('echo hi', [])).toMatchObject({
      safe: 'echo hi',
      held: ''
    });
  });

  it('ACC-TEXT-248-FINISH-MULTI ACC-TEXT-242-FINISH-VARIANT: each listed phrase matches punctuation and capitalisation variants', () => {
    const phrases = ['please execute command', 'Run it!'];
    expect(finishPhrases('echo hi Please, execute command.', phrases)).toEqual({
      safe: 'echo hi',
      held: 'Please, execute command.',
      complete: true,
      phrase: 'please execute command'
    });
    expect(finishPhrases('make, RUN, IT.', phrases)).toEqual({
      safe: 'make,',
      held: 'RUN, IT.',
      complete: true,
      phrase: 'Run it!'
    });
  });
});
