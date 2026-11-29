/**
 * The floating panel: its states, the level bars, the elapsed time and the stop button
 * (ACC-CUE-73-PANEL), and the place it takes clear of the text (ACC-CUE-74-CLEAR).
 */

import { DictationPanel, IBox, place } from '../panel';

const heights = (panel: DictationPanel) =>
  Array.from(panel.node.querySelectorAll('i'), bar => bar.style.height);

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

  it('shows the glyph, flat bars, the time and the stop button while dictation runs', () => {
    expect(panel.node.isConnected).toBe(false);
    panel.update(true);
    expect(panel.node.isConnected).toBe(true);
    expect(panel.node.classList.contains('jp-mod-stopped')).toBe(false);
    expect(panel.node.querySelector('svg')).not.toBeNull();
    expect(heights(panel)).toEqual(['2px', '2px', '2px', '2px', '2px']);
    expect(
      panel.node.querySelector('.jp-Dictation-panelTime')!.textContent
    ).toBe('00:00');
    expect(panel.node.querySelector('button')!.title).toBe('Stop dictation');
  });

  it('the bars follow the level and are flat at level 0', () => {
    panel.update(true);
    panel.level(1);
    expect(heights(panel)).toEqual(['11px', '18px', '22px', '16px', '12px']);
    panel.level(0.5);
    expect(heights(panel)).toEqual(['6.5px', '10px', '12px', '9px', '7px']);
    panel.level(0);
    expect(heights(panel)).toEqual(['2px', '2px', '2px', '2px', '2px']);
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

describe('ACC-CUE-74-CLEAR: the place of the panel in the work area', () => {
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
});
