// Which document each pane shows. Pure so the assignment rules can be
// tested without an editor: a document lives in at most one pane, because
// one CodeMirror state cannot be mounted twice.

export type PaneId = 'left' | 'right';

export interface PaneLayout {
  split: boolean;
  focus: PaneId;
  left: string | null;
  right: string | null;
  // The pair last shown, so closing and reopening the split puts each
  // document back on the same side. Frozen while the split is closed,
  // because the single pane may be showing whichever document had focus.
  rememberedLeft: string | null;
  rememberedRight: string | null;
}

export function otherPane(pane: PaneId): PaneId {
  return pane === 'left' ? 'right' : 'left';
}

function fallback(tabIds: readonly string[], avoid: readonly (string | null)[]): string | null {
  for (let i = tabIds.length - 1; i >= 0; i--) {
    if (!avoid.includes(tabIds[i])) return tabIds[i];
  }
  return null;
}

function known(tabIds: readonly string[], id: string | null): string | null {
  return id !== null && tabIds.includes(id) ? id : null;
}

// Drops unknown ids and refuses to show one document in both panes.
// An empty pane is allowed: the second pane can wait for a document, and
// closing the left document must not yank the right one across.
export function finishLayout(layout: PaneLayout, tabIds: readonly string[]): PaneLayout {
  const split = layout.split && tabIds.length > 0;
  let left = known(tabIds, layout.left);
  let right = split ? known(tabIds, layout.right) : null;
  if (left && right === left) right = fallback(tabIds, [left]);
  if (!left && !right && tabIds.length > 0) left = tabIds[tabIds.length - 1];

  // While split, remember the panes actually on screen. While closed, keep
  // the pair that was saved at close time.
  const rememberedLeft = known(tabIds, split ? (left ?? layout.rememberedLeft) : layout.rememberedLeft);
  const rememberedRight = known(tabIds, split ? (right ?? layout.rememberedRight) : layout.rememberedRight);
  const focus: PaneId = split && layout.focus === 'right' ? 'right' : 'left';
  return { split, focus, left, right, rememberedLeft, rememberedRight };
}

export function openSplit(layout: PaneLayout, tabIds: readonly string[]): PaneLayout {
  if (layout.split) return layout;
  const pairLeft = known(tabIds, layout.rememberedLeft);
  const pairRight = known(tabIds, layout.rememberedRight);
  if (pairLeft && pairRight && pairLeft !== pairRight) {
    const editing = layout.left;
    const focus: PaneId = editing === pairRight ? 'right' : 'left';
    return finishLayout({ ...layout, split: true, focus, left: pairLeft, right: pairRight }, tabIds);
  }
  let right: string | null = null;
  if (pairRight && pairRight !== layout.left) right = pairRight;
  else right = fallback(tabIds, [layout.left]);
  return finishLayout({ ...layout, split: true, right }, tabIds);
}

export function closeSplit(layout: PaneLayout, tabIds: readonly string[]): PaneLayout {
  if (!layout.split) return layout;
  const rememberedLeft = layout.left;
  const rememberedRight = layout.right;
  let left = layout.left;
  // The document being written stays on screen when the second pane closes.
  if (layout.focus === 'right' && layout.right) left = layout.right;
  else if (!left && layout.right) left = layout.right;
  return finishLayout(
    {
      ...layout,
      split: false,
      focus: 'left',
      left,
      right: null,
      rememberedLeft,
      rememberedRight,
    },
    tabIds,
  );
}

export function showTab(
  layout: PaneLayout,
  pane: PaneId,
  tabId: string,
  tabIds: readonly string[],
): PaneLayout {
  if (!tabIds.includes(tabId)) return layout;
  if (!layout.split && pane === 'right') return layout;
  if (layout[pane] === tabId) return { ...layout, focus: pane };

  const other = otherPane(pane);
  if (layout.split && layout[other] === tabId) {
    const displaced = layout[pane];
    if (displaced) {
      return finishLayout({ ...layout, focus: pane, [pane]: tabId, [other]: displaced }, tabIds);
    }
    const fill = fallback(tabIds, [tabId]);
    if (!fill) return { ...layout, focus: other };
    return finishLayout({ ...layout, focus: pane, [pane]: tabId, [other]: fill }, tabIds);
  }

  return finishLayout({ ...layout, focus: pane, [pane]: tabId }, tabIds);
}

// Show `tabId` in the pane opposite `origin`, turning the split on if needed.
export function openBeside(
  layout: PaneLayout,
  tabId: string,
  origin: PaneId,
  tabIds: readonly string[],
): PaneLayout {
  if (!tabIds.includes(tabId)) return layout;
  const dest = otherPane(origin);
  if (layout.split && layout[dest] === tabId) return { ...layout, focus: dest };

  const base: PaneLayout = layout.split ? layout : { ...layout, split: true, right: null };

  if (base[origin] === tabId) {
    const displaced = base[dest];
    if (displaced && displaced !== tabId) {
      return finishLayout(
        { ...base, split: true, [origin]: displaced, [dest]: tabId, focus: dest },
        tabIds,
      );
    }
    const fill = fallback(tabIds, [tabId]);
    // One document can't occupy both panes. Split anyway and leave the
    // other side empty so a second document can be opened into it.
    if (!fill) {
      return finishLayout({ ...base, split: true, left: tabId, right: null, focus: 'left' }, tabIds);
    }
    return finishLayout(
      { ...base, split: true, [origin]: fill, [dest]: tabId, focus: dest },
      tabIds,
    );
  }

  return finishLayout({ ...base, split: true, [dest]: tabId, focus: dest }, tabIds);
}

export function closeTab(layout: PaneLayout, tabId: string, remaining: readonly string[]): PaneLayout {
  let next: PaneLayout = {
    ...layout,
    rememberedRight: layout.rememberedRight === tabId ? null : layout.rememberedRight,
  };
  for (const pane of ['left', 'right'] as const) {
    if (next[pane] === tabId) {
      next = { ...next, [pane]: fallback(remaining, [next[otherPane(pane)]]) };
    }
  }
  return finishLayout(next, remaining);
}
