import { IJupyterLabPageFixture } from '@jupyterlab/galata';

import { expect, openFrame, START, test } from './fixtures';

const COMMAND = 'dictation:toggle';

// A notebook written to disk and opened without a kernel: no kernel dialog, no kernel start.
const NOTEBOOK = JSON.stringify({
  cells: [
    {
      cell_type: 'code',
      execution_count: null,
      id: 'dictation-cell',
      metadata: {},
      outputs: [],
      source: ['ab']
    }
  ],
  metadata: {
    kernelspec: {
      display_name: 'Python 3',
      language: 'python',
      name: 'python3'
    }
  },
  nbformat: 4,
  nbformat_minor: 5
});

// Started through the command registry, so the focus stays where the test put it.
async function toggle(page: IJupyterLabPageFixture): Promise<void> {
  await page.evaluate(
    id => (window as any).jupyterapp.commands.execute(id),
    COMMAND
  );
}

/** Saves a value of one dictation setting. */
async function setSetting(
  page: IJupyterLabPageFixture,
  key: string,
  value: unknown
): Promise<void> {
  await page.evaluate(
    async ({ plugin, key, value }) => {
      const registry = await (window as any).galata.getPlugin(
        '@jupyterlab/apputils-extension:settings'
      );
      await registry.set(plugin, key, value);
    },
    {
      plugin: '@stellarshenson/jupyterlab-dictation-extension:plugin',
      key,
      value
    }
  );
}

test('ACC-TEXT-28-EDITOR: started by the dictation key, text goes in at the caret of the focused cell', async ({
  page,
  tmpPath,
  dictation
}) => {
  const path = `${tmpPath}/dictation.ipynb`;
  await page.contents.uploadContent(NOTEBOOK, 'text', path);
  await page.evaluate(async notebook => {
    await (window as any).jupyterapp.commands.execute('docmanager:open', {
      path: notebook,
      factory: 'Notebook',
      kernelPreference: { shouldStart: false }
    });
  }, path);

  await page.locator('.jp-Notebook .jp-Cell .cm-content').first().click();
  // The caret between "a" and "b".
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowLeft');

  await page.keyboard.press('Control+Shift+Space');
  await expect.poll(() => dictation.received).toEqual([START]);
  // The key left the focus in the cell.
  await expect(page.locator('.jp-Notebook .cm-editor.cm-focused')).toHaveCount(
    1
  );

  dictation.send({ type: 'text', text: 'hello' });
  dictation.send({ type: 'text', text: 'world' });
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as any
        ).jupyterapp.shell.currentWidget.content.activeCell.model.sharedModel.getSource()
      )
    )
    .toBe('a hello worldb');
});

test('ACC-TEXT-29-TERMINAL: text goes to the focused terminal as typed input, with no Enter', async ({
  page,
  tmpPath,
  dictation
}) => {
  await page.evaluate(async cwd => {
    await (window as any).jupyterapp.commands.execute('terminal:create-new', {
      cwd
    });
  }, tmpPath);
  await page.waitForFunction(
    () =>
      (window as any).jupyterapp.shell.currentWidget?.content?.session
        ?.connectionStatus === 'connected'
  );
  await page.locator('.jp-Terminal').click();
  // The shell reads its input from here on, so an Enter in the dictated text would run at once.
  await page.keyboard.type('touch ready.txt\n');
  await expect
    .poll(() => page.contents.fileExists(`${tmpPath}/ready.txt`), {
      timeout: 30000
    })
    .toBe(true);

  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  dictation.send({ type: 'text', text: 'touch' });
  dictation.send({ type: 'text', text: 'dictated.txt' });

  // The command waits on the prompt line: nothing ran.
  const file = `${tmpPath}/dictated.txt`;
  await page.waitForTimeout(1000);
  expect(await page.contents.fileExists(file)).toBe(false);

  // Enter, pressed after the stop, runs exactly the dictated "touch dictated.txt".
  await toggle(page);
  await page.keyboard.press('Enter');
  await expect
    .poll(() => page.contents.fileExists(file), { timeout: 30000 })
    .toBe(true);
});

test('ACC-TEXT-234-FINISH-ENTER ACC-TEXT-236-FINISH-LAST ACC-TEXT-248-FINISH-MULTI: saying the terminal finishing phrase presses Enter and finishes dictation without writing the phrase; a phrase saved in the single setting while the lab runs stays there and still works', async ({
  page,
  tmpPath,
  dictation
}) => {
  const setPhrase = (value: string) =>
    page.evaluate(async value => {
      const registry = await (window as any).galata.getPlugin(
        '@jupyterlab/apputils-extension:settings'
      );
      await registry.set(
        '@stellarshenson/jupyterlab-dictation-extension:plugin',
        'terminalFinishPhrase',
        value
      );
    }, value);
  await setSetting(page, 'terminalFinishContinue', false);
  await setPhrase('please execute command');
  try {
    // A single phrase saved while the lab runs is not moved: a second later it is still there.
    await page.waitForTimeout(1000);
    expect(
      await page.evaluate(async () => {
        const registry = await (window as any).galata.getPlugin(
          '@jupyterlab/apputils-extension:settings'
        );
        const settings = await registry.load(
          '@stellarshenson/jupyterlab-dictation-extension:plugin'
        );
        return [
          settings.composite.terminalFinishPhrases,
          settings.composite.terminalFinishPhrase
        ];
      })
    ).toEqual([[], 'please execute command']);
    await page.evaluate(async cwd => {
      await (window as any).jupyterapp.commands.execute('terminal:create-new', {
        cwd
      });
    }, tmpPath);
    await page.waitForFunction(
      () =>
        (window as any).jupyterapp.shell.currentWidget?.content?.session
          ?.connectionStatus === 'connected'
    );
    await page.locator('.jp-Terminal').click();

    await toggle(page);
    await expect.poll(() => dictation.received).toEqual([START]);
    dictation.send({ type: 'text', text: 'touch executed.txt' });
    dictation.send({ type: 'draft', text: '' });
    dictation.send({ type: 'text', text: ' Please execute command.' });
    // The empty draft after the final text closes the decode: dictation stops by itself.
    dictation.send({ type: 'draft', text: '' });
    await expect
      .poll(() => dictation.received)
      .toEqual([START, { type: 'stop' }]);
    await expect.poll(() => dictation.closed).toBe(1);

    // The phrase and its automatic full stop stayed out of the command; Enter ran it.
    const file = `${tmpPath}/executed.txt`;
    await expect
      .poll(() => page.contents.fileExists(file), { timeout: 30000 })
      .toBe(true);
    expect(await page.contents.fileExists(`${tmpPath}/please`)).toBe(false);
    expect(await page.contents.fileExists(`${tmpPath}/Please`)).toBe(false);
  } finally {
    await setPhrase('');
    await setSetting(page, 'terminalFinishPhrases', []);
    await setSetting(page, 'terminalFinishContinue', true);
  }
});

