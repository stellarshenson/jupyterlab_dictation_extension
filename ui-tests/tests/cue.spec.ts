import { IJupyterLabPageFixture } from '@jupyterlab/galata';

import { expect, openFrame, START, test } from './fixtures';

const PANEL = '.jp-Dictation-panel';

interface IBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

const overlap = (a: IBox, b: IBox) =>
  a.x < b.x + b.width &&
  b.x < a.x + a.width &&
  a.y < b.y + b.height &&
  b.y < a.y + a.height;

// A box is read once the fonts are in, the panel has risen into place and two frames are drawn.
async function settle(page: IJupyterLabPageFixture): Promise<void> {
  await page.evaluate(async selector => {
    await document.fonts.ready;
    await Promise.all(
      document
        .querySelector(selector)
        ?.getAnimations()
        .map(animation => animation.finished) ?? []
    );
    await new Promise(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(resolve))
    );
  }, PANEL);
}

// The panel's place at an edge: 16 px from the bottom or the top edge of the work area, in the
// middle. The work area is a main-area widget's content, under its toolbar.
async function home(
  page: IJupyterLabPageFixture,
  edge: 'bottom' | 'top' = 'bottom'
): Promise<IBox> {
  const panel = (await page.locator(PANEL).boundingBox())!;
  const work = await page.evaluate(() => {
    const widget = (window as any).jupyterapp.shell.currentWidget;
    const box = (widget.content ?? widget).node.getBoundingClientRect();
    return { x: box.x, y: box.y, width: box.width, height: box.height };
  });
  return {
    x: work.x + (work.width - panel.width) / 2,
    y: edge === 'top' ? work.y + 16 : work.y + work.height - 16 - panel.height,
    width: panel.width,
    height: panel.height
  };
}

