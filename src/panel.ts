/**
 * The floating panel that shows dictation is on (ACC-CUE-73-PANEL): a waveform of the
 * pitches of the present sound (ACC-CUE-256-WAVE-LIVE), the elapsed time and a stop button;
 * while paused for audio playback it shows a pause glyph and Paused; at the stop it reads
 * Stopped for 2 s (ACC-PAUSE-247-PAUSE-CUE). It floats over the main work area, at the edge opposite the input
 * marker (ACC-CUE-93-OPPOSITE), away from the line being written, the draft and the focused
 * field (ACC-CUE-74-CLEAR).
 */

import { EditorView } from '@codemirror/view';

import { targetKind } from './text';

/** A box on the page, as getBoundingClientRect gives it. */
export interface IBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const SILENT: number[] = Array(25).fill(0); // the strength of each bar's pitch band in silence
const HALF = 50; // ms of sound one list of a level frame covers
const RISE = 35; // ms, the time constant of a bar that rises
const FALL = 90; // ms, of a bar that falls
const GAP = 16; // px between the panel and the edge of the work area
const STOPPED = 2000; // ms Stopped shows

// Material icons (Apache 2.0), as JupyterLab's own: mic off, pause, stop.
const MIC_OFF =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 11h-1.7c0 .74-.16 1.43-.43 2.05l1.23 1.23c.56-.98.9-2.09.9-3.28zm-4.02.17c0-.06.02-.11.02-.17V5c0-1.66-1.34-3-3-3S9 3.34 9 5v.18l5.98 5.99zM4.27 3 3 4.27l6.01 6.01V11c0 1.66 1.33 3 2.99 3 .22 0 .44-.03.65-.08l1.66 1.66c-.71.33-1.5.52-2.31.52-2.76 0-5.3-2.1-5.3-5.1H5c0 3.41 2.72 6.23 6 6.72V21h2v-3.28c.91-.13 1.77-.45 2.54-.9L19.73 21 21 19.73 4.27 3z"/></svg>';
const PAUSE =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>';
const STOP =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6h12v12H6z"/></svg>';

const overlaps = (a: IBox, b: IBox) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/**
 * Where a panel of `width` x `height` goes in `work`: 16 px above its bottom edge in the
 * middle; when that box overlaps one of `avoid` or `rest`, 16 px under its top edge in the
 * middle, then 16 px from its left edge halfway down. When the middle of `marker` is below
 * the middle of `work`, the place under the top edge comes first. When every place overlaps,
 * the first place clear of `avoid` alone.
 */
export function place(
  work: IBox,
  width: number,
  height: number,
  avoid: IBox[],
  rest: IBox[] = [],
  marker?: IBox
): IBox {
  const centre = (work.left + work.right - width) / 2;
  const places = [
    [centre, work.bottom - GAP - height],
    [centre, work.top + GAP],
    [work.left + GAP, (work.top + work.bottom - height) / 2]
  ].map(([left, top]) => ({
    left,
    top,
    right: left + width,
    bottom: top + height
  }));
  if (marker && marker.top + marker.bottom > work.top + work.bottom) {
    [places[0], places[1]] = [places[1], places[0]];
  }
  const clear = (boxes: IBox[]) =>
    places.find(box => !boxes.some(other => overlaps(box, other)));
  // shortcut: when all three overlap `avoid` it keeps the first; add a place when a user meets it.
  return clear([...avoid, ...rest]) ?? clear(avoid) ?? places[0];
}

/**
 * The boxes the panel must not cover while `active` holds the focus: the input marker, which
 * is the row being written in an editor or a terminal or the focused field, and the draft or
 * its label; then the rest of the caret's line in an editor, which it keeps clear when a place
 * allows; then the input marker alone.
 */
export function avoided(
  active: Element | null
): [IBox[], IBox[], IBox | undefined] {
  // Cached by the browser until the page changes, where querySelectorAll walks the page each frame.
  const boxes: IBox[] = [
    ...Array.from(document.getElementsByClassName('jp-Dictation-draft')),
    ...Array.from(document.getElementsByClassName('jp-Dictation-draftLabel'))
  ].map(node => node.getBoundingClientRect());
  const rest: IBox[] = [];
  let marker: IBox | undefined;
  const kind = targetKind(active);
  if (kind === 'editor') {
    const editor = active!.closest('.cm-editor') as HTMLElement;
    const view = EditorView.findFromDOM(editor);
    const head = view?.state.selection.main.head ?? 0;
    const { left, right } = editor.getBoundingClientRect();
    // The row of the last word written, then every row the caret's line wraps to.
    const row = view?.coordsAtPos(head, -1);
    if (row) {
      marker = { left, right, top: row.top, bottom: row.bottom };
    }
    const at = view?.domAtPos(head).node;
    const line = (at instanceof Element ? at : at?.parentElement)?.closest(
      '.cm-line'
    );
    if (line) {
      const { top, bottom } = line.getBoundingClientRect();
      rest.push({ left, right, top, bottom });
    }
  } else if (kind === 'terminal') {
    // xterm keeps its focused textarea on the cursor cell.
    const { left, right } = active!
      .closest('.jp-Terminal')!
      .getBoundingClientRect();
    const { top, bottom } = active!.getBoundingClientRect();
    marker = { left, right, top, bottom };
  } else if (kind === 'input' || kind === 'editable') {
    marker = active!.getBoundingClientRect();
  }
  return [marker ? [...boxes, marker] : boxes, rest, marker];
}