const FINISH_KEYS: Array<[string, string, string]> = [
  ['shift+enter', '\n', 'shifted.txt'],
  ['enter', '\r', 'entered.txt']
];

for (const [key, sequence, file] of FINISH_KEYS) {
  test(`ACC-TEXT-239-FINISH-KEY: choosing ${key} sends ${JSON.stringify(sequence)} to the terminal session after the text`, async ({
    page,
    tmpPath,
    dictation
  }) => {
    await setSetting(page, 'terminalFinishPhrases', ['please execute command']);
    await setSetting(page, 'terminalFinishKey', key);
    await setSetting(page, 'terminalFinishContinue', false);
    try {
      await page.evaluate(async cwd => {
        await (window as any).jupyterapp.commands.execute(
          'terminal:create-new',
          { cwd }
        );
      }, tmpPath);
      await page.waitForFunction(
        () =>
          (window as any).jupyterapp.shell.currentWidget?.content?.session
            ?.connectionStatus === 'connected'
      );
      await page.locator('.jp-Terminal').click();
      await page.evaluate(() => {
        const session = (window as any).jupyterapp.shell.currentWidget.content
          .session;
        const send = session.send.bind(session);
        (window as any).__dictationStdin = [];
        session.send = (message: any) => {
          if (message?.type === 'stdin') {
            (window as any).__dictationStdin.push(message.content[0]);
          }
          return send(message);
        };
      });

      await toggle(page);
      await expect.poll(() => dictation.received).toEqual([START]);
      const command = `touch ${file}`;
      dictation.send({ type: 'text', text: command });
      dictation.send({ type: 'text', text: ' Please execute command.' });
      dictation.send({ type: 'draft', text: '' });
      await expect
        .poll(() => dictation.received)
        .toEqual([START, { type: 'stop' }]);
      await expect
        .poll(() =>
          page.evaluate(() => (window as any).__dictationStdin as string[])
        )
        .toEqual([command, sequence]);
      if (key === 'enter') {
        await expect
          .poll(() => page.contents.fileExists(`${tmpPath}/${file}`), {
            timeout: 30000
          })
          .toBe(true);
      }
    } finally {
      await setSetting(page, 'terminalFinishPhrases', []);
      await setSetting(page, 'terminalFinishKey', 'enter');
      await setSetting(page, 'terminalFinishContinue', true);
    }
  });
}

test('ACC-TEXT-243-FINISH-CONTINUE ACC-TEXT-248-FINISH-MULTI: with the switch on by default, the finishing phrase runs the command and dictation keeps listening for the next command, which the second listed phrase runs', async ({
  page,
  tmpPath,
  dictation
}) => {
  await setSetting(page, 'terminalFinishPhrases', [
    'please execute command',
    'run it'
  ]);
  await setSetting(page, 'terminalFinishKey', 'enter');
  await setSetting(page, 'terminalFinishContinue', true);
  try {
    await page.evaluate(async cwd => {
      await (window as any).jupyterapp.commands.execute('terminal:create-new', {
        cwd
      });
    }, tmpPath);
    await page.waitForFunction(
      () =>
        (window as any).jupyterapp.shell.currentWidget?.content?.session
          ?.connectionStatus === 'connected'
    );
    await page.locator('.jp-Terminal').click();
    await page.evaluate(() => {
      const session = (window as any).jupyterapp.shell.currentWidget.content
        .session;
      const send = session.send.bind(session);
      (window as any).__dictationStdin = [];
      session.send = (message: any) => {
        if (message?.type === 'stdin') {
          (window as any).__dictationStdin.push(message.content[0]);
        }
        return send(message);
      };
    });

    await toggle(page);
    await expect.poll(() => dictation.received).toEqual([START]);
    const command = 'touch continued.txt';
    dictation.send({ type: 'text', text: command });
    dictation.send({ type: 'text', text: ' Please execute command.' });
    dictation.send({ type: 'draft', text: '' });
    await expect
      .poll(() =>
        page.evaluate(() => (window as any).__dictationStdin as string[])
      )
      .toEqual([command, '\r']);
    await expect
      .poll(() => page.contents.fileExists(`${tmpPath}/continued.txt`), {
        timeout: 30000
      })
      .toBe(true);
    // Dictation stays toggled and listening: no stop frame was sent.
    expect(dictation.received).toEqual([START]);
    expect(dictation.closed).toBe(0);

    // The next command is written on a fresh line, with no leading space.
    dictation.send({ type: 'text', text: 'ls' });
    await expect
      .poll(() =>
        page.evaluate(() => (window as any).__dictationStdin as string[])
      )
      .toEqual([command, '\r', 'ls']);
    expect(dictation.received).toEqual([START]);
    expect(dictation.closed).toBe(0);

    // The second listed phrase runs the next command, and it is not typed either.
    dictation.send({ type: 'text', text: ' Run it.' });
    dictation.send({ type: 'draft', text: '' });
    await expect
      .poll(() =>
        page.evaluate(() => (window as any).__dictationStdin as string[])
      )
      .toEqual([command, '\r', 'ls', '\r']);
    expect(dictation.received).toEqual([START]);

    await toggle(page);
    await expect
      .poll(() => dictation.received)
      .toEqual([START, { type: 'stop' }]);
  } finally {
    await setSetting(page, 'terminalFinishPhrases', []);
    await setSetting(page, 'terminalFinishKey', 'enter');
    await setSetting(page, 'terminalFinishContinue', true);
  }
});

