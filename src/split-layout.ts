// Divider math for the two-pane layout. Narrow windows stack the panes
// instead of squeezing both columns past a readable width.

export const MIN_PANE_WIDTH = 240;
export const MIN_STACKED_PANE = 160;
export const DIVIDER_SIZE = 8;

export function shouldStack(width: number, minPane = MIN_PANE_WIDTH, divider = DIVIDER_SIZE): boolean {
  return width > 0 && width < minPane * 2 + divider;
}

export function clampRatio(
  ratio: number,
  size: number,
  minPane: number,
  divider = DIVIDER_SIZE,
): number {
  if (!Number.isFinite(ratio)) return 0.5;
  const available = size - divider;
  if (available <= minPane * 2) return 0.5;
  const min = minPane / available;
  const clamped = Math.min(1 - min, Math.max(min, ratio));
  return clamped;
}

export interface SplitLayoutHandle {
  apply: () => void;
}

export function setupSplitLayout(options: {
  splitEl: HTMLElement;
  left: HTMLElement;
  right: HTMLElement;
  divider: HTMLElement;
  getRatio: () => number;
  // Live updates must not rebuild the tab bar; commit persists once the drag ends.
  setRatio: (ratio: number) => void;
  commitRatio: (ratio: number) => void;
  isSplit: () => boolean;
}): SplitLayoutHandle {
  const { splitEl, left, right, divider } = options;
  let liveRatio = options.getRatio();

  function metrics(): { stacked: boolean; size: number; min: number } {
    const rect = splitEl.getBoundingClientRect();
    const stacked = shouldStack(rect.width);
    return {
      stacked,
      size: stacked ? rect.height : rect.width,
      min: stacked ? MIN_STACKED_PANE : MIN_PANE_WIDTH,
    };
  }

  function paint(ratio: number): void {
    const on = options.isSplit();
    divider.hidden = !on;
    right.hidden = !on;
    splitEl.classList.toggle('is-split', on);
    if (!on) {
      splitEl.classList.remove('stacked');
      left.style.flex = '1 1 auto';
      right.style.flex = '';
      divider.setAttribute('aria-orientation', 'vertical');
      return;
    }
    const { stacked, size, min } = metrics();
    splitEl.classList.toggle('stacked', stacked);
    divider.setAttribute('aria-orientation', stacked ? 'horizontal' : 'vertical');
    const next = clampRatio(ratio, size, min);
    left.style.flex = `${next} 1 0`;
    right.style.flex = `${Math.max(0, 1 - next)} 1 0`;
  }

  function apply(): void {
    liveRatio = options.getRatio();
    paint(liveRatio);
  }

  divider.addEventListener('pointerdown', (event) => {
    if (!options.isSplit() || event.button !== 0) return;
    event.preventDefault();
    divider.setPointerCapture(event.pointerId);
    const move = (ev: PointerEvent) => {
      const rect = splitEl.getBoundingClientRect();
      const { stacked, size, min } = metrics();
      const offset = stacked ? ev.clientY - rect.top : ev.clientX - rect.left;
      liveRatio = clampRatio(size > 0 ? offset / size : 0.5, size, min);
      options.setRatio(liveRatio);
      paint(liveRatio);
    };
    const up = () => {
      divider.removeEventListener('pointermove', move);
      divider.removeEventListener('pointerup', up);
      divider.removeEventListener('pointercancel', up);
      options.commitRatio(liveRatio);
    };
    divider.addEventListener('pointermove', move);
    divider.addEventListener('pointerup', up);
    divider.addEventListener('pointercancel', up);
  });

  divider.addEventListener('dblclick', () => {
    if (!options.isSplit()) return;
    liveRatio = 0.5;
    options.setRatio(liveRatio);
    paint(liveRatio);
    options.commitRatio(liveRatio);
  });

  divider.addEventListener('keydown', (event) => {
    if (!options.isSplit()) return;
    const { stacked, size, min } = metrics();
    const step = event.shiftKey ? 0.1 : 0.02;
    let next = liveRatio;
    if (event.key === 'ArrowLeft' || (stacked && event.key === 'ArrowUp')) next -= step;
    else if (event.key === 'ArrowRight' || (stacked && event.key === 'ArrowDown')) next += step;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = 1;
    else return;
    event.preventDefault();
    liveRatio = clampRatio(next, size, min);
    options.setRatio(liveRatio);
    paint(liveRatio);
    options.commitRatio(liveRatio);
  });

  const observer = new ResizeObserver(() => apply());
  observer.observe(splitEl);

  apply();
  return { apply };
}