/** Minutes and seconds, 00:00. */
const clock = (ms: number) => {
  const seconds = Math.floor(ms / 1000);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${two(Math.floor(seconds / 60))}:${two(seconds % 60)}`;
};

export class DictationPanel {
  readonly node = document.createElement('div');

  /**
   * @param stop - stops dictation, for the stop button
   * @param focused - the focused element
   * @param work - the main work area; without one the panel keeps its place
   */
  constructor(
    stop: () => void,
    private readonly _focused: () => Element | null,
    private readonly _work: () => Element | null
  ) {
    this.node.className = 'jp-Dictation-panel';
    this.node.innerHTML = `<span class="jp-Dictation-panelGlyph jp-Dictation-panelStopped">${MIC_OFF}</span><span class="jp-Dictation-panelGlyph jp-Dictation-panelPausedGlyph">${PAUSE}</span><svg class="jp-Dictation-panelBars" viewBox="0 0 123 28" aria-hidden="true"><path fill="none" stroke="currentcolor" stroke-width="3" stroke-linecap="round"/></svg><span class="jp-Dictation-panelTime"></span><span class="jp-Dictation-panelStopped">Stopped</span><span class="jp-Dictation-panelPaused">Paused</span><button class="jp-Dictation-panelStop" tabindex="-1" title="Stop dictation" aria-label="Stop dictation">${STOP}</button>`;
    this._wave = this.node.querySelector('.jp-Dictation-panelBars path')!;
    this._time = this.node.querySelector('.jp-Dictation-panelTime')!;
    this.node.querySelector('button')!.addEventListener('click', stop);
  }

  /**
   * Shows the running panel while `on` is true, the paused panel while `'paused'`; when `false`,
   * Stopped for 2 s, then nothing.
   */
  update(state: boolean | 'paused'): void {
    if (state === this._state) {
      return;
    }
    this._state = state;
    const on = state !== false;
    this.node.classList.toggle('jp-mod-stopped', state === false);
    this.node.classList.toggle('jp-mod-paused', state === 'paused');
    clearTimeout(this._hide);
    if (on) {
      if (state === true) {
        this._since = Date.now();
      }
      this._bands = [SILENT, SILENT];
      this._draw(SILENT);
      if (!this.node.isConnected) {
        document.body.appendChild(this.node);
        this._tick();
      }
    } else {
      this._hide = window.setTimeout(() => this.node.remove(), STOPPED);
    }
  }

  /**
   * The bands of a level frame: the strengths of 25 pitch bands, 0 to 1, in each 50 ms of its
   * sound. They take the place of the frame before, so a burst of frames plays no old sound.
   */
  level(bands: number[][]): void {
    this._bands = bands;
    this._heard = performance.now();
  }

  // One vertical line per bar, 5 px apart: with its round ends 3 px high at 0 and 28 px at 1.
  private _draw(bars: number[]): void {
    this._bars = bars;
    this._wave.setAttribute(
      'd',
      bars
        .map((bar, i) => {
          const half = 12.5 * bar;
          return `M${1.5 + 5 * i} ${(14 - half).toFixed(2)}V${(14 + half).toFixed(2)}`;
        })
        .join('')
    );
  }

  // Moves each bar towards the strength of its band; bars that all have theirs are not drawn again.
  private _ease(): void {
    const now = performance.now();
    const target = this._bands[now - this._heard < HALF ? 0 : 1];
    const elapsed = now - this._eased;
    this._eased = now;
    if (this._bars.some((bar, i) => bar !== target[i])) {
      this._draw(
        this._bars.map((bar, i) => {
          const gap = target[i] - bar;
          return Math.abs(gap) < 0.01
            ? target[i]
            : target[i] - gap * Math.exp(-elapsed / (gap > 0 ? RISE : FALL));
        })
      );
    }
  }

  // Every frame while the panel shows: the elapsed time, the place clear of the text, and the
  // waveform, last because a change before the boxes are read makes the browser lay out twice.
  private _tick = () => {
    if (!this.node.isConnected) {
      return;
    }
    const time = clock(Date.now() - this._since);
    if (this._state === true && this._time.textContent !== time) {
      this._time.textContent = time;
    }
    const work = this._work();
    if (work) {
      const { left, top } = place(
        work.getBoundingClientRect(),
        this.node.offsetWidth,
        this.node.offsetHeight,
        ...avoided(this._focused())
      );
      this.node.style.left = `${left}px`;
      this.node.style.top = `${top}px`;
    }
    this._ease();
    requestAnimationFrame(this._tick);
  };

  private _state: boolean | 'paused' = false;
  private _since = 0;
  private _hide = 0;
  private _bands: number[][] = [];
  private _heard = 0;
  private _eased = 0;
  private _bars = SILENT;
  private readonly _wave: Element;
  private readonly _time: HTMLElement;
}