test("ACC-TEXT-29-TERMINAL ACC-TEXT-48-OPENER: a closing quote from the previous dictation takes the space before the next dictation's first word", async ({
  page,
  tmpPath,
  dictation
}) => {
  await page.evaluate(async cwd => {
    await (window as any).jupyterapp.commands.execute('terminal:create-new', {
      cwd
    });
  }, tmpPath);
  await page.waitForFunction(
    () =>
      (window as any).jupyterapp.shell.currentWidget?.content?.session
        ?.connectionStatus === 'connected'
  );
  await page.locator('.jp-Terminal').click();
  // The prompt line, as xterm holds it.
  const prompt = () =>
    page.evaluate(() => {
      const term = (window as any).jupyterapp.shell.currentWidget.content._term;
      const buffer = term.buffer.active;
      return (
        buffer
          .getLine(buffer.baseY + buffer.cursorY)
          ?.translateToString(true) ?? ''
      );
    });

  // The first dictation's last segment ends with a closing quote.
  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  dictation.send({ type: 'text', text: 'his gospel "hello"' });
  await expect.poll(prompt).toContain('his gospel "hello"');

  // The stop ends the first dictation, and the next start is a new session.
  await toggle(page);
  await expect
    .poll(() => dictation.received)
    .toEqual([START, { type: 'stop' }]);
  await toggle(page);
  await expect
    .poll(() => dictation.received)
    .toEqual([START, { type: 'stop' }, START]);

  // The carried closing quote takes the space before the first word of the new dictation.
  dictation.send({ type: 'text', text: 'world' });
  await expect.poll(prompt).toContain('his gospel "hello" world');
});

test("ACC-TEXT-29-TERMINAL ACC-TEXT-48-OPENER: a close quote the server sends as its own final frame still takes the space before the next dictation's first word", async ({
  page,
  tmpPath,
  dictation
}) => {
  await page.evaluate(async cwd => {
    await (window as any).jupyterapp.commands.execute('terminal:create-new', {
      cwd
    });
  }, tmpPath);
  await page.waitForFunction(
    () =>
      (window as any).jupyterapp.shell.currentWidget?.content?.session
        ?.connectionStatus === 'connected'
  );
  await page.locator('.jp-Terminal').click();
  // The prompt line, as xterm holds it.
  const prompt = () =>
    page.evaluate(() => {
      const term = (window as any).jupyterapp.shell.currentWidget.content._term;
      const buffer = term.buffer.active;
      return (
        buffer
          .getLine(buffer.baseY + buffer.cursorY)
          ?.translateToString(true) ?? ''
      );
    });

  // The first dictation's last word and its closing quote arrive as separate frames.
  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  dictation.send({ type: 'text', text: 'his gospel "hello' });
  await expect.poll(prompt).toContain('his gospel "hello');
  dictation.send({ type: 'text', text: '"' });
  await expect.poll(prompt).toContain('his gospel "hello"');

  // The stop ends the first dictation, and the next start is a new session.
  await toggle(page);
  await expect
    .poll(() => dictation.received)
    .toEqual([START, { type: 'stop' }]);
  await toggle(page);
  await expect
    .poll(() => dictation.received)
    .toEqual([START, { type: 'stop' }, START]);

  // The carried closing quote keeps the character before it, so it still takes the space
  // before the first word of the new dictation.
  dictation.send({ type: 'text', text: 'world' });
  await expect.poll(prompt).toContain('his gospel "hello" world');
});

test('ACC-TEXT-30-INPUT: text goes into the focused file browser filter, and the file list follows it', async ({
  page,
  tmpPath,
  dictation
}) => {
  await page.contents.uploadContent('', 'text', `${tmpPath}/notes draft.txt`);
  await page.contents.uploadContent('', 'text', `${tmpPath}/budget.txt`);
  await page.filebrowser.refresh();
  const items = page.locator('.jp-FileBrowser .jp-DirListing-item');
  await expect(items).toHaveCount(2);

  await page.evaluate(() =>
    (window as any).jupyterapp.commands.execute(
      'filebrowser:toggle-file-filter'
    )
  );
  // The <input> inside the jp-search element's shadow root; the host carries the placeholder too.
  const filter = page.locator(
    '.jp-FileBrowser input[placeholder="Filter files by name"]'
  );
  await filter.click();

  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  dictation.send({ type: 'text', text: 'notes' });
  dictation.send({ type: 'text', text: 'draft' });

  await expect(filter).toHaveValue('notes draft');
  // The input event reached the filter box, so the list shows only the matching file.
  await expect(items).toHaveCount(1);
  await expect(items).toContainText('notes draft.txt');
});

