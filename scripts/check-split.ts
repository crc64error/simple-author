import assert from 'node:assert/strict';
import {
  clampRatio,
  shouldStack,
  MIN_PANE_WIDTH,
  MIN_STACKED_PANE,
  DIVIDER_SIZE,
} from '../src/split-layout.ts';
import {
  closeSplit,
  closeTab,
  openBeside,
  openSplit,
  showTab,
  type PaneLayout,
} from '../src/split-state.ts';

function layout(partial: Partial<PaneLayout> = {}): PaneLayout {
  return {
    split: false,
    focus: 'left',
    left: 'a',
    right: null,
    rememberedLeft: null,
    rememberedRight: null,
    ...partial,
  };
}

function assertDistinct(next: PaneLayout): void {
  if (next.left && next.right) assert.notEqual(next.left, next.right);
  if (!next.split) {
    assert.equal(next.right, null);
    assert.equal(next.focus, 'left');
  }
}

// --- divider math ---
assert.equal(shouldStack(800, MIN_PANE_WIDTH, DIVIDER_SIZE), false);
assert.equal(shouldStack(400, MIN_PANE_WIDTH, DIVIDER_SIZE), true);
assert.equal(shouldStack(MIN_PANE_WIDTH * 2 + DIVIDER_SIZE, MIN_PANE_WIDTH, DIVIDER_SIZE), false);
assert.equal(shouldStack(MIN_PANE_WIDTH * 2 + DIVIDER_SIZE - 1, MIN_PANE_WIDTH, DIVIDER_SIZE), true);

assert.equal(clampRatio(0.5, 1000, MIN_PANE_WIDTH, DIVIDER_SIZE), 0.5);
assert.equal(clampRatio(Number.NaN, 1000, MIN_PANE_WIDTH, DIVIDER_SIZE), 0.5);
{
  const size = 1000;
  const min = MIN_PANE_WIDTH / (size - DIVIDER_SIZE);
  assert.equal(clampRatio(0.01, size, MIN_PANE_WIDTH, DIVIDER_SIZE), min);
  assert.ok(Math.abs(clampRatio(0.99, size, MIN_PANE_WIDTH, DIVIDER_SIZE) - (1 - min)) < 1e-9);
}
assert.equal(clampRatio(0.2, 400, MIN_PANE_WIDTH, DIVIDER_SIZE), 0.5);
assert.equal(clampRatio(0.5, 500, MIN_STACKED_PANE, DIVIDER_SIZE), 0.5);

// --- open / close split ---
{
  const opened = openSplit(layout(), ['a']);
  assert.equal(opened.split, true);
  assert.equal(opened.left, 'a');
  assert.equal(opened.right, null);
  assert.equal(opened.focus, 'left');
  assertDistinct(opened);
}

{
  const opened = openSplit(layout(), ['a', 'b']);
  assert.equal(opened.left, 'a');
  assert.equal(opened.right, 'b');
  assertDistinct(opened);
  const closed = closeSplit(opened, ['a', 'b']);
  assert.equal(closed.split, false);
  assert.equal(closed.left, 'a');
  assert.equal(closed.rememberedRight, 'b');
  assertDistinct(closed);
  const again = openSplit(closed, ['a', 'b']);
  assert.equal(again.right, 'b');
  assert.equal(again.left, 'a');
}

{
  const writingOnTheRight = layout({
    split: true,
    focus: 'right',
    left: 'a',
    right: 'b',
    rememberedLeft: 'a',
    rememberedRight: 'b',
  });
  const closed = closeSplit(writingOnTheRight, ['a', 'b']);
  assert.equal(closed.left, 'b');
  assert.equal(closed.focus, 'left');
  assert.equal(closed.rememberedLeft, 'a');
  assert.equal(closed.rememberedRight, 'b');
  assertDistinct(closed);
  const restored = openSplit(closed, ['a', 'b']);
  assert.equal(restored.left, 'a');
  assert.equal(restored.right, 'b');
  assert.equal(restored.focus, 'right');
  assertDistinct(restored);
}

