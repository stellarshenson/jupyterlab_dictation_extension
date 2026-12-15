/**
 * The floating panel: its states, the level bars, the elapsed time and the stop button
 * (ACC-CUE-73-PANEL), and the place it takes: at the edge opposite the input marker
 * (ACC-CUE-93-OPPOSITE), clear of the text (ACC-CUE-74-CLEAR).
 */

import { EditorView } from '@codemirror/view';

import { avoided, DictationPanel, IBox, place } from '../panel';

const heights = (panel: DictationPanel) =>
  Array.from(panel.node.querySelectorAll('i'), bar => bar.style.height);
// The nine waveform bars in silence.
const FLAT = Array(9).fill('2px');

describe('ACC-CUE-73-PANEL: the floating panel', () => {
  let stop: jest.Mock;
  let panel: DictationPanel;

  beforeEach(() => {
    jest.useFakeTimers();
    stop = jest.fn();
    panel = new DictationPanel(
      stop,
      () => null,
      () => null
    );
  });

  afterEach(() => {
    panel.node.remove();
    jest.useRealTimers();
  });

  it('shows the flat waveform, the time and the stop button while dictation runs', () => {
    expect(panel.node.isConnected).toBe(false);
    panel.update(true);
    expect(panel.node.isConnected).toBe(true);
    expect(panel.node.classList.contains('jp-mod-stopped')).toBe(false);
    expect(heights(panel)).toEqual(FLAT);
    expect(
      panel.node.querySelector('.jp-Dictation-panelTime')!.textContent
    ).toBe('00:00');
    expect(panel.node.querySelector('button')!.title).toBe('Stop dictation');
  });

  it('ACC-CUE-249-VOICE-WAVE: no microphone glyph while dictation runs, one waveform holds every bar, and the stopped and paused glyphs stay', () => {
    panel.update(true);
    expect(
      Array.from(
        panel.node.querySelectorAll('.jp-Dictation-panelGlyph'),
        glyph => glyph.className
      )
    ).toEqual([
      'jp-Dictation-panelGlyph jp-Dictation-panelStopped',
      'jp-Dictation-panelGlyph jp-Dictation-panelPausedGlyph'
    ]);
    const wave = panel.node.querySelectorAll('.jp-Dictation-panelBars');
    expect(wave).toHaveLength(1);
    expect(wave[0].querySelectorAll('i')).toHaveLength(FLAT.length);
    expect(panel.node.querySelectorAll('i')).toHaveLength(FLAT.length);
    // Material mic off and pause, as before the waveform.
    expect(
      panel.node
        .querySelector(
          '.jp-Dictation-panelGlyph.jp-Dictation-panelStopped path'
        )!
        .getAttribute('d')
    ).toMatch(/^M19 11h-1\.7c0 \.74/);
    expect(
      panel.node
        .querySelector('.jp-Dictation-panelPausedGlyph path')!
        .getAttribute('d')
    ).toBe('M6 19h4V5H6v14zm8-14v14h4V5h-4z');
  });

  // The median and the loudest server level of the speech chunks of librispeech-1272-128104-0000.wav, measured as for LOUD in panel.ts.
  const MEDIAN = 0.395;
  const LOUDEST = 0.58;
  const px = () => heights(panel).map(parseFloat);

  it('ACC-CUE-249-VOICE-WAVE: the measured median speech level draws the tallest bar at 24 px or more and at most 28 px, each bar at its own share', () => {
    panel.update(true);
    panel.level(MEDIAN);
    const median = px();
    expect(Math.max(...median)).toBeGreaterThanOrEqual(24);
    expect(Math.max(...median)).toBeLessThanOrEqual(28);
    expect(new Set(median).size).toBe(median.length);
    // Level 0.09, the quietest speech chunk of librispeech-1272-128104-0000.wav, draws the tallest bar lower than the median.
    panel.level(0.09);
    expect(Math.max(...px())).toBeLessThan(Math.max(...median));
  });

  it('ACC-CUE-249-VOICE-WAVE: louder speech stops at 28 px: the loudest measured speech level and level 1 draw the tallest bar 28 px, each bar at its own share', () => {
    panel.update(true);
    panel.level(1);
    const full = px();
    expect(Math.max(...full)).toBe(28);
    expect(new Set(full).size).toBe(full.length);
    panel.level(LOUDEST);
    expect(px()).toEqual(full);
  });

  it('ACC-CUE-249-VOICE-WAVE: a level at or below the quiet floor, level 0, draws every bar 2 px', () => {
    panel.update(true);
    panel.level(1);
    panel.level(0);
    expect(heights(panel)).toEqual(FLAT);
  });

  it('counts the elapsed time from the start', () => {
    panel.update(true);
    // The time shows on the next animation frame.
    jest.advanceTimersByTime(65100);
    expect(
      panel.node.querySelector('.jp-Dictation-panelTime')!.textContent
    ).toBe('01:05');
  });

  it('its stop button stops dictation', () => {
    panel.update(true);
    panel.node.querySelector('button')!.click();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('ACC-PAUSE-247-PAUSE-CUE: shows Paused with the paused class, the pause glyph and the stop button, hides the bars, and returns to running on resume; a stop still shows Stopped', () => {
    panel.update(true);
    panel.level(1);
    expect(heights(panel)).not.toEqual(FLAT);

    panel.update('paused');
    expect(panel.node.isConnected).toBe(true);
    expect(panel.node.classList.contains('jp-mod-paused')).toBe(true);
    expect(panel.node.classList.contains('jp-mod-stopped')).toBe(false);
    expect(panel.node.textContent).toContain('Paused');
    expect(
      panel.node.querySelector('.jp-Dictation-panelPausedGlyph svg')
    ).not.toBeNull();
    expect(heights(panel)).toEqual(FLAT);
    const stopButton = panel.node.querySelector('button')!;
    expect(stopButton.title).toBe('Stop dictation');
    stopButton.click();
    expect(stop).toHaveBeenCalledTimes(1);

    panel.update(true);
    expect(panel.node.classList.contains('jp-mod-paused')).toBe(false);
    expect(panel.node.classList.contains('jp-mod-stopped')).toBe(false);

    panel.update('paused');
    panel.update(false);
    expect(panel.node.classList.contains('jp-mod-paused')).toBe(false);
    expect(panel.node.classList.contains('jp-mod-stopped')).toBe(true);
    expect(panel.node.textContent).toContain('Stopped');
    jest.advanceTimersByTime(1999);
    expect(panel.node.isConnected).toBe(true);
    jest.advanceTimersByTime(1);
    expect(panel.node.isConnected).toBe(false);
  });

  it('ACC-PAUSE-247-PAUSE-CUE: a pause before dictation shows the paused panel; its timer is frozen while paused', () => {
    panel.update('paused');
    expect(panel.node.isConnected).toBe(true);
    expect(panel.node.classList.contains('jp-mod-paused')).toBe(true);
    expect(panel.node.textContent).toContain('Paused');

    panel.update(true);
    jest.advanceTimersByTime(65100);
    expect(
      panel.node.querySelector('.jp-Dictation-panelTime')!.textContent
    ).toBe('01:05');
    panel.update('paused');
    jest.advanceTimersByTime(5000);
    panel.update(true);
    jest.advanceTimersByTime(1000);
    expect(
      panel.node.querySelector('.jp-Dictation-panelTime')!.textContent
    ).not.toBe('01:11');
  });

  it('shows Stopped for 2 s at the stop, then goes; a start in those 2 s keeps it', () => {
    panel.update(true);
    panel.update(false);
    expect(panel.node.classList.contains('jp-mod-stopped')).toBe(true);
    expect(panel.node.textContent).toContain('Stopped');
    jest.advanceTimersByTime(1999);
    expect(panel.node.isConnected).toBe(true);
    jest.advanceTimersByTime(1);
    expect(panel.node.isConnected).toBe(false);

    panel.update(true);
    panel.update(false);
    jest.advanceTimersByTime(1000);
    panel.update(true);
    jest.advanceTimersByTime(5000);
    expect(panel.node.isConnected).toBe(true);
    expect(panel.node.classList.contains('jp-mod-stopped')).toBe(false);
  });

  it('a stop before dictation ran shows nothing', () => {
    panel.update(false);
    expect(panel.node.isConnected).toBe(false);
  });
});

describe('ACC-CUE-74-CLEAR ACC-CUE-93-OPPOSITE: the place of the panel in the work area', () => {
  const work: IBox = { left: 100, top: 50, right: 1100, bottom: 850 };
  const line = (top: number, bottom: number): IBox => ({
    left: 100,
    right: 1100,
    top,
    bottom
  });
  const bottom = { left: 485, top: 794, right: 715, bottom: 834 };
  const top = { left: 485, top: 66, right: 715, bottom: 106 };
  const left = { left: 116, top: 430, right: 346, bottom: 470 };
  const at = (...avoid: IBox[]) => place(work, 230, 40, avoid);

  it('16 px above the bottom edge in the middle while nothing is there', () => {
    expect(at()).toEqual(bottom);
    // A caret line at the top and a field in the middle leave it there.
    expect(at(line(70, 87))).toEqual(bottom);
    expect(at({ left: 500, top: 400, right: 700, bottom: 424 })).toEqual(
      bottom
    );
  });

  it('under the top edge when a caret line, a draft label or a field is at the bottom', () => {
    expect(at(line(800, 817))).toEqual(top);
    expect(at({ left: 600, top: 820, right: 1100, bottom: 850 })).toEqual(top);
    expect(at({ left: 450, top: 780, right: 750, bottom: 804 })).toEqual(top);
  });

  it('at the left edge when the line is at the top and the draft label at the bottom', () => {
    expect(
      at(line(70, 87), { left: 600, top: 820, right: 1100, bottom: 850 })
    ).toEqual(left);
  });

  it('clear of the caret row and the draft when the caret line reaches every place, clear of the rest of that line when a place allows', () => {
    // The line from the top down to its last row and the draft in the bottom place.
    const draft = { left: 300, top: 817, right: 500, bottom: 834 };
    expect(
      place(work, 230, 40, [line(800, 817), draft], [line(60, 834)])
    ).toEqual(top);
    // The caret high in a line that wraps down into the bottom place.
    expect(place(work, 230, 40, [line(420, 437)], [line(400, 834)])).toEqual(
      top
    );
  });

  // The place with an input marker, which is also a box to keep clear.
  const opposite = (marker: IBox, avoid: IBox[] = [], rest: IBox[] = []) =>
    place(work, 230, 40, [...avoid, marker], rest, marker);

  it('under the top edge for a marker in the lower half, above the bottom edge for one in the upper half, at the middle (450 px) and with no marker', () => {
    expect(opposite(line(700, 717))).toEqual(top);
    expect(opposite(line(442, 459))).toEqual(top); // its middle is 450.5 px
    expect(opposite(line(441, 459))).toEqual(bottom); // 450 px
    expect(opposite(line(441, 458))).toEqual(bottom); // 449.5 px
    expect(opposite(line(200, 217))).toEqual(bottom);
    expect(at()).toEqual(bottom);
  });

  it('at the next clear place when the edge opposite the marker is not clear', () => {
    // The caret high, a draft label in the bottom place.
    const label = { left: 600, top: 820, right: 1100, bottom: 850 };
    expect(opposite(line(200, 217), [label])).toEqual(top);
    // The caret low, in a line that starts in the top place.
    expect(opposite(line(700, 717), [], [line(60, 717)])).toEqual(bottom);
    // That line in an editor right of the left place, its last row in the bottom place.
    const right = (box: IBox) => ({ ...box, left: 400 });
    expect(opposite(right(line(800, 817)), [], [right(line(60, 817))])).toEqual(
      left
    );
  });
});

describe('ACC-CUE-93-OPPOSITE: the input marker', () => {
  // jsdom lays nothing out: each element gets its box here, and the panel is 0 x 0 px.
  const boxed = <T extends Element>(
    node: T,
    top: number,
    bottom: number
  ): T => {
    node.getBoundingClientRect = () =>
      ({ left: 100, right: 1100, top, bottom }) as DOMRect;
    return node;
  };
  // The top edge of the panel while `active` holds the focus.
  const topFor = (active: Element | null) => {
    const work = boxed(document.createElement('div'), 50, 850);
    const panel = new DictationPanel(
      () => undefined,
      () => active,
      () => work
    );
    panel.update(true);
    panel.node.remove();
    return panel.node.style.top;
  };
  const UNDER_TOP = '66px';
  const ABOVE_BOTTOM = '834px';

  afterEach(() => {
    jest.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('is the focused field', () => {
    const field = document.createElement('input');
    expect(topFor(boxed(field, 700, 724))).toBe(UNDER_TOP);
    expect(topFor(boxed(field, 100, 124))).toBe(ABOVE_BOTTOM);
  });

  it('is the cursor row of a terminal, not the terminal', () => {
    const terminal = boxed(document.createElement('div'), 50, 850);
    terminal.className = 'jp-Terminal';
    const textarea = document.createElement('textarea');
    terminal.appendChild(textarea);
    expect(topFor(boxed(textarea, 700, 717))).toBe(UNDER_TOP);
    expect(topFor(boxed(textarea, 100, 117))).toBe(ABOVE_BOTTOM);
  });

  it('is the caret row of an editor, not the whole line', () => {
    const editor = boxed(document.createElement('div'), 50, 850);
    editor.className = 'cm-editor';
    // The line's middle is in the other half than its caret row.
    const caret = (row: [number, number], whole: [number, number]) => {
      const line = boxed(document.createElement('div'), ...whole);
      line.className = 'cm-line';
      jest.spyOn(EditorView, 'findFromDOM').mockReturnValue({
        state: { selection: { main: { head: 0 } } },
        coordsAtPos: () => ({ top: row[0], bottom: row[1] }),
        domAtPos: () => ({ node: line })
      } as any);
      return topFor(editor);
    };
    expect(caret([463, 480], [100, 480])).toBe(UNDER_TOP);
    expect(caret([420, 437], [420, 800])).toBe(ABOVE_BOTTOM);
  });

  it('is not the draft or its label', () => {
    for (const name of ['jp-Dictation-draft', 'jp-Dictation-draftLabel']) {
      const draft = boxed(document.createElement('div'), 700, 724);
      draft.className = name;
      document.body.appendChild(draft);
    }
    expect(topFor(null)).toBe(ABOVE_BOTTOM);
    const field = boxed(document.createElement('input'), 100, 124);
    expect(topFor(field)).toBe(ABOVE_BOTTOM);
    // The panel keeps all three clear.
    const [boxes, , marker] = avoided(field);
    expect(boxes).toHaveLength(3);
    expect(boxes).toContain(marker);
  });
});