test('ACC-TEXT-225-EDITABLE: text goes in at the caret of a focused contenteditable box, as in a chat message box', async ({
  page,
  dictation
}) => {
  // JupyterLab has no contenteditable field of its own outside its code editors.
  await page.evaluate(() => {
    const box = document.createElement('div');
    box.setAttribute('contenteditable', 'true');
    box.className = 'dictation-test-editable';
    box.style.cssText =
      'position: fixed; left: 200px; top: 200px; width: 300px; height: 40px; background: white; z-index: 10000';
    box.innerHTML = 'line1<br><br>';
    document.body.appendChild(box);
    box.focus();
    document.getSelection()!.collapse(box, 2);
  });
  const box = page.locator('.dictation-test-editable');
  await expect(box).toBeFocused();

  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  dictation.send({ type: 'text', text: 'hello' });
  dictation.send({ type: 'text', text: 'world' });
  // The frame the server sends for "new line next".
  dictation.send({ type: 'text', text: '\nnext' });

  // innerText, since toHaveText normalises whitespace and cannot tell a line break from a space.
  await expect
    .poll(() => box.evaluate(b => (b as HTMLElement).innerText))
    .toBe('line1\nhello world\nnext');
});

test('ACC-TEXT-258-FRAME DEF-TEXT-64-FRAME-TEXT ACC-KEYS-16-ANYKEY ACC-KEYS-84-ENTER: in a page in a lab tab text goes into a text area and into an editor that keeps its own copy of the text; the draft shows at the field, a key pressed there stops dictation, Enter sends the final text, and the stop button keeps the focus', async ({
  page,
  dictation
}) => {
  // The editor works as Slate does: it takes the text of beforeinput into its own copy, shows it
  // a moment later, reads the caret on selectionchange and sends the copy at Enter.
  const frame = await openFrame(
    page,
    `<textarea style="position: fixed; left: 40px; top: 40px">ab</textarea>
    <div id="editor" contenteditable="true"
      style="position: fixed; left: 40px; top: 140px; width: 400px; height: 30px; outline: 1px solid"></div>
    <div id="sent" style="position: fixed; left: 40px; top: 240px"></div>
    <script>
      const editor = document.getElementById('editor');
      const sent = document.getElementById('sent');
      let own = '';
      let caret = 0;
      const show = () => {
        editor.textContent = own;
        getSelection().collapse(editor.firstChild ?? editor, caret);
      };
      document.addEventListener('selectionchange', () => {
        const { anchorNode, anchorOffset } = getSelection();
        if (editor.textContent === own && anchorNode === editor.firstChild) {
          caret = anchorOffset;
        }
      });
      editor.addEventListener('beforeinput', event => {
        event.preventDefault();
        own = own.slice(0, caret) + event.data + own.slice(caret);
        caret += event.data.length;
        setTimeout(show);
      });
      editor.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
          event.preventDefault();
          sent.textContent = own;
          own = '';
          caret = 0;
          setTimeout(show);
        }
      });
    </script>`
  );
  const area = frame.locator('textarea');
  const editor = frame.locator('#editor');
  const label = page.locator('.jp-Dictation-draftLabel');
  const running = () =>
    page.evaluate(
      id => (window as any).jupyterapp.commands.isToggled(id),
      COMMAND
    );
  await area.click();
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowLeft');

  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  dictation.send({ type: 'draft', text: 'hello' });
  await expect(label).toHaveText('hello');
  const areaBox = (await area.boundingBox())!;
  const labelBox = (await label.boundingBox())!;
  expect(labelBox.x).toBeCloseTo(areaBox.x);
  expect(labelBox.y).toBeCloseTo(areaBox.y + areaBox.height);
  dictation.send({ type: 'text', text: 'hello' });
  dictation.send({ type: 'text', text: 'world' });
  await expect(area).toHaveValue('a hello worldb');

  // A click into the other field while dictation runs; its draft goes with the next click.
  await editor.click();
  dictation.send({ type: 'text', text: 'one' });
  dictation.send({ type: 'text', text: 'two' });
  await expect(editor).toHaveText('one two');
  dictation.send({ type: 'draft', text: 'three' });
  await expect(label).toHaveText('three');
  await editor.click();
  await expect(label).toHaveCount(0);

  await page.keyboard.press('Shift');
  expect(await running()).toBe(true);
  dictation.stopText = 'three';
  await page.keyboard.press('Enter');
  await expect(frame.locator('#sent')).toHaveText('one two three');
  await expect(editor).toHaveText('');
  expect(await running()).toBe(false);

  // The panel's stop button leaves the focus in the field, so the last words go there.
  await toggle(page);
  await page.locator('.jp-Dictation-panel:not(.jp-mod-stopped)').waitFor();
  dictation.stopText = 'four';
  await page.locator('.jp-Dictation-panelStop').click();
  await expect(editor).toHaveText('four');
  await expect(editor).toBeFocused();
  // With dictation stopped the page has its keys back.
  await page.keyboard.type('x');
  await expect(editor).toHaveText('fourx');

  // Started with the focus in the lab and the model still loading, then a click into the page.
  // The stopped panel, which asks for the focus on every frame, is gone by then.
  await expect(page.locator('.jp-Dictation-panel')).toHaveCount(0);
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  dictation.startStates = ['loading'];
  dictation.stopText = '';
  await toggle(page);
  await editor.click();
  await page.keyboard.press('y');
  await expect.poll(running).toBe(false);
  await expect(editor).toHaveText('fourx');
});

