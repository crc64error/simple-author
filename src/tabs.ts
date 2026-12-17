import type { EditorState } from '@codemirror/state';
import { BLANK_DOCUMENTS, type WritingModeId } from './modes';
import {
  closeSplit,
  closeTab,
  finishLayout,
  openBeside,
  openSplit,
  showTab,
  type PaneId,
  type PaneLayout,
} from './split-state';

export type { PaneId };

export type ViewMode = 'markdown' | 'rendered';

export interface TabRecord {
  id: string;
  filePath: string | null;
  modeId: WritingModeId;
  // Content at the last open/save-to-file; null for never-saved tabs.
  // Drives the dirty dot and the close confirmation.
  savedContent: string | null;
}

export interface PaneAssignment {
  split: boolean;
  left: string | null;
  right: string | null;
}

interface TabsOptions {
  bars: { left: HTMLElement; right: HTMLElement };
  createState: (content: string) => EditorState;
  placeholder: () => EditorState;
  suppress: (on: boolean) => void;
  getPaneState: (pane: PaneId) => EditorState;
  setPaneState: (pane: PaneId, state: EditorState) => void;
  getScroll: (pane: PaneId) => number;
  setScroll: (pane: PaneId, top: number) => void;
  onMount: (pane: PaneId, tab: TabRecord, viewMode: ViewMode) => void;
  onFocus: (pane: PaneId, tab: TabRecord | null, viewMode: ViewMode, assignment: PaneAssignment) => void;
  onSplitChange: (enabled: boolean, ratio: number) => void;
  focusEditor: (pane: PaneId) => void;
  defaultModeId: () => WritingModeId;
  welcome: string;
}

export interface TabsApi {
  activeTab: () => TabRecord | null;
  draftKey: () => string | null;
  draftKeyFor: (pane: PaneId) => string | null;
  newTab: (content: string, modeId: WritingModeId, pane?: PaneId) => void;
  openDocument: (filePath: string | null, text: string, pane?: PaneId) => void;
  markSaved: (tabId: string, filePath: string | null, content: string) => void;
  setActiveMode: (modeId: WritingModeId) => void;
  refreshTitle: (tabId: string, doc: string) => void;
  toggleSplit: () => void;
  focusPane: (pane: PaneId) => void;
  splitEnabled: () => boolean;
  focusedPane: () => PaneId;
  paneTab: (pane: PaneId) => string | null;
  ratio: () => number;
  setRatio: (ratio: number) => void;
  viewMode: (pane: PaneId) => ViewMode;
  setViewMode: (pane: PaneId, mode: ViewMode) => void;
}

const TABS_KEY = 'simple-writer-tabs';
const LEGACY_DRAFT_KEY = 'simple-writer-draft';
const VIEW_MODE_KEY = 'simple-writer-view-mode';

const tabDraftKey = (id: string) => `simple-writer-tab-${id}`;

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage unavailable */
  }
}

function basename(path: string): string {
  const parts = path.split(/[/\\]/);
  return parts[parts.length - 1].replace(/\.(md|txt|sw)$/i, '');
}