// 80 lines in one cell, taller than the window; opened without a kernel.
const NOTEBOOK = JSON.stringify({
  cells: [
    {
      cell_type: 'code',
      execution_count: null,
      id: 'long-cell',
      metadata: {},
      outputs: [],
      source: [Array.from({ length: 80 }, (_, i) => `line ${i + 1}`).join('\n')]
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

// The heights of the waveform bars in px: each line of the path with its two round ends, 3 px together.
const bars = (page: IJupyterLabPageFixture): Promise<number[]> =>
  page.locator(`${PANEL} .jp-Dictation-panelBars path`).evaluate(path =>
    path
      .getAttribute('d')!
      .slice(1)
      .split('M')
      .map(line => line.split(/[ V]/).map(Number))
      .map(([, top, bottom]) => bottom - top + 3)
  );
const FLAT = Array(25).fill(3);
const SILENT = Array(25).fill(0);
const LOW = [1, 1, 1, ...Array(22).fill(0)]; // sound in the three lowest pitch bands

async function toggle(page: IJupyterLabPageFixture): Promise<void> {
  await page.evaluate(() =>
    (window as any).jupyterapp.commands.execute('dictation:toggle')
  );
}

// WCAG 2 contrast of two computed colours, rgb(...) or rgba(...) as getComputedStyle gives them.
function contrast(a: string, b: string): number {
  const luminance = (colour: string) => {
    const [r, g, b] = colour
      .match(/[\d.]+/g)!
      .slice(0, 3)
      .map(Number);
    const channel = (value: number) => {
      const share = value / 255;
      return share <= 0.03928
        ? share / 12.92
        : ((share + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  };
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

test('ACC-CUE-82-NOLINE: while dictation runs the floating panel is the only cue, no line along the bottom edge of the top bar exists and the top bar keeps its look; the panel goes after the stop', async ({
  page,
  dictation
}) => {
  const panel = page.locator(PANEL);
  const top = page.locator('#jp-top-panel');
  // The top bar's own paint and box, which the running cue must not change.
  const appearance = () =>
    top.evaluate(node => {
      const style = getComputedStyle(node);
      const box = node.getBoundingClientRect();
      return {
        background: style.backgroundColor,
        box: [box.x, box.y, box.width, box.height]
      };
    });
  const idle = await appearance();
  await expect(panel).toHaveCount(0);

  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  await expect(panel).toBeVisible();

  // No line spans the top bar: none of its elements is 4 px tall or less along its bottom
  // edge, and the line element the cue had is nowhere.
  const lines = await top.evaluate(node => {
    const box = node.getBoundingClientRect();
    return Array.from(node.querySelectorAll('*')).filter(child => {
      const line = child.getBoundingClientRect();
      return (
        line.width >= box.width - 2 &&
        line.height > 0 &&
        line.height <= 4 &&
        Math.abs(line.bottom - box.bottom) <= 2
      );
    }).length;
  });
  expect(lines).toBe(0);
  expect(await page.locator('.jp-Dictation-line').count()).toBe(0);
  expect(await appearance()).toEqual(idle);

  await toggle(page);
  await expect(panel).toHaveCount(0, { timeout: 5000 });
});

test("ACC-CUE-92-V07LOOK DEF-CUE-13-BOXES: while dictation runs the panel has the look of mock-up V07 on the theme's error red in the light and the dark theme: the waveform, the bold time and the outlined stop button are white in the light theme and #111 in the dark theme, whatever the theme's --jp-layout-color0, with no box behind them and no border around the panel; the stopped panel is not red", async ({
  page,
  dictation
}) => {
  const panel = page.locator(PANEL);
  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  await expect(panel).toBeVisible();

  // Steel Dark's --jp-layout-color0 in both themes: their own values are the colours the
  // panel must have, so with them a panel that takes this variable would pass too.
  await page.evaluate(() =>
    document.documentElement.style.setProperty('--jp-layout-color0', '#252b32')
  );

  // The panel's computed styles, the theme's error red and --jp-layout-color0.
  const read = async () => {
    await settle(page);
    return panel.evaluate((node: HTMLElement) => {
      const probe = (value: string) => {
        const span = document.body.appendChild(document.createElement('span'));
        span.style.color = value;
        const colour = getComputedStyle(span).color;
        span.remove();
        return colour;
      };
      const style = (selector: string) =>
        getComputedStyle(node.querySelector(selector)!);
      const time = style('.jp-Dictation-panelTime');
      const stop = style('.jp-Dictation-panelStop');
      return {
        background: getComputedStyle(node).backgroundColor,
        error: probe('var(--jp-error-color1)'),
        layout: probe('var(--jp-layout-color0)'),
        parts: [
          style('.jp-Dictation-panelBars path').stroke,
          time.color,
          style('.jp-Dictation-panelStop path').fill
        ],
        fills: [
          style('.jp-Dictation-panelBars').backgroundColor,
          stop.backgroundColor
        ],
        outline: stop.border,
        weight: time.fontWeight,
        // The size with the border and inside it: equal, as the panel has no border.
        box: [node.offsetWidth, node.offsetHeight],
        inside: [node.clientWidth, node.clientHeight]
      };
    });
  };

  await page.theme.setLightTheme();
  const light = await read();
  await page.theme.setDarkTheme();
  const dark = await read();
  for (const [theme, colour] of [
    [light, 'rgb(255, 255, 255)'],
    [dark, 'rgb(17, 17, 17)']
  ] as const) {
    expect(theme.background).toBe(theme.error);
    expect(theme.layout).toBe('rgb(37, 43, 50)');
    // The waveform, the time and the stop icon.
    expect(theme.parts).toEqual(Array(3).fill(colour));
    expect(contrast(colour, theme.background)).toBeGreaterThanOrEqual(4.5);
    expect(theme.fills).toEqual(Array(2).fill('rgba(0, 0, 0, 0)'));
    expect(theme.outline).toBe(`1px solid ${colour}`);
    expect(theme.weight).toBe('600');
    expect(theme.box).toEqual([230, 40]);
    expect(theme.inside).toEqual([230, 40]);
  }
  expect(light.background).not.toBe(dark.background);

  // The red marks the on state: the stopped panel goes back to the surface colour.
  await toggle(page);
  await expect(panel.getByText('Stopped')).toBeVisible();
  const stopped = await panel.evaluate(
    node => getComputedStyle(node).backgroundColor
  );
  expect(stopped).not.toBe(dark.background);
});

test('ACC-CUE-73-PANEL: from status listening a floating panel shows the waveform, the time and a stop button; the waveform bars follow the level frames; the stop button stops dictation and keeps the focus; Stopped shows for 2 s, then the panel goes', async ({
  page,
  dictation
}) => {
  const panel = page.locator(PANEL);
  await page.evaluate(() =>
    (window as any).jupyterapp.commands.execute(
      'filebrowser:toggle-file-filter'
    )
  );
  const filter = page.locator(
    '.jp-FileBrowser input[placeholder="Filter files by name"]'
  );
  await filter.click();

  dictation.startStates = ['loading'];
  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  await expect(panel).toHaveCount(0);
  dictation.send({ type: 'status', state: 'listening' });
  await expect(panel).toBeVisible();
  await expect(panel.locator('.jp-Dictation-panelBars')).toBeVisible();
  await expect(panel.locator('.jp-Dictation-panelTime')).toHaveText(/^00:0\d$/);
  const stop = panel.getByRole('button', { name: 'Stop dictation' });
  await expect(stop).toBeVisible();
  expect(await bars(page)).toEqual(FLAT);

  dictation.send({ type: 'level', bands: [LOW, LOW] });
  await expect
    .poll(() => bars(page))
    .toEqual([28, 28, 28, ...Array(22).fill(3)]);
  dictation.send({ type: 'level', bands: [SILENT, SILENT] });
  await expect.poll(() => bars(page)).toEqual(FLAT);

  await settle(page);
  await stop.click();
  await expect
    .poll(() => dictation.received)
    .toEqual([START, { type: 'stop' }]);
  const stopped = Date.now();
  await expect(filter).toBeFocused();
  expect(
    await page.evaluate(() =>
      (window as any).jupyterapp.commands.isToggled('dictation:toggle')
    )
  ).toBe(false);
  await expect(panel.getByText('Stopped')).toBeVisible();
  await expect(panel.locator('.jp-Dictation-panelTime')).toBeHidden();
  await expect(stop).toBeHidden();
  await expect(panel).toHaveCount(0, { timeout: 5000 });
  const shown = Date.now() - stopped;
  expect(shown).toBeGreaterThan(1500);
  expect(shown).toBeLessThan(3500);
});

test('ACC-CUE-256-WAVE-LIVE ACC-CUE-257-WAVE-CPU DEF-CUE-59-TINY-MIC: with reduced motion on, while dictation runs a waveform 28 px high stands where the microphone glyph was; a low band raises left bars only, a high band right bars only, a full band is 28 px, silence is 3 px; the script of an animation frame takes under 1 ms; nothing is clipped at 100 minutes', async ({
  page,
  dictation
}) => {
  // The owner's operating system always asks for reduced motion; the waveform moves anyway.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(
    await page.evaluate(
      () => matchMedia('(prefers-reduced-motion: reduce)').matches
    )
  ).toBe(true);
  const panel = page.locator(PANEL);
  const wave = panel.locator('.jp-Dictation-panelBars');

  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  await expect(wave).toBeVisible();
  await expect(panel.locator('.jp-Dictation-panelGlyph:visible')).toHaveCount(
    0
  );
  expect((await wave.boundingBox())!.height).toBe(28);
  expect(await bars(page)).toEqual(FLAT);

  dictation.send({ type: 'level', bands: [LOW, LOW] });
  await expect
    .poll(() => bars(page))
    .toEqual([28, 28, 28, ...Array(22).fill(3)]);
  const high = [...LOW].reverse();
  dictation.send({ type: 'level', bands: [high, high] });
  await expect
    .poll(() => bars(page))
    .toEqual([...Array(22).fill(3), 28, 28, 28]);
  dictation.send({ type: 'level', bands: [SILENT, SILENT] });
  await expect.poll(() => bars(page)).toEqual(FLAT);

  // The script time of every animation frame callback of the page, while the bars move.
  const running = page.evaluate(async () => {
    const native = window.requestAnimationFrame.bind(window);
    let spent = 0;
    window.requestAnimationFrame = callback =>
      native(time => {
        const start = performance.now();
        callback(time);
        spent += performance.now() - start;
      });
    let frames = 0;
    const end = performance.now() + 2000;
    while (performance.now() < end) {
      await new Promise(resolve => native(resolve));
      frames += 1;
    }
    window.requestAnimationFrame = native;
    return spent / frames;
  });
  for (let i = 0; i < 20; i++) {
    dictation.send({ type: 'level', bands: i % 2 ? [LOW, high] : [high, LOW] });
    await page.waitForTimeout(100);
  }
  const spent = await running;
  expect(spent).toBeGreaterThan(0);
  expect(spent).toBeLessThan(1);

  // From 100 minutes on the time is wider: each part stays inside the panel, clear of the next.
  await page.evaluate(() => {
    const now = Date.now.bind(Date);
    Date.now = () => now() + 6000000;
  });
  await expect(panel.locator('.jp-Dictation-panelTime')).toHaveText(
    /^100:\d\d$/
  );
  await settle(page);
  const [box, bands, time, stop] = await Promise.all(
    [
      panel,
      wave,
      panel.locator('.jp-Dictation-panelTime'),
      panel.locator('.jp-Dictation-panelStop')
    ].map(async part => (await part.boundingBox())!)
  );
  expect([box.width, box.height]).toEqual([230, 40]);
  expect(bands.x).toBeGreaterThanOrEqual(box.x + 12);
  expect(bands.x + bands.width).toBeLessThanOrEqual(time.x);
  expect(time.x + time.width).toBeLessThanOrEqual(stop.x);
  expect(time.height).toBeLessThan(28); // one line
  expect(stop.width).toBe(24);
  expect(stop.x + stop.width).toBeLessThanOrEqual(box.x + box.width - 8);
});

test('ACC-CUE-74-CLEAR: in a notebook a click through the panel beside the waveform reaches the line under it; the panel then leaves that caret line and the draft for the top edge, and comes back when the caret goes up; a click on the panel top row above the visible stop button stops dictation and moves no caret', async ({
  page,
  tmpPath,
  dictation
}) => {
  const path = `${tmpPath}/long.ipynb`;
  await page.contents.uploadContent(NOTEBOOK, 'text', path);
  await page.evaluate(async notebook => {
    await (window as any).jupyterapp.commands.execute('docmanager:open', {
      path: notebook,
      factory: 'Notebook',
      kernelPreference: { shouldStart: false }
    });
  }, path);
  const lines = page.locator('.jp-Notebook .cm-line');
  await expect(lines.first()).toBeVisible();
  const panel = page.locator(PANEL);
  const caretLine = () =>
    page.evaluate(() => {
      const editor = (window as any).jupyterapp.shell.currentWidget.content
        .activeCell.editor;
      return editor.hasFocus()
        ? editor.getLine(editor.getCursorPosition().line)
        : null;
    });

  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  await expect(panel).toBeVisible();
  await settle(page);
  const place = (await panel.boundingBox())!;
  expect(place).toEqual(await home(page));

  // Next to the waveform, the click passes the panel and puts the caret on the line under it.
  const point = { x: place.x + 20, y: place.y + place.height / 2 };
  const under = await page.evaluate(
    ({ x, y }) =>
      document.elementFromPoint(x, y)?.closest('.cm-line')?.textContent,
    point
  );
  expect(under).toMatch(/^line \d+$/);
  await page.mouse.click(point.x, point.y);
  await expect.poll(caretLine).toBe(under);
  expect(dictation.received).toEqual([START]);

  // That caret line is in the panel's place: the panel moves to the top edge.
  const line = lines.filter({ hasText: new RegExp(`^${under}$`) });
  await settle(page);
  const moved = (await panel.boundingBox())!;
  expect(overlap(place, (await line.boundingBox())!)).toBe(true);
  expect(overlap(moved, (await line.boundingBox())!)).toBe(false);
  expect(moved.y).toBeLessThan(place.y - 200);
  // The top place is under the notebook toolbar.
  const toolbar = page.locator('.jp-NotebookPanel-toolbar');
  expect(overlap(moved, (await toolbar.boundingBox())!)).toBe(false);

  dictation.send({ type: 'draft', text: 'words heard and not final yet' });
  const draft = page.locator('.jp-Notebook .jp-Dictation-draft');
  await expect(draft).toBeVisible();
  await settle(page);
  expect(
    overlap((await panel.boundingBox())!, (await draft.boundingBox())!)
  ).toBe(false);

  // A caret on the first line leaves the place at the bottom clear again.
  await lines.first().click({ position: { x: 5, y: 5 } });
  await expect.poll(caretLine).toBe('line 1');
  await settle(page);
  const back = (await panel.boundingBox())!;
  expect(back).toEqual(place);
  expect(overlap(back, (await lines.first().boundingBox())!)).toBe(false);

  // The stop button's click area spans the panel's height: 6 px outside the visible 24 px
  // button on each side, and on the panel's top and bottom pixel rows above and below it,
  // the point is the button's, not the line under the panel.
  const stop = panel.getByRole('button', { name: 'Stop dictation' });
  const button = (await stop.boundingBox())!;
  expect([button.width, button.height]).toEqual([24, 24]);
  const centre = { x: button.x + 12, y: button.y + 12 };
  const ring = [
    { x: centre.x, y: Math.ceil(back.y) },
    { x: centre.x, y: Math.ceil(back.y + back.height) - 1 },
    { x: centre.x, y: button.y - 6 },
    { x: centre.x, y: button.y + 30 },
    { x: button.x - 6, y: centre.y },
    { x: button.x + 30, y: centre.y }
  ];
  expect(
    await stop.evaluate(
      (node, points) =>
        points.map(({ x, y }) => document.elementFromPoint(x, y) === node),
      ring
    )
  ).toEqual([true, true, true, true, true, true]);
  const cursor = () =>
    page.evaluate(() => {
      const editor = (window as any).jupyterapp.shell.currentWidget.content
        .activeCell.editor;
      return editor.hasFocus() ? editor.getCursorPosition() : null;
    });
  const before = await cursor();
  expect(before).toEqual({ line: 0, column: expect.any(Number) });
  await page.mouse.click(ring[0].x, ring[0].y);
  await expect
    .poll(() => dictation.received)
    .toEqual([START, { type: 'stop' }]);
  expect(await cursor()).toEqual(before);
});

test('ACC-CUE-74-CLEAR: in a file editor the panel leaves every row of the line being written clear while dictated text wraps it past the bottom place', async ({
  page,
  tmpPath,
  dictation
}) => {
  const path = `${tmpPath}/notes.txt`;
  await page.contents.uploadContent(
    Array.from({ length: 150 }, (_, i) => `text line ${i + 1}`).join('\n'),
    'text',
    path
  );
  await page.evaluate(async file => {
    await (window as any).jupyterapp.commands.execute('docmanager:open', {
      path: file,
      factory: 'Editor'
    });
  }, path);
  await expect(page.locator('.jp-FileEditor .cm-line').first()).toBeVisible();
  const panel = page.locator(PANEL);

  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  await expect(panel).toBeVisible();
  await settle(page);
  const place = (await panel.boundingBox())!;

  // A click right of the last line above the bottom place puts the caret at its end, in the
  // lower half of the work area: the panel goes to the top edge (ACC-CUE-93-OPPOSITE).
  const above = await page.evaluate(top => {
    const line = Array.from(
      document.querySelectorAll('.jp-FileEditor .cm-line')
    )
      .filter(node => node.getBoundingClientRect().bottom <= top)
      .pop()!;
    const box = line.getBoundingClientRect();
    return {
      x: box.right - 3,
      y: box.top + box.height / 2,
      text: line.textContent
    };
  }, place.y);
  await page.mouse.click(above.x, above.y);
  const line = page
    .locator('.jp-FileEditor .cm-line')
    .filter({ hasText: new RegExp(`^${above.text}( |$)`) });
  await settle(page);
  expect(await panel.boundingBox()).toEqual(await home(page, 'top'));

  // Text arrives until the line reaches under the bottom place; the editor keeps the caret
  // row in view (DEF-TEXT-6-SCROLL), so the line ends at most at the bottom of the work area.
  const length = () => line.evaluate(node => node.textContent!.length);
  let box = (await line.boundingBox())!;
  for (let i = 0; i < 30 && box.y + box.height < place.y + place.height; i++) {
    const written = await length();
    dictation.send({
      type: 'text',
      text: 'More words arrive as the user speaks on, one sentence after another.'
    });
    await expect.poll(length).toBeGreaterThan(written);
    await settle(page);
    box = (await line.boundingBox())!;
    expect(overlap((await panel.boundingBox())!, box)).toBe(false);
  }
  expect(box.y).toBeLessThan(place.y);
  expect(box.y + box.height).toBeGreaterThanOrEqual(place.y + place.height);
  expect(dictation.received).toEqual([START]);
});

test('ACC-CUE-74-CLEAR: in a file editor the panel leaves the rows after the caret clear when the caret is on an upper row of a line that wraps into the panel place, and the caret row when that line reaches every place', async ({
  page,
  tmpPath,
  dictation
}) => {
  // Ten short lines, then one line that wraps from under the top place past the bottom edge.
  const path = `${tmpPath}/wrapped.txt`;
  const sentence =
    'More words arrive as the user speaks on, one sentence after another. ';
  await page.contents.uploadContent(
    [
      ...Array.from({ length: 10 }, (_, i) => `text line ${i + 1}`),
      sentence
    ].join('\n'),
    'text',
    path
  );
  await page.evaluate(async file => {
    await (window as any).jupyterapp.commands.execute('docmanager:open', {
      path: file,
      factory: 'Editor'
    });
  }, path);
  const line = page.locator('.jp-FileEditor .cm-line').nth(10);
  await expect(line).toBeVisible();
  // The line grows until it ends 300 px past the bottom of the work area, so it reaches the
  // bottom place before and after the scroll below, at any window size.
  await page.evaluate(text => {
    const content = (window as any).jupyterapp.shell.currentWidget.content;
    const view = content.editor.editor;
    const bottom = content.node.getBoundingClientRect().bottom + 300;
    const long = () =>
      view.dom.querySelectorAll('.cm-line')[10].getBoundingClientRect();
    for (let i = 0; i < 200 && long().bottom < bottom; i++) {
      view.dispatch({
        changes: { from: view.state.doc.length, insert: text.repeat(10) }
      });
    }
  }, sentence);
  const panel = page.locator(PANEL);

  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  await expect(panel).toBeVisible();
  await settle(page);
  const place = (await panel.boundingBox())!;

  // The caret at the start of the long line's first row; the rest of the line follows it.
  await line.click({ position: { x: 5, y: 5 } });
  const length = () => line.evaluate(node => node.textContent!.length);
  const written = await length();
  dictation.send({ type: 'text', text: 'Notes first.' });
  await expect.poll(length).toBeGreaterThan(written);
  await settle(page);

  // The row of the last word written, across the editor.
  const caretRow = () =>
    page.evaluate(() => {
      const view = (window as any).jupyterapp.shell.currentWidget.content.editor
        .editor;
      const row = view.coordsAtPos(view.state.selection.main.head, -1);
      const box = view.dom.getBoundingClientRect();
      return {
        x: box.x,
        width: box.width,
        y: row.top,
        height: row.bottom - row.top
      };
    });
  let box = (await line.boundingBox())!;
  // The caret row is clear of the panel's place; only later rows of its line reach into it.
  expect(overlap(place, await caretRow())).toBe(false);
  expect(overlap(place, box)).toBe(true);
  const top = (await panel.boundingBox())!;
  expect(overlap(top, box)).toBe(false);

  // Scrolled down, the line reaches every place; the caret goes to its row in the panel's place,
  // which the panel then leaves clear.
  await page
    .locator('.jp-FileEditor .cm-scroller')
    .evaluate(node => (node.scrollTop += 300));
  box = (await line.boundingBox())!;
  await page.mouse.click(box.x + 10, place.y + place.height / 2);
  await settle(page);
  box = (await line.boundingBox())!;
  const row = await caretRow();
  expect(overlap(top, box)).toBe(true);
  expect(overlap(place, row)).toBe(true);
  expect(overlap((await panel.boundingBox())!, row)).toBe(false);
  expect(dictation.received).toEqual([START]);
});

test('ACC-CUE-74-CLEAR: when one dictated line reaches every panel place, the panel still leaves the caret row and the draft clear', async ({
  page,
  tmpPath,
  dictation
}) => {
  test.setTimeout(120000);
  const path = `${tmpPath}/one-line.txt`;
  await page.contents.uploadContent('Notes from the meeting.', 'text', path);
  await page.evaluate(async file => {
    await (window as any).jupyterapp.commands.execute('docmanager:open', {
      path: file,
      factory: 'Editor'
    });
  }, path);
  const line = page.locator('.jp-FileEditor .cm-line').first();
  await expect(line).toBeVisible();
  const panel = page.locator(PANEL);
  const draft = page.locator('.jp-FileEditor .jp-Dictation-draft');

  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  await expect(panel).toBeVisible();
  await settle(page);
  const place = (await panel.boundingBox())!;
  const workTop = await page.evaluate(
    () =>
      (
        window as any
      ).jupyterapp.shell.currentWidget.node.getBoundingClientRect().y
  );
  // A click right of the one line puts the caret at its end.
  const start = (await line.boundingBox())!;
  await page.mouse.click(start.x + start.width - 3, start.y + start.height / 2);

  // The row of the last word written, across the editor.
  const caretRow = () =>
    page.evaluate(() => {
      const view = (window as any).jupyterapp.shell.currentWidget.content.editor
        .editor;
      const row = view.coordsAtPos(view.state.selection.main.head, -1);
      const box = view.dom.getBoundingClientRect();
      return {
        x: box.x,
        width: box.width,
        y: row.top,
        height: row.bottom - row.top
      };
    });
  const length = () => line.evaluate(node => node.textContent!.length);

  // Text and a draft arrive until the caret row has passed the panel's place.
  let row = await caretRow();
  for (let i = 0; i < 60 && row.y < place.y + place.height; i++) {
    const written = await length();
    dictation.send({
      type: 'text',
      text: 'More words arrive as the user speaks on, one sentence after another. More words arrive as the user speaks on, one sentence after another.'
    });
    await expect.poll(length).toBeGreaterThan(written);
    dictation.send({ type: 'draft', text: 'and the words heard' });
    await expect(draft).toBeVisible();
    await settle(page);
    row = await caretRow();
    const box = (await panel.boundingBox())!;
    expect(overlap(box, row)).toBe(false);
    expect(overlap(box, (await draft.boundingBox())!)).toBe(false);
    // Until the line ends in the bottom place the panel stays there, also with the caret in
    // the lower half (ACC-CUE-93-OPPOSITE): the line is in the top place.
    const whole = (await line.boundingBox())!;
    if (whole.y + whole.height <= place.y) {
      expect(box).toEqual(place);
    }
  }
  // The line reaches from the top place over the left place into the panel's own place.
  const reached = (await line.boundingBox())!;
  expect(reached.y).toBeLessThan(workTop + 16 + place.height);
  expect(reached.y + reached.height).toBeGreaterThan(place.y + place.height);
  expect(row.y).toBeGreaterThanOrEqual(place.y + place.height);
  expect(dictation.received).toEqual([START]);
});

test('ACC-CUE-74-CLEAR: at a terminal full of output the panel leaves the cursor line at the bottom and the draft label clear', async ({
  page,
  tmpPath,
  dictation
}) => {
  // The command's result, the terminal widget, is not sent back: it is too deep to serialize.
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
  await page.keyboard.type('seq 1 200');
  await page.keyboard.press('Enter');
  // The prompt after the output is on the last row.
  await page.waitForFunction(() => {
    const term = (window as any).jupyterapp.shell.currentWidget.content._term;
    return (
      term.buffer.active.baseY > 0 &&
      term.buffer.active.cursorY === term.rows - 1
    );
  });
  // The cursor line from xterm's own rows, across the terminal.
  const cursorLine = () =>
    page.evaluate(() => {
      const widget = (window as any).jupyterapp.shell.currentWidget.content;
      const screen = widget.node
        .querySelector('.xterm-screen')
        .getBoundingClientRect();
      const box = widget.node.getBoundingClientRect();
      const height = screen.height / widget._term.rows;
      return {
        x: box.x,
        width: box.width,
        y: screen.y + widget._term.buffer.active.cursorY * height,
        height
      };
    });
  const panel = page.locator(PANEL);

  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  await expect(panel).toBeVisible();
  await settle(page);
  const row = await cursorLine();
  expect(overlap(await home(page), row)).toBe(true);
  const box = (await panel.boundingBox())!;
  expect(overlap(box, row)).toBe(false);

  dictation.send({ type: 'draft', text: 'words heard and not final yet' });
  const label = page.locator('.jp-Dictation-draftLabel');
  await expect(label).toBeVisible();
  await settle(page);
  expect(
    overlap((await panel.boundingBox())!, (await label.boundingBox())!)
  ).toBe(false);
  expect(overlap((await panel.boundingBox())!, row)).toBe(false);
});

test('ACC-CUE-74-CLEAR: the panel leaves a focused input field in its place and the draft label under it clear', async ({
  page,
  dictation
}) => {
  // A text field at the bottom of the work area, as a form widget in a notebook output is.
  await page.evaluate(() => {
    const work = (
      window as any
    ).jupyterapp.shell.currentWidget.node.getBoundingClientRect();
    const field = document.createElement('input');
    field.type = 'text';
    field.className = 'dictation-test-field';
    field.style.cssText = `position: fixed; left: ${work.x + work.width / 2 - 150}px; top: ${work.bottom - 60}px; width: 300px; height: 24px`;
    document.body.appendChild(field);
    field.focus();
  });
  const field = page.locator('.dictation-test-field');
  await expect(field).toBeFocused();
  const panel = page.locator(PANEL);

  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  await expect(panel).toBeVisible();
  await settle(page);
  const fieldBox = (await field.boundingBox())!;
  expect(overlap(await home(page), fieldBox)).toBe(true);
  expect(overlap((await panel.boundingBox())!, fieldBox)).toBe(false);

  dictation.send({ type: 'draft', text: 'notes dra' });
  const label = page.locator('.jp-Dictation-draftLabel');
  await expect(label).toBeVisible();
  await settle(page);
  expect(
    overlap((await panel.boundingBox())!, (await label.boundingBox())!)
  ).toBe(false);
  await expect(field).toBeFocused();
});

test('ACC-CUE-93-OPPOSITE: in a notebook cell the panel is at the top edge while the caret is in the lower half of the work area and at the bottom edge while it is in the upper half', async ({
  page,
  tmpPath,
  dictation
}) => {
  const path = `${tmpPath}/long.ipynb`;
  await page.contents.uploadContent(NOTEBOOK, 'text', path);
  await page.evaluate(async notebook => {
    await (window as any).jupyterapp.commands.execute('docmanager:open', {
      path: notebook,
      factory: 'Notebook',
      kernelPreference: { shouldStart: false }
    });
  }, path);
  await expect(page.locator('.jp-Notebook .cm-line').first()).toBeVisible();
  const panel = page.locator(PANEL);

  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  await expect(panel).toBeVisible();

  // Puts the caret on the first line below a share of the work area's height; 0.3 and 0.7 are
  // clear of every place of the panel. Gives the middle of the caret row as a share.
  const caretAt = async (share: number) => {
    const line = await page.evaluate(wanted => {
      const work = (
        window as any
      ).jupyterapp.shell.currentWidget.content.node.getBoundingClientRect();
      const node = Array.from(
        document.querySelectorAll('.jp-Notebook .cm-line')
      ).find(
        item =>
          item.getBoundingClientRect().top > work.top + wanted * work.height
      )!;
      const box = node.getBoundingClientRect();
      return {
        x: box.left + 5,
        y: box.top + box.height / 2,
        text: node.textContent
      };
    }, share);
    await page.mouse.click(line.x, line.y);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const editor = (window as any).jupyterapp.shell.currentWidget.content
            .activeCell.editor;
          return editor.hasFocus()
            ? editor.getLine(editor.getCursorPosition().line)
            : null;
        })
      )
      .toBe(line.text);
    await settle(page);
    return page.evaluate(() => {
      const content = (window as any).jupyterapp.shell.currentWidget.content;
      const view = content.activeCell.editor.editor;
      const row = view.coordsAtPos(view.state.selection.main.head, -1);
      const work = content.node.getBoundingClientRect();
      return ((row.top + row.bottom) / 2 - work.top) / work.height;
    });
  };

  expect(await caretAt(0.7)).toBeGreaterThan(0.5);
  expect(await panel.boundingBox()).toEqual(await home(page, 'top'));
  expect(await caretAt(0.3)).toBeLessThan(0.5);
  expect(await panel.boundingBox()).toEqual(await home(page, 'bottom'));
  expect(dictation.received).toEqual([START]);
});

test('ACC-CUE-93-OPPOSITE: in a terminal the panel is at the top edge while the cursor line is in the lower half of the work area and at the bottom edge while it is in the upper half', async ({
  page,
  tmpPath,
  dictation
}) => {
  // The command's result, the terminal widget, is not sent back: it is too deep to serialize.
  await page.evaluate(async cwd => {
    await (window as any).jupyterapp.commands.execute('terminal:create-new', {
      cwd
    });
  }, tmpPath);
  // Connected, with the shell's prompt shown.
  await page.waitForFunction(() => {
    const content = (window as any).jupyterapp.shell.currentWidget?.content;
    return (
      content?.session?.connectionStatus === 'connected' &&
      content._term?.buffer.active.cursorX > 0
    );
  });
  await page.locator('.jp-Terminal').click();
  const panel = page.locator(PANEL);

  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  await expect(panel).toBeVisible();

  // Puts the cursor on the row at a share of the terminal's rows with the escape sequence a
  // full-screen program uses; a key press would stop dictation. 0.3 and 0.7 are clear of
  // every place of the panel. Gives the middle of the cursor line as a share of the work area.
  const cursorAt = async (share: number) => {
    await page.evaluate(async wanted => {
      const term = (window as any).jupyterapp.shell.currentWidget.content._term;
      const row = Math.round(term.rows * wanted);
      await new Promise<void>(resolve =>
        term.write(`\x1b[${row};1H`, () => resolve())
      );
    }, share);
    await settle(page);
    return page.evaluate(() => {
      const content = (window as any).jupyterapp.shell.currentWidget.content;
      const screen = content.node
        .querySelector('.xterm-screen')
        .getBoundingClientRect();
      const work = content.node.getBoundingClientRect();
      const { rows, buffer } = content._term;
      const middle = ((buffer.active.cursorY + 0.5) * screen.height) / rows;
      return (screen.y + middle - work.y) / work.height;
    });
  };

  expect(await cursorAt(0.7)).toBeGreaterThan(0.5);
  expect(await panel.boundingBox()).toEqual(await home(page, 'top'));
  expect(await cursorAt(0.3)).toBeLessThan(0.5);
  expect(await panel.boundingBox()).toEqual(await home(page, 'bottom'));
  expect(dictation.received).toEqual([START]);
});

test('DEF-CUE-63-FRAME-COVER: with the focus in a text field of a same-origin page in a lab tab the panel leaves the field clear, at the top edge for a field at the bottom of the page and at the bottom edge for one at the top', async ({
  page,
  dictation
}) => {
  // At the bottom both fields reach into the bottom place of the panel, 16 to 56 px up.
  const style = 'position: fixed; left: 10%; width: 80%; height: 20px;';
  const frame = await openFrame(
    page,
    ['top', 'bottom']
      .map(
        edge => `<div id="${edge}-div" contenteditable="true"
          style="${style} ${edge}: 4px; outline: 1px solid">message</div>
          <textarea id="${edge}-textarea"
          style="${style} ${edge}: 34px">message</textarea>`
      )
      .join('')
  );
  const panel = page.locator(PANEL);
  await frame.locator('#bottom-div').click();

  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([START]);
  await expect(panel).toBeVisible();

  for (const kind of ['div', 'textarea']) {
    for (const [edge, opposite] of [
      ['bottom', 'top'],
      ['top', 'bottom']
    ] as const) {
      const field = frame.locator(`#${edge}-${kind}`);
      await field.click();
      await expect(field).toBeFocused();
      await settle(page);
      const fieldBox = (await field.boundingBox())!;
      const panelBox = (await panel.boundingBox())!;
      expect(overlap(await home(page, edge), fieldBox)).toBe(true);
      expect(overlap(panelBox, fieldBox)).toBe(false);
      expect(panelBox).toEqual(await home(page, opposite));

      // The draft at the field, in the window, clear of the field and of the panel.
      dictation.send({ type: 'draft', text: 'notes dra' });
      const label = page.locator('.jp-Dictation-draftLabel');
      await expect(label).toBeInViewport({ ratio: 1 });
      await settle(page);
      const labelBox = (await label.boundingBox())!;
      expect(labelBox.x).toBeCloseTo(fieldBox.x);
      expect(
        Math.min(
          Math.abs(labelBox.y - fieldBox.y - fieldBox.height),
          Math.abs(labelBox.y + labelBox.height - fieldBox.y)
        )
      ).toBeLessThan(1);
      expect(overlap((await panel.boundingBox())!, labelBox)).toBe(false);
    }
  }
  expect(dictation.received).toEqual([START]);
});

test('ACC-PAUSE-245-PAUSE-TTS ACC-PAUSE-246-RESUME-TTS ACC-PAUSE-247-PAUSE-CUE: dictation pauses while the player plays, shows Paused, resumes when playback ends and writes the next text; stopping while paused leaves it stopped', async ({
  page,
  audio,
  dictation
}) => {
  const panel = page.locator(PANEL);
  const running = () =>
    page.evaluate(() =>
      (window as any).jupyterapp.commands.isToggled('dictation:toggle')
    );
  const pausedClass = () =>
    panel.evaluate(node => node.classList.contains('jp-mod-paused'));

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
  await expect(panel).toBeVisible();
  const runningBg = await panel.evaluate(
    node => getComputedStyle(node).backgroundColor
  );
  await expect(
    panel.getByRole('button', { name: 'Stop dictation' })
  ).toBeVisible();

  // Playback starts: the poll pauses dictation without stopping it.
  dictation.send({ type: 'draft', text: 'still dictating' });
  await audio.setPlayer({ playing: ['reply.wav'] });
  await expect
    .poll(() => dictation.received)
    .toEqual([START, { type: 'stop' }]);
  const paused = await panel.evaluate(node => {
    const style = getComputedStyle(node);
    const display = (selector: string) => {
      const child = node.querySelector(selector);
      return child ? getComputedStyle(child).display : '';
    };
    return {
      paused: node.classList.contains('jp-mod-paused'),
      stopped: node.classList.contains('jp-mod-stopped'),
      background: style.backgroundColor,
      pausedText: node.textContent?.includes('Paused') ?? false,
      bars: display('.jp-Dictation-panelBars'),
      time: display('.jp-Dictation-panelTime')
    };
  });
  expect(paused).toMatchObject({
    paused: true,
    stopped: false,
    pausedText: true,
    bars: 'none',
    time: 'none'
  });
  expect(paused.background).not.toBe(runningBg);
  await expect(panel.getByText('Paused')).toBeVisible();
  await expect(panel.locator('.jp-Dictation-panelPausedGlyph')).toBeVisible();
  await expect(panel.locator('.jp-Dictation-panelTime')).toBeHidden();
  await expect(panel.locator('.jp-Dictation-panelBars')).toBeHidden();
  await expect(
    panel.getByRole('button', { name: 'Stop dictation' })
  ).toBeVisible();
  expect(await running()).toBe(true);
  expect(
    await page.evaluate(() =>
      (window as any).jupyterapp.commands.caption('dictation:toggle')
    )
  ).toBe('Stop dictation');
  expect(await audio.isOn()).toBe(false);
  expect(await audio.calls()).toEqual(['audio:enable', 'audio:disable']);
  await expect(page.locator('.jp-Dictation-draftLabel')).toHaveCount(0);
  expect(await filter.inputValue()).toBe('');

  // Playback ends: a new session starts, the running cue returns and new text is written.
  await audio.setPlayer({});
  await expect
    .poll(() => dictation.received)
    .toEqual([START, { type: 'stop' }, START]);
  await expect
    .poll(() => audio.calls())
    .toEqual(['audio:enable', 'audio:disable', 'audio:enable']);
  expect(await running()).toBe(true);
  await expect.poll(pausedClass).toBe(false);
  expect(
    await panel.evaluate(node => getComputedStyle(node).backgroundColor)
  ).toBe(runningBg);
  await expect(panel.locator('.jp-Dictation-panelTime')).toBeVisible();
  await expect(panel.locator('.jp-Dictation-panelBars')).toBeVisible();
  dictation.send({ type: 'text', text: 'after playback' });
  await expect.poll(() => filter.inputValue()).toBe('after playback');

  // Stopping while paused with the panel stop button stops dictation; playback end starts nothing.
  await audio.setPlayer({ playing: ['reply.wav'] });
  await expect
    .poll(() => dictation.received)
    .toEqual([START, { type: 'stop' }, START, { type: 'stop' }]);
  await expect.poll(pausedClass).toBe(true);
  await panel.getByRole('button', { name: 'Stop dictation' }).click();
  await expect.poll(running).toBe(false);
  await expect(panel.getByText('Stopped')).toBeVisible();
  expect(await audio.isOn()).toBe(false);
  const received = [...dictation.received];
  await audio.setPlayer({});
  await page.waitForTimeout(500);
  expect(await running()).toBe(false);
  expect(dictation.received).toEqual(received);

  // Stopping while paused through the toggle does the same.
  await toggle(page);
  await expect.poll(() => dictation.received).toEqual([...received, START]);
  await audio.setPlayer({ playing: ['again.wav'] });
  await expect
    .poll(() => dictation.received)
    .toEqual([...received, START, { type: 'stop' }]);
  await expect.poll(pausedClass).toBe(true);
  await toggle(page);
  await expect.poll(running).toBe(false);
  await expect(panel.getByText('Stopped')).toBeVisible();
  const stoppedReceived = [...dictation.received];
  await audio.setPlayer({});
  await page.waitForTimeout(500);
  expect(await running()).toBe(false);
  expect(dictation.received).toEqual(stoppedReceived);
});