test('ACC-TEXT-31-NOTARGET: with nothing that takes text in focus, no notification carries the text, and exactly one says no active input', async ({
  page,
  dictation
}) => {
  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());

  dictation.send({ type: 'text', text: 'remember the milk' });
  dictation.send({ type: 'text', text: 'and eggs' });

  // Exactly one message for the whole dictation, and none carries the dictated text.
  await expect
    .poll(async () => {
      const messages = (await page.notifications).map(entry => entry.message);
      return {
        noActiveInput: messages.filter(message => message === 'No active input')
          .length,
        dictated: messages.filter(message =>
          /remember the milk|and eggs/.test(message)
        ).length
      };
    })
    .toEqual({ noActiveInput: 1, dictated: 0 });
});

test('ACC-MODEL-66-REALTIME: each text frame is written as it arrives while dictation runs, before any stop', async ({
  page,
  dictation
}) => {
  await page.evaluate(() =>
    (window as any).jupyterapp.commands.execute(
      'filebrowser:toggle-file-filter'
    )
  );
  const filter = page.locator(
    '.jp-FileBrowser input[placeholder="Filter files by name"]'
  );
  await filter.click();

  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  dictation.send({ type: 'text', text: 'first' });
  await expect(filter).toHaveValue('first');
  dictation.send({ type: 'text', text: 'second' });
  await expect(filter).toHaveValue('first second');

  // Both frames landed while dictation still ran: the panel shows and the page sent no stop.
  await expect(page.locator('.jp-Dictation-panel')).toBeVisible();
  expect(dictation.received).toEqual([START]);
});

test('DEF-TEXT-3-PUNCT: a frame that starts with a punctuation mark joins the text before it without a space', async ({
  page,
  dictation
}) => {
  await page.evaluate(() =>
    (window as any).jupyterapp.commands.execute(
      'filebrowser:toggle-file-filter'
    )
  );
  const filter = page.locator(
    '.jp-FileBrowser input[placeholder="Filter files by name"]'
  );
  await filter.click();

  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  // The server holds back the mark after the last word and sends it with the next frame, or alone at stop.
  for (const text of ['to welcome his gospel', '. Mister Quilter', '.']) {
    dictation.send({ type: 'text', text });
  }
  await expect(filter).toHaveValue('to welcome his gospel. Mister Quilter.');
});

test('ACC-MODEL-67-STREAM: the frames of one sentence spoken with breath pauses land as one sentence without inner full stops, each draft replaced by its final text', async ({
  page,
  dictation
}) => {
  await page.evaluate(() =>
    (window as any).jupyterapp.commands.execute(
      'filebrowser:toggle-file-filter'
    )
  );
  const filter = page.locator(
    '.jp-FileBrowser input[placeholder="Filter files by name"]'
  );
  await filter.click();
  const label = page.locator('.jp-Dictation-draftLabel');

  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  // As the server sends them after each decode of the running audio: the final text, then
  // the draft of the words heard and not final yet; the mark after the last final word
  // comes with the next final text.
  dictation.send({ type: 'draft', text: 'Mister Quilter is' });
  await expect(label).toHaveText('Mister Quilter is');
  await expect(filter).toHaveValue('');
  dictation.send({ type: 'text', text: 'Mister Quilter' });
  dictation.send({ type: 'draft', text: 'is the apostle' });
  await expect(label).toHaveText('is the apostle');
  await expect(filter).toHaveValue('Mister Quilter');
  dictation.send({ type: 'text', text: 'is the apostle' });
  dictation.send({ type: 'draft', text: ', and we' });
  await expect(label).toHaveText(', and we');
  await expect(filter).toHaveValue('Mister Quilter is the apostle');
  // The stop: the rest is final and the last draft is empty.
  dictation.send({ type: 'text', text: ', and we are glad.' });
  dictation.send({ type: 'draft', text: '' });
  await expect(filter).toHaveValue(
    'Mister Quilter is the apostle, and we are glad.'
  );
  await expect(label).toHaveCount(0);
});

test('ACC-TEXT-70-DRAFT: a draft shows in grey after the caret of the focused cell, the cell holds only final text, and a key press removes the draft', async ({
  page,
  tmpPath,
  dictation
}) => {
  const path = `${tmpPath}/draft.ipynb`;
  await page.contents.uploadContent(NOTEBOOK, 'text', path);
  await page.evaluate(async notebook => {
    await (window as any).jupyterapp.commands.execute('docmanager:open', {
      path: notebook,
      factory: 'Notebook',
      kernelPreference: { shouldStart: false }
    });
  }, path);
  const source = () =>
    page.evaluate(() =>
      (
        window as any
      ).jupyterapp.shell.currentWidget.content.activeCell.model.sharedModel.getSource()
    );
  const line = page.locator('.jp-Notebook .jp-Cell .cm-line').first();
  const draft = line.locator('.jp-Dictation-draft');

  await page.locator('.jp-Notebook .jp-Cell .cm-content').first().click();
  // The caret between "a" and "b".
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowLeft');
  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);

  dictation.send({ type: 'draft', text: 'hello wor' });
  await expect.poll(() => line.textContent()).toBe('a hello worb');
  expect(await draft.textContent()).toBe(' hello wor');
  expect(await source()).toBe('ab');
  // Grey: the draft is not in the colour of the cell's own text.
  const [grey, text] = await draft.evaluate(node => [
    getComputedStyle(node).color,
    getComputedStyle(node.parentElement!).color
  ]);
  expect(grey).not.toBe(text);

  // A draft that begins with a new line stays on the caret's row: the line does not grow and
  // reflow the document before the text is final, and the draft renders on one row.
  const lineHeight = async () => {
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(resolve))
      );
    });
    return (await line.boundingBox())!.height;
  };
  const height = await lineHeight();
  dictation.send({ type: 'draft', text: '\nGHOST' });
  await expect(draft).toHaveCount(1);
  expect(await lineHeight()).toBe(height);
  expect(await draft.evaluate(node => node.getClientRects().length)).toBe(1);
  await expect.poll(() => line.textContent()).toBe('a GHOSTb');
  expect(await source()).toBe('ab');

  // The final text is written; the draft after it holds what is still not final.
  dictation.send({ type: 'text', text: 'Hello,' });
  dictation.send({ type: 'draft', text: 'world' });
  await expect.poll(() => line.textContent()).toBe('a Hello, worldb');
  expect(await source()).toBe('a Hello,b');

  // The key stops dictation and is consumed: the draft goes and the cell keeps the final text.
  await page.keyboard.press('x');
  await expect(draft).toHaveCount(0);
  await expect
    .poll(() => dictation.received)
    .toEqual([START, { type: 'stop' }]);
  expect(await source()).toBe('a Hello,b');
});