function headingTitle(doc: string): string | null {
  const match = doc.match(/^# (?!#)(.+)$/m);
  if (!match) return null;
  const title = match[1].replace(/[—–-]\s*$/, '').trim();
  return title || null;
}

function loadViewMode(value: string | null, fallback: ViewMode): ViewMode {
  if (value === 'rendered' || value === 'markdown') return value;
  return fallback;
}

function idsOf(tabs: TabRecord[]): string[] {
  return tabs.map((tab) => tab.id);
}

function assignmentOf(layout: PaneLayout): PaneAssignment {
  return { split: layout.split, left: layout.left, right: layout.right };
}

export function createTabs(options: TabsOptions): TabsApi {
  const bars = options.bars;

  let tabs: TabRecord[] = [];
  let layout: PaneLayout = {
    split: false,
    focus: 'left',
    left: null,
    right: null,
    rememberedLeft: null,
    rememberedRight: null,
  };
  let ratio = 0.5;
  let viewMode: Record<PaneId, ViewMode> = {
    left: loadViewMode(readStorage(VIEW_MODE_KEY), 'markdown'),
    right: loadViewMode(readStorage(VIEW_MODE_KEY), 'markdown'),
  };
  const states = new Map<string, EditorState>();
  const labels = new Map<string, string>();

  function persist(): void {
    writeStorage(
      TABS_KEY,
      JSON.stringify({
        active: layout.left ?? layout.right ?? '',
        tabs: tabs.map(({ id, filePath, modeId }) => ({ id, filePath, modeId })),
        split: {
          enabled: layout.split,
          focused: layout.focus,
          right: layout.right,
          rememberedLeft: layout.rememberedLeft,
          rememberedRight: layout.rememberedRight,
          ratio,
          rightView: viewMode.right,
        },
      }),
    );
    writeStorage(VIEW_MODE_KEY, viewMode.left);
  }

  function mountedPane(id: string): PaneId | null {
    if (layout.left === id) return 'left';
    if (layout.split && layout.right === id) return 'right';
    return null;
  }

  function tabContent(tab: TabRecord): string {
    const pane = mountedPane(tab.id);
    if (pane) return options.getPaneState(pane).doc.toString();
    return states.get(tab.id)?.doc.toString() ?? readStorage(tabDraftKey(tab.id)) ?? '';
  }

  function isDirty(tab: TabRecord): boolean {
    const content = tabContent(tab);
    if (tab.savedContent !== null) return content !== tab.savedContent;
    const trimmed = content.trim();
    return trimmed !== '' && !BLANK_DOCUMENTS.some((blank) => trimmed === blank.trim());
  }

  function tabLabel(tab: TabRecord): string {
    if (tab.filePath) return basename(tab.filePath);
    return headingTitle(tabContent(tab)) ?? 'Untitled';
  }

  function tabById(id: string | null): TabRecord | null {
    if (!id) return null;
    return tabs.find((tab) => tab.id === id) ?? null;
  }

  // Move EditorStates between the two views. A state is detached before it
  // is attached to the other view — CodeMirror will not share one.
  function reconcile(prev: PaneLayout, next: PaneLayout): void {
    if (prev.split === next.split && prev.left === next.left && prev.right === next.right) return;

    options.suppress(true);
    try {
      const held = new Map<string, EditorState>();
      const scrolls = new Map<string, number>();

      const detach = (pane: PaneId) => {
        const id = prev[pane];
        if (!id || held.has(id)) return;
        if (pane === 'right' && !prev.split) return;
        scrolls.set(id, options.getScroll(pane));
        held.set(id, options.getPaneState(pane));
        options.setPaneState(pane, options.placeholder());
      };

      for (const pane of ['left', 'right'] as const) {
        const id = prev[pane];
        if (!id) continue;
        if (pane === 'right' && !prev.split) continue;
        const stays = next[pane] === id && (pane === 'left' || next.split);
        const neededElsewhere =
          (next.left === id && pane !== 'left') || (next.split && next.right === id && pane !== 'right');
        if (!stays || neededElsewhere) detach(pane);
      }

      const mount = (pane: PaneId) => {
        if (pane === 'right' && !next.split) return;
        const id = next[pane];
        if (!id) return;
        if (prev[pane] === id && !held.has(id) && (pane === 'left' || prev.split)) return;
        let state = held.get(id) ?? states.get(id) ?? null;
        if (state) {
          held.delete(id);
          states.delete(id);
        } else {
          state = options.createState(readStorage(tabDraftKey(id)) ?? '');
        }
        options.setPaneState(pane, state);
        options.setScroll(pane, scrolls.get(id) ?? 0);
      };

      mount('left');
      mount('right');

      for (const [id, state] of held) {
        if (next.left === id || (next.split && next.right === id)) continue;
        states.set(id, state);
      }
    } finally {
      options.suppress(false);
    }
  }

  function commit(next: PaneLayout, focusEditor = false): void {
    const prev = layout;
    const splitChanged = prev.split !== next.split;
    layout = next;
    reconcile(prev, layout);
    persist();
    render();
    if (splitChanged) options.onSplitChange(layout.split, ratio);

    for (const pane of ['left', 'right'] as const) {
      if (pane === 'right' && !layout.split) continue;
      const id = layout[pane];
      const wasMounted = pane === 'left' || prev.split;
      if (id && (prev[pane] !== id || !wasMounted)) {
        const tab = tabById(id);
        if (tab) options.onMount(pane, tab, viewMode[pane]);
      }
    }

    const tab = tabById(layout[layout.focus]);
    options.onFocus(layout.focus, tab, viewMode[layout.focus], assignmentOf(layout));
    if (focusEditor && tab) options.focusEditor(layout.focus);
  }

  function renderBar(pane: PaneId, container: HTMLElement): void {
    container.replaceChildren();
    if (pane === 'right' && !layout.split) return;
    container.setAttribute(
      'aria-label',
      layout.split
        ? pane === 'left'
          ? 'Documents in the left pane'
          : 'Documents in the right pane'
        : 'Open documents',
    );

    const other = pane === 'left' ? 'right' : 'left';
    for (const tab of tabs) {
      const label = tabLabel(tab);
      labels.set(tab.id, label);
      const shownHere = layout[pane] === tab.id;
      const shownOther = layout.split && layout[other] === tab.id;

      const el = document.createElement('div');
      el.className = 'tab';
      el.dataset.tabId = tab.id;
      el.setAttribute('role', 'tab');
      el.setAttribute('aria-selected', String(shownHere));
      if (shownHere) el.classList.add('active');
      if (shownOther) el.classList.add('tab-other');

      const name = document.createElement('span');
      name.className = 'tab-label';
      name.textContent = label;
      if (tab.filePath) el.title = tab.filePath;
      else if (shownOther) el.title = 'Shown in the other pane';
      el.appendChild(name);

      if (isDirty(tab)) {
        const dot = document.createElement('span');
        dot.className = 'tab-dirty';
        dot.textContent = '•';
        dot.title = 'Not saved to a file';
        el.appendChild(dot);
      }

      const beside = document.createElement('button');
      beside.type = 'button';
      beside.className = 'tab-beside';
      beside.title = 'Open in the other pane';
      beside.setAttribute('aria-label', `Open ${label} in the other pane`);
      const glyph = document.createElement('span');
      glyph.className = 'split-glyph';
      glyph.setAttribute('aria-hidden', 'true');
      beside.appendChild(glyph);
      beside.addEventListener('mousedown', (event) => event.stopPropagation());
      beside.addEventListener('click', (event) => {
        event.stopPropagation();
        commit(openBeside(layout, tab.id, pane, idsOf(tabs)), true);
      });
      el.appendChild(beside);

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'tab-close';
      closeBtn.textContent = '×';
      closeBtn.title = 'Close tab';
      closeBtn.setAttribute('aria-label', `Close ${label}`);
      closeBtn.addEventListener('mousedown', (event) => event.stopPropagation());
      closeBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        close(tab.id);
      });
      el.appendChild(closeBtn);

      el.addEventListener('mousedown', (event) => {
        if (event.button !== 0) return;
        if (shownHere && layout.focus === pane) options.focusEditor(pane);
        else commit(showTab(layout, pane, tab.id, idsOf(tabs)), true);
      });
      container.appendChild(el);
    }

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'tab-add';
    addBtn.textContent = '+';
    addBtn.title = pane === 'right' ? 'New document in this pane' : 'New tab';
    addBtn.setAttribute('aria-label', pane === 'right' ? 'New document in the right pane' : 'New tab');
    // mousedown, not click: focusing the other pane on mousedown used to
    // rebuild this bar and drop the click that should create the document.
    addBtn.addEventListener('mousedown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      addTab('', options.defaultModeId(), null, null, pane);
    });
    container.appendChild(addBtn);

    if (pane === 'right') {
      const closePane = document.createElement('button');
      closePane.type = 'button';
      closePane.className = 'tab-close pane-close';
      closePane.textContent = '×';
      closePane.title = 'Close this pane';
      closePane.setAttribute('aria-label', 'Close the other pane');
      closePane.addEventListener('click', () => {
        const editing = !!document.activeElement?.closest('.cm-editor');
        commit(closeSplit(layout, idsOf(tabs)), editing);
      });
      container.appendChild(closePane);
    }
  }

  function render(): void {
    renderBar('left', bars.left);
    renderBar('right', bars.right);
  }

  function addTab(
    content: string,
    modeId: WritingModeId,
    filePath: string | null,
    savedContent: string | null,
    pane: PaneId,
  ): void {
    const tab: TabRecord = {
      id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      filePath,
      modeId,
      savedContent,
    };
    tabs.push(tab);
    writeStorage(tabDraftKey(tab.id), content);
    let next = layout;
    if (pane === 'right' && !layout.split) next = openSplit(layout, idsOf(tabs));
    next = showTab(next, pane, tab.id, idsOf(tabs));
    commit(next, true);
  }

  function close(id: string): void {
    const tab = tabs.find((item) => item.id === id);
    if (!tab) return;

    if (isDirty(tab)) {
      const name = tabLabel(tab);
      const proceed = confirm(
        `Close “${name}”? It has changes that aren't saved to a file, and its draft will be discarded.`,
      );
      if (!proceed) return;
    }

    const closedFocused = layout[layout.focus] === id;
    tabs = tabs.filter((item) => item.id !== id);
    states.delete(id);
    labels.delete(id);
    try {
      localStorage.removeItem(tabDraftKey(id));
    } catch {
      /* ignore */
    }

    if (tabs.length === 0) {
      addTab('', options.defaultModeId(), null, null, 'left');
      return;
    }
    const next = closeTab(layout, id, idsOf(tabs));
    commit(next, closedFocused && next[next.focus] !== null);
  }

  function replaceMounted(tab: TabRecord, text: string): void {
    const where = mountedPane(tab.id);
    if (!where) return;
    options.suppress(true);
    options.setPaneState(where, options.createState(text));
    options.setScroll(where, 0);
    options.suppress(false);
    options.onMount(where, tab, viewMode[where]);
    if (layout.focus !== where) layout = { ...layout, focus: where };
    persist();
    render();
    options.onFocus(layout.focus, tab, viewMode[layout.focus], assignmentOf(layout));
    options.focusEditor(where);
  }

  // --- Restore persisted tabs (or migrate the single pre-tabs draft) ---
  const stored = readStorage(TABS_KEY);
  if (stored) {
    try {
      const parsed = JSON.parse(stored) as {
        active: string;
        tabs: { id: string; filePath: string | null; modeId: WritingModeId }[];
        split?: {
          enabled?: boolean;
          focused?: PaneId;
          right?: string | null;
          rememberedLeft?: string | null;
          rememberedRight?: string | null;
          ratio?: number;
          rightView?: string;
        };
      };
      tabs = parsed.tabs.map((tab) => ({
        ...tab,
        savedContent: tab.filePath ? readStorage(tabDraftKey(tab.id)) : null,
      }));
      if (tabs.length > 0) {
        const known = idsOf(tabs);
        const active = known.includes(parsed.active) ? parsed.active : known[0];
        const splitInfo = parsed.split;
        if (typeof splitInfo?.ratio === 'number' && Number.isFinite(splitInfo.ratio)) {
          ratio = Math.min(1, Math.max(0, splitInfo.ratio));
        }
        viewMode.right = loadViewMode(splitInfo?.rightView ?? null, viewMode.left);
        commit(
          finishLayout(
            {
              split: !!splitInfo?.enabled,
              focus: splitInfo?.focused === 'right' ? 'right' : 'left',
              left: active,
              right: splitInfo?.enabled ? (splitInfo.right ?? null) : null,
              rememberedLeft: splitInfo?.rememberedLeft ?? null,
              rememberedRight: splitInfo?.rememberedRight ?? splitInfo?.right ?? null,
            },
            known,
          ),
          false,
        );
      }
    } catch {
      tabs = [];
    }
  }
  if (tabs.length === 0) {
    const legacy = readStorage(LEGACY_DRAFT_KEY);
    addTab(legacy ?? options.welcome, options.defaultModeId(), null, null, 'left');
  }

  return {
    activeTab: () => tabById(layout[layout.focus]),
    draftKey: () => {
      const id = layout[layout.focus];
      return id ? tabDraftKey(id) : null;
    },
    draftKeyFor: (pane) => {
      if (pane === 'right' && !layout.split) return null;
      const id = layout[pane];
      return id ? tabDraftKey(id) : null;
    },
    newTab: (content, modeId, pane) => addTab(content, modeId, null, null, pane ?? layout.focus),
    openDocument: (filePath, text, pane) => {
      const target: PaneId = pane ?? layout.focus;
      if (filePath) {
        const existing = tabs.find((tab) => tab.filePath === filePath);
        if (existing) {
          writeStorage(tabDraftKey(existing.id), text);
          existing.savedContent = text;
          states.delete(existing.id);
          if (mountedPane(existing.id)) {
            replaceMounted(existing, text);
            return;
          }
          const dest: PaneId = target === 'right' && !layout.split ? layout.focus : target;
          commit(showTab(layout, dest, existing.id, idsOf(tabs)), true);
          return;
        }
      }
      const dest: PaneId = target === 'right' && !layout.split ? 'left' : target;
      addTab(text, options.defaultModeId(), filePath, text, dest);
    },
    markSaved: (tabId, filePath, content) => {
      const tab = tabs.find((item) => item.id === tabId);
      if (!tab) return;
      if (filePath) tab.filePath = filePath;
      tab.savedContent = content;
      persist();
      render();
    },
    setActiveMode: (modeId) => {
      const tab = tabById(layout[layout.focus]);
      if (!tab) return;
      tab.modeId = modeId;
      persist();
    },
    refreshTitle: (tabId, doc) => {
      const tab = tabs.find((item) => item.id === tabId);
      if (!tab) return;
      const label = tab.filePath ? basename(tab.filePath) : (headingTitle(doc) ?? 'Untitled');
      const labelChanged = labels.get(tab.id) !== label;
      const dirty = isDirty(tab);
      let dirtyChanged = false;
      for (const bar of [bars.left, bars.right]) {
        const el = bar.querySelector(`[data-tab-id="${tab.id}"]`);
        if (!el) continue;
        if (!!el.querySelector('.tab-dirty') !== dirty) dirtyChanged = true;
      }
      if (labelChanged || dirtyChanged) render();
    },
    toggleSplit: () => {
      const editing = !!document.activeElement?.closest('.cm-editor');
      const next = layout.split ? closeSplit(layout, idsOf(tabs)) : openSplit(layout, idsOf(tabs));
      commit(next, editing);
    },
    focusPane: (pane) => {
      if (!layout.split && pane === 'right') return;
      if (layout.focus === pane) return;
      layout = { ...layout, focus: pane };
      persist();
      // The accent is a pane class, not a tab-bar rebuild. Rebuilding here
      // destroyed the button under a click that was still in progress.
      options.onFocus(pane, tabById(layout[pane]), viewMode[pane], assignmentOf(layout));
    },
    splitEnabled: () => layout.split,
    focusedPane: () => layout.focus,
    paneTab: (pane) => (pane === 'right' && !layout.split ? null : layout[pane]),
    ratio: () => ratio,
    setRatio: (value) => {
      if (!Number.isFinite(value)) return;
      ratio = Math.min(1, Math.max(0, value));
      persist();
    },
    viewMode: (pane) => viewMode[pane],
    setViewMode: (pane, mode) => {
      viewMode[pane] = mode;
      persist();
    },
  };
}