// --- show a tab in a pane ---
{
  const split = layout({ split: true, left: 'a', right: 'b', rememberedRight: 'b' });
  const swapped = showTab(split, 'left', 'b', ['a', 'b']);
  assert.equal(swapped.left, 'b');
  assert.equal(swapped.right, 'a');
  assert.equal(swapped.focus, 'left');
  assertDistinct(swapped);

  const cached = showTab(split, 'left', 'c', ['a', 'b', 'c']);
  assert.equal(cached.left, 'c');
  assert.equal(cached.right, 'b');
  assert.equal(cached.focus, 'left');
  assertDistinct(cached);

  const focused = showTab(split, 'right', 'b', ['a', 'b']);
  assert.equal(focused.focus, 'right');
  assert.equal(focused.left, 'a');
  assert.equal(focused.right, 'b');
}

{
  // The only visible document, asked for from the empty pane, stays put.
  const split = layout({ split: true, left: 'a', right: null });
  const stayed = showTab(split, 'right', 'a', ['a']);
  assert.equal(stayed.left, 'a');
  assert.equal(stayed.right, null);
  assert.equal(stayed.focus, 'left');
  assertDistinct(stayed);

  const moved = showTab(split, 'right', 'a', ['a', 'c']);
  assert.equal(moved.right, 'a');
  assert.equal(moved.left, 'c');
  assert.equal(moved.focus, 'right');
  assertDistinct(moved);
}

{
  const single = showTab(layout(), 'right', 'b', ['a', 'b']);
  assert.equal(single.split, false);
  assert.equal(single.left, 'a');
}

// --- open beside ---
{
  const besideCached = openBeside(layout(), 'b', 'left', ['a', 'b']);
  assert.equal(besideCached.split, true);
  assert.equal(besideCached.left, 'a');
  assert.equal(besideCached.right, 'b');
  assert.equal(besideCached.focus, 'right');
  assertDistinct(besideCached);

  const moved = openBeside(layout(), 'a', 'left', ['a', 'b']);
  assert.equal(moved.split, true);
  assert.equal(moved.right, 'a');
  assert.equal(moved.left, 'b');
  assert.equal(moved.focus, 'right');
  assertDistinct(moved);

  const only = openBeside(layout(), 'a', 'left', ['a']);
  assert.equal(only.split, true);
  assert.equal(only.left, 'a');
  assert.equal(only.right, null);
  assert.equal(only.focus, 'left');
  assertDistinct(only);

  const already = openBeside(
    layout({ split: true, left: 'a', right: 'b', rememberedRight: 'b' }),
    'b',
    'left',
    ['a', 'b'],
  );
  assert.equal(already.focus, 'right');
  assert.equal(already.left, 'a');
  assert.equal(already.right, 'b');
}

// --- close a tab ---
{
  const split = layout({ split: true, focus: 'right', left: 'a', right: 'b', rememberedRight: 'b' });
  const closedLeft = closeTab(split, 'a', ['b', 'c']);
  assert.equal(closedLeft.right, 'b');
  assert.equal(closedLeft.left, 'c');
  assert.notEqual(closedLeft.left, closedLeft.right);
  assertDistinct(closedLeft);

  const closedOnlyOther = closeTab(split, 'a', ['b']);
  assert.equal(closedOnlyOther.right, 'b');
  assert.equal(closedOnlyOther.left, null);
  assertDistinct(closedOnlyOther);

  const closedRight = closeTab(split, 'b', ['a']);
  assert.equal(closedRight.left, 'a');
  assert.equal(closedRight.right, null);
  assert.equal(closedRight.rememberedRight, null);
  assertDistinct(closedRight);

  const closedLast = closeTab(layout(), 'a', []);
  assert.equal(closedLast.left, null);
  assert.equal(closedLast.split, false);
}

console.log('split checks passed');