test('ACC-TEXT-70-DRAFT: a draft shows in a label in the corner of the focused terminal and never reaches the shell', async ({
  page,
  tmpPath,
  dictation
}) => {
  await page.evaluate(async cwd => {
    await (window as any).jupyterapp.commands.execute('terminal:create-new', {
      cwd
    });
  }, tmpPath);
  await page.waitForFunction(
    () =>
      (window as any).jupyterapp.shell.currentWidget?.content?.session
        ?.connectionStatus === 'connected'
  );
  const terminal = page.locator('.jp-Terminal');
  await terminal.click();

  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  dictation.send({ type: 'text', text: 'touch' });
  dictation.send({ type: 'text', text: 'final.txt' });
  dictation.send({ type: 'draft', text: 'touch drafted.txt' });

  const label = page.locator('.jp-Dictation-draftLabel');
  await expect(label).toHaveText('touch drafted.txt');
  // The label's bottom right corner is the terminal's.
  const box = (await label.boundingBox())!;
  const around = (await terminal.boundingBox())!;
  expect(Math.abs(box.x + box.width - around.x - around.width)).toBeLessThan(2);
  expect(Math.abs(box.y + box.height - around.y - around.height)).toBeLessThan(
    2
  );
  expect(box.x).toBeGreaterThan(around.x);

  // The stop removes the label. Enter then runs the final "touch final.txt" alone: a draft
  // typed into the shell would have made the second file too.
  await toggle(page);
  await expect(label).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect
    .poll(() => page.contents.fileExists(`${tmpPath}/final.txt`), {
      timeout: 30000
    })
    .toBe(true);
  expect(await page.contents.fileExists(`${tmpPath}/drafted.txt`)).toBe(false);
});

test('ACC-TEXT-70-DRAFT: a draft shows in a label under the focused filter field, the field takes only final text, and the label goes when the field loses the focus', async ({
  page,
  tmpPath,
  dictation
}) => {
  await page.contents.uploadContent('', 'text', `${tmpPath}/notes draft.txt`);
  await page.contents.uploadContent('', 'text', `${tmpPath}/budget.txt`);
  await page.filebrowser.refresh();
  const items = page.locator('.jp-FileBrowser .jp-DirListing-item');
  await expect(items).toHaveCount(2);
  await page.evaluate(() =>
    (window as any).jupyterapp.commands.execute(
      'filebrowser:toggle-file-filter'
    )
  );
  const filter = page.locator(
    '.jp-FileBrowser input[placeholder="Filter files by name"]'
  );
  await filter.click();

  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  dictation.send({ type: 'draft', text: 'notes dra' });

  const label = page.locator('.jp-Dictation-draftLabel');
  await expect(label).toHaveText('notes dra');
  // Under the field, from its left edge.
  const box = (await label.boundingBox())!;
  const field = (await filter.boundingBox())!;
  expect(Math.abs(box.x - field.x)).toBeLessThan(2);
  expect(Math.abs(box.y - field.y - field.height)).toBeLessThan(2);
  // The draft is not in the field, and no input event filtered the list.
  await expect(filter).toHaveValue('');
  await expect(items).toHaveCount(2);

  dictation.send({ type: 'text', text: 'notes' });
  dictation.send({ type: 'draft', text: 'draft' });
  await expect(filter).toHaveValue('notes');
  await expect(label).toHaveText('draft');

  await filter.blur();
  await expect(label).toHaveCount(0);
  await expect(filter).toHaveValue('notes');
});

// DEF-TEXT-6-SCROLL: the text of one frame, and the draft after it; a first frame of one word
// and its draft fit on the caret row.
const FIRST = 'one';
const WORDS = 'the quick brown fox jumps over the lazy dog again and again';
const HEARD = 'and the words heard';

/**
 * DEF-TEXT-6-SCROLL: for the focused editor of the current widget, whether the caret row (the
 * character before the caret) and every box of the draft are inside the part of the page that
 * every clipping ancestor of the editor's scroller leaves visible, the scroll positions of those
 * ancestors, the document length and the focus; after the fonts and two animation frames.
 */
function measure(page: IJupyterLabPageFixture) {
  return page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(resolve))
    );
    const content = (window as any).jupyterapp.shell.currentWidget.content;
    const view = (content.activeCell?.editor ?? content.editor).editor;
    const area = { top: 0, left: 0, bottom: innerHeight, right: innerWidth };
    const scroll: number[] = [];
    let node: HTMLElement | null = view.scrollDOM;
    for (; node && node !== document.body; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.overflowX !== 'visible' || style.overflowY !== 'visible') {
        const box = node.getBoundingClientRect();
        const top = box.top + node.clientTop;
        const left = box.left + node.clientLeft;
        area.top = Math.max(area.top, top);
        area.left = Math.max(area.left, left);
        area.bottom = Math.min(area.bottom, top + node.clientHeight);
        area.right = Math.min(area.right, left + node.clientWidth);
        scroll.push(node.scrollTop, node.scrollLeft);
      }
    }
    const inside = (box: DOMRect) =>
      box.top >= area.top - 1 &&
      box.bottom <= area.bottom + 1 &&
      box.left >= area.left - 1 &&
      box.right <= area.right + 1;
    const draft = view.contentDOM.querySelector('.jp-Dictation-draft');
    return {
      caret: inside(view.coordsAtPos(view.state.selection.main.head, -1)),
      draft: draft ? Array.from(draft.getClientRects()).every(inside) : null,
      scroll: scroll.join(),
      length: view.state.doc.length as number,
      focus: view.hasFocus as boolean
    };
  });
}

/**
 * DEF-TEXT-6-SCROLL: the text frame FIRST, then 8 of WORDS, each followed by a draft frame, as
 * the server sends them; the measures before the start and after every frame.
 */
async function dictateFrames(
  page: IJupyterLabPageFixture,
  dictation: { received: unknown[]; send: (frame: object) => void }
) {
  const first = await measure(page);
  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  const after: Awaited<ReturnType<typeof measure>>[] = [];
  let length = first.length;
  for (const text of [FIRST, ...Array(8).fill(WORDS)]) {
    length += text.length + 1;
    dictation.send({ type: 'text', text });
    await expect.poll(async () => (await measure(page)).length).toBe(length);
    after.push(await measure(page));
    dictation.send({ type: 'draft', text: HEARD });
    await expect.poll(async () => (await measure(page)).draft).not.toBeNull();
    after.push(await measure(page));
  }
  return { first, after };
}

/**
 * DEF-TEXT-6-SCROLL: a notebook of 40 cells opened without a kernel; cell 30, a markdown or code
 * cell holding "Start", in edit mode with the caret at its end, and the notebook scrolled so
 * that the caret row is the last row of its visible area.
 */
async function openLongNotebook(
  page: IJupyterLabPageFixture,
  path: string,
  type: 'markdown' | 'code'
): Promise<void> {
  const cells = Array.from({ length: 40 }, (_, i) =>
    i === 30 && type === 'markdown'
      ? { cell_type: 'markdown', id: `c${i}`, metadata: {}, source: ['Start'] }
      : {
          cell_type: 'code',
          execution_count: null,
          id: `c${i}`,
          metadata: {},
          outputs: [],
          source: [i === 30 ? 'Start' : `line_${i} = ${i}`]
        }
  );
  await page.contents.uploadContent(
    JSON.stringify({ ...JSON.parse(NOTEBOOK), cells }),
    'text',
    path
  );
  await page.evaluate(async notebook => {
    await (window as any).jupyterapp.commands.execute('docmanager:open', {
      path: notebook,
      factory: 'Notebook',
      kernelPreference: { shouldStart: false }
    });
  }, path);
  await page.waitForFunction(
    () =>
      (window as any).jupyterapp.shell.currentWidget?.content?.widgets
        ?.length === 40
  );
  await page.evaluate(async () => {
    const notebook = (window as any).jupyterapp.shell.currentWidget.content;
    notebook.activeCellIndex = 30;
    notebook.mode = 'edit';
    await notebook.activeCell.ready;
    const view = notebook.activeCell.editor.editor;
    view.focus();
    view.dispatch({ selection: { anchor: view.state.doc.length } });
  });
  await measure(page);
  await page.evaluate(() => {
    const notebook = (window as any).jupyterapp.shell.currentWidget.content;
    const view = notebook.activeCell.editor.editor;
    const outer = notebook.node.querySelector('.jp-WindowedPanel-outer');
    const row = view.coordsAtPos(view.state.selection.main.head, -1);
    const box = outer.getBoundingClientRect();
    outer.scrollTop += row.bottom - (box.top + outer.clientHeight) + 2;
  });
}

const notebookScrollTop = (page: IJupyterLabPageFixture) =>
  page
    .locator('.jp-NotebookPanel .jp-WindowedPanel-outer')
    .evaluate(node => node.scrollTop);

const activeSource = (page: IJupyterLabPageFixture) =>
  page.evaluate(() =>
    (
      window as any
    ).jupyterapp.shell.currentWidget.content.activeCell.model.sharedModel.getSource()
  );

test('DEF-TEXT-6-SCROLL: dictated text that wraps past the last visible row of a notebook cell scrolls the notebook; the caret row and the draft stay in view after every frame', async ({
  page,
  tmpPath,
  dictation
}) => {
  await openLongNotebook(page, `${tmpPath}/long.ipynb`, 'markdown');
  const top = await notebookScrollTop(page);
  const { first, after } = await dictateFrames(page, dictation);

  expect(first.caret).toBe(true);
  expect(after.map(step => [step.caret, step.draft ?? true])).toEqual(
    after.map(() => [true, true])
  );
  // The first word and its draft fit on the caret row: nothing scrolled for them.
  expect([after[0].scroll, after[1].scroll]).toEqual([
    first.scroll,
    first.scroll
  ]);
  expect(await notebookScrollTop(page)).toBeGreaterThan(top);
  // The text, its place and the focus are those of dictation without the scroll.
  expect(await activeSource(page)).toBe(
    `Start ${FIRST}${` ${WORDS}`.repeat(8)}`
  );
  expect(after.every(step => step.focus)).toBe(true);
});

test('DEF-TEXT-6-SCROLL: dictated text that passes the right edge of a code cell that does not wrap scrolls the cell; the caret and the draft stay in view after every frame', async ({
  page,
  tmpPath,
  dictation
}) => {
  await openLongNotebook(page, `${tmpPath}/long.ipynb`, 'code');
  const scroller = page.locator(
    '.jp-Notebook .jp-Cell.jp-mod-active .cm-scroller'
  );
  const { first, after } = await dictateFrames(page, dictation);

  expect(first.caret).toBe(true);
  expect(after.map(step => [step.caret, step.draft ?? true])).toEqual(
    after.map(() => [true, true])
  );
  expect([after[0].scroll, after[1].scroll]).toEqual([
    first.scroll,
    first.scroll
  ]);
  expect(await scroller.evaluate(node => node.scrollLeft)).toBeGreaterThan(0);
  expect(await activeSource(page)).toBe(
    `Start ${FIRST}${` ${WORDS}`.repeat(8)}`
  );
  expect(after.every(step => step.focus)).toBe(true);
});

test('DEF-TEXT-6-SCROLL: dictated text that wraps past the last visible row of a file editor scrolls it; the caret row and the draft stay in view after every frame', async ({
  page,
  tmpPath,
  dictation
}) => {
  const path = `${tmpPath}/long.txt`;
  const lines = Array.from({ length: 200 }, (_, i) => `line ${i}`);
  await page.contents.uploadContent(lines.join('\n'), 'text', path);
  await page.evaluate(async file => {
    await (window as any).jupyterapp.commands.execute('docmanager:open', {
      path: file,
      factory: 'Editor'
    });
  }, path);
  await page.waitForFunction(
    () =>
      (window as any).jupyterapp.shell.currentWidget?.content?.editor?.editor
        ?.state.doc.lines === 200
  );
  await measure(page);
  // The caret at the end of the last row wholly inside the editor's scroller.
  const row = await page.evaluate(() => {
    const view = (window as any).jupyterapp.shell.currentWidget.content.editor
      .editor;
    view.focus();
    const bottom =
      view.scrollDOM.getBoundingClientRect().top + view.scrollDOM.clientHeight;
    let last = 1;
    while (
      view.coordsAtPos(view.state.doc.line(last + 1).to, -1)?.bottom <= bottom
    ) {
      last += 1;
    }
    view.dispatch({ selection: { anchor: view.state.doc.line(last).to } });
    return last;
  });
  const scroller = page.locator('.jp-FileEditor .cm-scroller');
  const { first, after } = await dictateFrames(page, dictation);

  expect(first.caret).toBe(true);
  expect(after.map(step => [step.caret, step.draft ?? true])).toEqual(
    after.map(() => [true, true])
  );
  expect([after[0].scroll, after[1].scroll]).toEqual([
    first.scroll,
    first.scroll
  ]);
  expect(await scroller.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  lines[row - 1] += ` ${FIRST}${` ${WORDS}`.repeat(8)}`;
  expect(
    await page.evaluate(() =>
      (
        window as any
      ).jupyterapp.shell.currentWidget.content.model.sharedModel.getSource()
    )
  ).toBe(lines.join('\n'));
  expect(after.every(step => step.focus)).toBe(true);
});

test('ACC-TEXT-85-PUNCTWORDS: final text with a spoken mark and a new line lands in a notebook cell and a terminal', async ({
  page,
  tmpPath,
  dictation
}) => {
  // A cell with no source, so the dictated text is the whole source
  const empty = JSON.stringify({
    ...JSON.parse(NOTEBOOK),
    cells: [
      {
        cell_type: 'code',
        execution_count: null,
        id: 'punctuation-cell',
        metadata: {},
        outputs: [],
        source: ['']
      }
    ]
  });
  const path = `${tmpPath}/punctuation.ipynb`;
  await page.contents.uploadContent(empty, 'text', path);
  await page.evaluate(async notebook => {
    await (window as any).jupyterapp.commands.execute('docmanager:open', {
      path: notebook,
      factory: 'Notebook',
      kernelPreference: { shouldStart: false }
    });
  }, path);
  const source = () =>
    page.evaluate(() =>
      (
        window as any
      ).jupyterapp.shell.currentWidget.content.activeCell.model.sharedModel.getSource()
    );
  await page.locator('.jp-Notebook .jp-Cell .cm-content').first().click();
  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);

  // The frames the server sends after it mapped "hello comma world new line next line": the
  // mark attaches to the word before it and the newline starts the next line.
  dictation.send({ type: 'text', text: 'hello' });
  dictation.send({ type: 'text', text: ', world' });
  dictation.send({ type: 'text', text: '\nnext line' });
  await expect.poll(source).toBe('hello, world\nnext line');

  // The same final text in a terminal: the mark stays in the file name and the newline runs the line
  await toggle(page);
  await expect
    .poll(() => dictation.received)
    .toEqual([START, { type: 'stop' }]);
  await page.evaluate(async cwd => {
    await (window as any).jupyterapp.commands.execute('terminal:create-new', {
      cwd
    });
  }, tmpPath);
  await page.waitForFunction(
    () =>
      (window as any).jupyterapp.shell.currentWidget?.content?.session
        ?.connectionStatus === 'connected'
  );
  await page.locator('.jp-Terminal').click();
  await toggle(page);
  await expect
    .poll(() => dictation.received)
    .toEqual([START, { type: 'stop' }, START]);
  dictation.send({ type: 'text', text: 'touch a,b.txt' });
  dictation.send({ type: 'text', text: '\n' });
  await expect
    .poll(() => page.contents.fileExists(`${tmpPath}/a,b.txt`), {
      timeout: 30000
    })
    .toBe(true);
});
