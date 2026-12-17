import './styles.css';
import { analysisSnapshot, setAnalysisDocumentKey, setAnalysisFocus, setAnalysisListener, setAnalysisProgress } from './analysis';
import { setupContextMenu } from './context-menu';
import { createEditorSession, type EditorPane, type EditorSnapshot, type WriterEditor, WELCOME } from './editor';
import { downloadBlob, getExportBlob } from './export';
import { setupFindBar } from './findbar';
import { mountGrammarMenu } from './grammar';
import { createIssuesPanel } from './issues';
import { setupAppMenu } from './menu';
import { computeStats, getMode, type WritingMode } from './modes';
import { createOutline } from './outline';
import { syllablesRefreshEffect } from './syllable-gutter';
import { initPhonetics } from './phonetics';
import { initThesaurus } from './thesaurus';
import {
  isDesktopApp,
  openManuscript,
  saveExportBlob,
  saveManuscript,
  setWindowTitle,
} from './platform';
import { createPublishingModal } from './publishing-guide';
import { createReminders } from './reminders';
import { setupSplitLayout } from './split-layout';
import { initSpellcheck } from './spellcheck';
import { buildSunoLyrics, getStylePrompt, SUNO_STYLE_LIMIT } from './suno';
import { createTabs, type PaneAssignment, type TabsApi, type ViewMode } from './tabs';
import { applyTheme, type ThemeId } from './themes';
import { computeWordCounts } from './wordcount';

const statEls = [0, 1, 2].map((i) => ({
  label: document.getElementById(`stat-${i}-label`)!,
  value: document.getElementById(`stat-${i}-value`)!,
  unit: document.getElementById(`stat-${i}-unit`)!,
}));
const cursorContextEl = document.getElementById('cursor-context')!;
const modeSelect = document.getElementById('mode-select') as HTMLSelectElement;
const sunoSelect = document.getElementById('suno-select') as HTMLSelectElement;
const themeSelect = document.getElementById('theme-select') as HTMLSelectElement;
const exportSelect = document.getElementById('export-select') as HTMLSelectElement;
const templateSelect = document.getElementById('template-select') as HTMLSelectElement;
const viewMarkdownBtn = document.getElementById('btn-view-markdown') as HTMLButtonElement;
const viewRenderedBtn = document.getElementById('btn-view-rendered') as HTMLButtonElement;
const splitBtn = document.getElementById('btn-split') as HTMLButtonElement;
const fileInput = document.getElementById('file-input') as HTMLInputElement;

const paneLeft = document.getElementById('pane-left')!;
const paneRight = document.getElementById('pane-right')!;
const editorLeftEl = document.getElementById('editor')!;
const editorRightEl = document.getElementById('editor-right')!;
const emptyLeft = document.getElementById('pane-left-empty')!;
const emptyRight = document.getElementById('pane-right-empty')!;
const splitEl = document.getElementById('editor-split')!;
const divider = document.getElementById('pane-divider')!;

let currentMode: WritingMode = getMode(localStorage.getItem('simple-writer-mode'));
let tabsApi: TabsApi | null = null;
let focus: EditorPane = 'left';
let splitOn = false;
let ratioValue = 0.5;
let assignment: PaneAssignment = { split: false, left: null, right: null };
let editorRight: WriterEditor;

const outlineSidebar = document.getElementById('outline-sidebar')!;
const outlineToggle = document.getElementById('btn-outline') as HTMLButtonElement;
const notesToggle = document.getElementById('btn-toggle-notes') as HTMLButtonElement;
const marksToggle = document.getElementById('btn-toggle-marks') as HTMLButtonElement;

let scrollToPosition: (pos: number) => void = () => {};
let scrollToRange: (from: number, to: number) => void = () => {};
let issuesPanel: ReturnType<typeof createIssuesPanel> | null = null;

const outline = createOutline(outlineSidebar, (pos) => {
  scrollToPosition(pos);
});

function loadOutlineCollapsed(): boolean {
  return localStorage.getItem('simple-writer-outline-collapsed') === 'true';
}

function loadShowNotes(): boolean {
  return localStorage.getItem('simple-writer-show-notes') !== 'false';
}

function loadShowMarks(): boolean {
  return localStorage.getItem('simple-writer-show-marks') === 'true';
}

function paneElement(pane: EditorPane): HTMLElement {
  return pane === 'right' ? paneRight : paneLeft;
}

function editorSlot(pane: EditorPane): HTMLElement {
  return pane === 'right' ? editorRightEl : editorLeftEl;
}

function emptySlot(pane: EditorPane): HTMLElement {
  return pane === 'right' ? emptyRight : emptyLeft;
}

function editorFor(pane: EditorPane): WriterEditor {
  return pane === 'right' ? editorRight : editorLeft;
}

function focusedEditor(): WriterEditor {
  return editorFor(focus);
}

function notesVisible(): boolean {
  return notesToggle.getAttribute('aria-pressed') === 'true';
}

function marksVisible(): boolean {
  return marksToggle.getAttribute('aria-pressed') === 'true';
}

function snapshotFrom(editor: WriterEditor): EditorSnapshot {
  const doc = editor.getContent();
  const cursorPos = editor.view.state.selection.main.head;
  return { doc, cursorPos, counts: computeWordCounts(doc, cursorPos) };
}

function updateUI(snapshot: EditorSnapshot): void {
  const { counts, doc, cursorPos } = snapshot;

  const stats = computeStats(currentMode, doc, cursorPos);
  stats.forEach((stat, i) => {
    statEls[i].label.textContent = stat.label;
    statEls[i].value.textContent = stat.value;
    statEls[i].unit.textContent = stat.unit;
  });

  const parts: string[] = [];
  if (counts.sectionTitle !== '—') parts.push(counts.sectionTitle);
  if (counts.chapterTitle !== '—') parts.push(counts.chapterTitle);
  cursorContextEl.textContent = parts.length > 0 ? parts.join(' · ') : '';

  outline.update(doc, cursorPos);
  issuesPanel?.syncCursor(cursorPos);
  const tabId = assignment[focus];
  if (tabId) tabsApi?.refreshTitle(tabId, doc);
}

function clearFocusedReadout(): void {
  for (const el of statEls) el.value.textContent = '0';
  cursorContextEl.textContent = '';
  outline.update('', 0);
  issuesPanel?.show('', []);
}

function loadTheme(): ThemeId {
  const saved = localStorage.getItem('simple-writer-theme') as ThemeId | null;
  if (saved && ['forest', 'midnight', 'parchment', 'slate'].includes(saved)) {
    return saved;
  }
  return 'forest';
}

const outlineCollapsed = loadOutlineCollapsed();
outline.setCollapsed(outlineCollapsed);
outlineToggle.setAttribute('aria-pressed', String(!outlineCollapsed));

const showNotes = loadShowNotes();
const showMarks = loadShowMarks();

createReminders(document.getElementById('reminders-panel')!);

let draftKeyForPane: (pane: EditorPane) => string | null = () => null;
const session = createEditorSession(
  (pane, snapshot) => {
    if (pane === focus) updateUI(snapshot);
  },
  (pane) => draftKeyForPane(pane),
);
const editorLeft = session.openPane(editorLeftEl, paneLeft, 'left');
editorRight = session.openPane(editorRightEl, paneRight, 'right');

setAnalysisDocumentKey((view) => {
  if (!tabsApi) return null;
  const pane: EditorPane = view === editorRight.view ? 'right' : 'left';
  return tabsApi.draftKeyFor(pane);
});
setAnalysisFocus((view) => view === focusedEditor().view);

const analysisProgressEl = document.getElementById('analysis-progress')!;
const analysisProgressLabel = document.getElementById('analysis-progress-label')!;
const analysisProgressBar = document.getElementById('analysis-progress-bar') as HTMLElement;

function showAnalysisProgress(progress: { label: string; ratio: number } | null): void {
  if (!progress) {
    analysisProgressEl.hidden = true;
    return;
  }
  analysisProgressEl.hidden = false;
  analysisProgressLabel.textContent = progress.label;
  const pct = Math.round(Math.max(0, Math.min(1, progress.ratio)) * 100);
  analysisProgressBar.style.width = `${pct}%`;
  analysisProgressEl.setAttribute('aria-valuenow', String(pct));
  analysisProgressEl.setAttribute('aria-valuetext', progress.label);
}

setAnalysisProgress(showAnalysisProgress);

scrollToPosition = (pos) => {
  if (!assignment[focus]) return;
  focusedEditor().scrollTo(pos);
};
scrollToRange = (from, to) => {
  if (!assignment[focus]) return;
  focusedEditor().scrollToRange(from, to);
};
issuesPanel = createIssuesPanel(outlineSidebar, (from, to) => scrollToRange(from, to));
setAnalysisListener((snapshot, view) => {
  if (!tabsApi) return;
  const pane: EditorPane = view === editorRight.view ? 'right' : 'left';
  if (pane !== tabsApi.focusedPane()) return;
  issuesPanel?.show(view.state.doc.toString(), snapshot.chapters);
  issuesPanel?.syncCursor(view.state.selection.main.head);
});

notesToggle.textContent = showNotes ? 'Hide Notes' : 'Show Notes';
notesToggle.setAttribute('aria-pressed', String(showNotes));
marksToggle.textContent = showMarks ? 'Hide Marks' : 'Show Marks';
marksToggle.setAttribute('aria-pressed', String(showMarks));

function paintViewMode(mode: ViewMode): void {
  viewMarkdownBtn.classList.toggle('active', mode === 'markdown');
  viewMarkdownBtn.setAttribute('aria-pressed', String(mode === 'markdown'));
  viewRenderedBtn.classList.toggle('active', mode === 'rendered');
  viewRenderedBtn.setAttribute('aria-pressed', String(mode === 'rendered'));
}

function applyEditorMode(editor: WriterEditor, mode: WritingMode, rendered: boolean): void {
  editor.setScriptureHighlight(mode.scriptureHighlight);
  editor.setLyricsHighlight(mode.id === 'lyrics');
  editor.setSyllableGutter(mode.id === 'poetry');
  editor.setRenderedMode(rendered);
  editor.setShowInvisibles(marksVisible());
  editor.setShowNotes(notesVisible());
}

const sectionBtn = document.getElementById('btn-section') as HTMLButtonElement;
const chapterBtn = document.getElementById('btn-chapter') as HTMLButtonElement;
const outlineEmptyEl = document.querySelector('.outline-empty') as HTMLElement;

function applyChrome(mode: WritingMode): void {
  currentMode = mode;
  modeSelect.value = mode.id;

  sectionBtn.innerHTML = `<span class="tool-icon">${mode.topIcon}</span> ${mode.topLabel}`;
  sectionBtn.title = `${mode.topLabel} title (# )`;
  chapterBtn.innerHTML = `<span class="tool-icon">${mode.subIcon}</span> ${mode.subLabel}`;
  chapterBtn.title = `${mode.subLabel} title (## )`;

  templateSelect.replaceChildren();
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = 'Insert…';
  templateSelect.appendChild(placeholder);
  for (const template of mode.templates) {
    const option = document.createElement('option');
    option.value = template.id;
    option.textContent = template.label;
    templateSelect.appendChild(option);
  }

  outlineEmptyEl.innerHTML = mode.outlineEmptyHtml;
  sunoSelect.hidden = mode.id !== 'lyrics';
  localStorage.setItem('simple-writer-mode', mode.id);
}

function syncPaneChrome(): void {
  paneLeft.classList.toggle('pane-focused', splitOn && focus === 'left');
  paneRight.classList.toggle('pane-focused', splitOn && focus === 'right');
  splitBtn.setAttribute('aria-pressed', String(splitOn));
  for (const pane of ['left', 'right'] as const) {
    const vacant = assignment[pane] == null;
    editorSlot(pane).hidden = vacant;
    emptySlot(pane).hidden = !vacant;
    if (!vacant) editorFor(pane).view.requestMeasure();
  }
}

function showFocusedDocument(pane: EditorPane, tab: { modeId: string; filePath: string | null } | null, mode: ViewMode): void {
  focus = pane;
  paintViewMode(mode);
  syncPaneChrome();
  findBar.retarget(editorFor(pane).view, paneElement(pane));
  showAnalysisProgress(null);
  if (!tab) {
    clearFocusedReadout();
    void setWindowTitle(null);
    return;
  }
  applyChrome(getMode(tab.modeId));
  paintViewMode(mode);
  const editor = editorFor(pane);
  const snapshot = snapshotFrom(editor);
  updateUI(snapshot);
  const cached = analysisSnapshot(editor.view);
  issuesPanel?.show(snapshot.doc, cached.chapters);
  issuesPanel?.syncCursor(snapshot.cursorPos);
  void setWindowTitle(tab.filePath);
}

const splitLayout = setupSplitLayout({
  splitEl,
  left: paneLeft,
  right: paneRight,
  divider,
  getRatio: () => ratioValue,
  setRatio: (ratio) => {
    ratioValue = ratio;
  },
  commitRatio: (ratio) => {
    ratioValue = ratio;
    tabsApi?.setRatio(ratio);
  },
  isSplit: () => splitOn,
});

const findBar = setupFindBar(editorLeft.view, paneLeft, (view) =>
  view === editorRight.view ? paneRight : paneLeft,
);

const contextMenu = setupContextMenu({
  showRhymes: () => currentMode.id === 'poetry' || currentMode.id === 'lyrics',
  onOpen: (view) => {
    const pane: EditorPane = view === editorRight.view ? 'right' : 'left';
    tabsApi?.focusPane(pane);
  },
});
contextMenu.attach(editorLeft.view);
contextMenu.attach(editorRight.view);

function setFocusedViewMode(mode: ViewMode): void {
  const pane = tabsApi?.focusedPane() ?? focus;
  tabsApi?.setViewMode(pane, mode);
  paintViewMode(mode);
  if (assignment[pane]) editorFor(pane).setRenderedMode(mode === 'rendered');
}

function toggleViewMode(): void {
  const pane = tabsApi?.focusedPane() ?? focus;
  const current = tabsApi?.viewMode(pane) ?? 'markdown';
  setFocusedViewMode(current === 'markdown' ? 'rendered' : 'markdown');
}

let lastSplitToggle = 0;
function toggleSplit(): void {
  const now = performance.now();
  if (now - lastSplitToggle < 100) return;
  lastSplitToggle = now;
  tabsApi?.toggleSplit();
}

function toggleOutline(): void {
  const collapsed = !outlineSidebar.classList.contains('collapsed');
  outline.setCollapsed(collapsed);
  outlineToggle.setAttribute('aria-pressed', String(!collapsed));
  localStorage.setItem('simple-writer-outline-collapsed', String(collapsed));
}

function toggleNotes(): void {
  const visible = notesToggle.getAttribute('aria-pressed') !== 'true';
  editorLeft.setShowNotes(visible);
  editorRight.setShowNotes(visible);
  notesToggle.textContent = visible ? 'Hide Notes' : 'Show Notes';
  notesToggle.setAttribute('aria-pressed', String(visible));
  localStorage.setItem('simple-writer-show-notes', String(visible));
}

function toggleMarks(): void {
  const visible = marksToggle.getAttribute('aria-pressed') !== 'true';
  editorLeft.setShowInvisibles(visible);
  editorRight.setShowInvisibles(visible);
  marksToggle.textContent = visible ? 'Hide Marks' : 'Show Marks';
  marksToggle.setAttribute('aria-pressed', String(visible));
  localStorage.setItem('simple-writer-show-marks', String(visible));
}

function focusedHasDocument(): boolean {
  return assignment[focus] != null;
}

function handleNew(): void {
  tabsApi?.newTab(currentMode.blankDocument, currentMode.id);
}

async function handleOpen(): Promise<void> {
  if (isDesktopApp()) {
    try {
      const opened = await openManuscript();
      if (opened) tabsApi?.openDocument(opened.path, opened.text);
    } catch (error) {
      console.error('Failed to open manuscript:', error);
    }
    return;
  }
  fileInput.click();
}

async function handleSave(saveAs = false): Promise<void> {
  const tab = tabsApi?.activeTab();
  if (!tab || !focusedHasDocument()) return;
  const content = focusedEditor().getContent();

  if (isDesktopApp()) {
    // Capture the tab id now: the save dialog awaited below hands control
    // back to the user, who may switch tabs before it resolves. The write
    // must land on the tab that was active when Save was clicked, not
    // whichever tab happens to be active once the promise settles.
    const path = await saveManuscript(content, tab.filePath, saveAs);
    if (path) {
      tabsApi?.markSaved(tab.id, path, content);
      if (tabsApi?.activeTab()?.id === tab.id) void setWindowTitle(path);
    }
    return;
  }

  downloadBlob(new Blob([content], { type: 'text/markdown' }), 'manuscript.md');
  tabsApi?.markSaved(tab.id, null, content);
}

const publishModal = createPublishingModal();

tabsApi = createTabs({
  bars: {
    left: document.getElementById('tab-bar')!,
    right: document.getElementById('tab-bar-right')!,
  },
  createState: (content) => session.createState(content),
  placeholder: () => session.placeholder(),
  suppress: (on) => session.suppress(on),
  getPaneState: (pane) => editorFor(pane).getState(),
  setPaneState: (pane, state) => editorFor(pane).setState(state),
  getScroll: (pane) => editorFor(pane).getScrollTop(),
  setScroll: (pane, top) => editorFor(pane).setScrollTop(top),
  onMount: (pane, tab, mode) => {
    applyEditorMode(editorFor(pane), getMode(tab.modeId), mode === 'rendered');
  },
  onFocus: (pane, tab, mode, next) => {
    assignment = next;
    splitOn = next.split;
    showFocusedDocument(pane, tab, mode);
  },
  onSplitChange: (enabled, nextRatio) => {
    splitOn = enabled;
    ratioValue = nextRatio;
    syncPaneChrome();
    splitLayout.apply();
  },
  focusEditor: (pane) => {
    if (assignment[pane]) editorFor(pane).view.focus();
  },
  defaultModeId: () => currentMode.id,
  welcome: WELCOME,
});
draftKeyForPane = (pane) => tabsApi?.draftKeyFor(pane) ?? null;

modeSelect.addEventListener('change', () => {
  const mode = getMode(modeSelect.value);
  const tab = tabsApi?.activeTab();
  if (tab) tabsApi?.setActiveMode(mode.id);
  applyChrome(mode);
  if (tab && focusedHasDocument()) {
    applyEditorMode(focusedEditor(), mode, (tabsApi?.viewMode(focus) ?? 'markdown') === 'rendered');
    updateUI(snapshotFrom(focusedEditor()));
  }
});

templateSelect.addEventListener('change', () => {
  const template = currentMode.templates.find((t) => t.id === templateSelect.value);
  if (template && focusedHasDocument()) focusedEditor().insertBlock(template.content, template.placement);
  templateSelect.value = '';
});

function flashSunoFeedback(text: string): void {
  const placeholder = sunoSelect.options[0];
  const original = placeholder.textContent;
  placeholder.textContent = text;
  setTimeout(() => {
    placeholder.textContent = original;
  }, 1500);
}

sunoSelect.addEventListener('change', () => {
  const choice = sunoSelect.value;
  sunoSelect.value = '';
  if (!focusedHasDocument()) return;
  const doc = focusedEditor().getContent();

  if (choice === 'style') {
    const prompt = getStylePrompt(doc);
    if (!prompt) {
      flashSunoFeedback('No [Style] block');
      return;
    }
    void navigator.clipboard.writeText(prompt).then(() => {
      flashSunoFeedback(prompt.length > SUNO_STYLE_LIMIT ? `Copied — over ${SUNO_STYLE_LIMIT}!` : 'Copied ✓');
    });
  } else if (choice === 'lyrics') {
    const lyrics = buildSunoLyrics(doc);
    if (!lyrics) {
      flashSunoFeedback('Nothing to copy');
      return;
    }
    void navigator.clipboard.writeText(lyrics).then(() => flashSunoFeedback('Copied ✓'));
  }
});

viewMarkdownBtn.addEventListener('click', () => setFocusedViewMode('markdown'));
viewRenderedBtn.addEventListener('click', () => setFocusedViewMode('rendered'));
splitBtn.addEventListener('click', toggleSplit);

outlineToggle.addEventListener('click', toggleOutline);
notesToggle.addEventListener('click', toggleNotes);
marksToggle.addEventListener('click', toggleMarks);

const theme = loadTheme();
applyTheme(theme);
themeSelect.value = theme;

themeSelect.addEventListener('change', () => {
  const id = themeSelect.value as ThemeId;
  applyTheme(id);
  localStorage.setItem('simple-writer-theme', id);
});

document.getElementById('btn-section')!.addEventListener('click', () => {
  if (focusedHasDocument()) focusedEditor().insertLinePrefix('# ');
});

document.getElementById('btn-chapter')!.addEventListener('click', () => {
  if (focusedHasDocument()) focusedEditor().insertLinePrefix('## ');
});

document.getElementById('btn-italic')!.addEventListener('click', () => {
  if (focusedHasDocument()) focusedEditor().wrapSelection('*', '*');
});

document.getElementById('btn-notes')!.addEventListener('click', () => {
  if (focusedHasDocument()) focusedEditor().wrapInNotes();
});

document.getElementById('btn-save')!.addEventListener('click', (event) => {
  void handleSave(event.shiftKey);
});

document.getElementById('btn-publish-guide')!.addEventListener('click', () => {
  publishModal.open();
});

document.getElementById('btn-new')!.addEventListener('click', () => {
  handleNew();
});

exportSelect.addEventListener('change', async () => {
  const format = exportSelect.value as 'md' | 'txt' | 'epub' | '';
  if (!format) return;
  if (!focusedHasDocument()) {
    exportSelect.value = '';
    return;
  }

  const { blob, filename } = await getExportBlob(focusedEditor().getContent(), format);
  if (isDesktopApp()) {
    const saved = await saveExportBlob(filename, blob);
    if (!saved) downloadBlob(blob, filename);
  } else {
    downloadBlob(blob, filename);
  }

  exportSelect.value = '';
});

document.getElementById('btn-open')!.addEventListener('click', () => {
  void handleOpen();
});

fileInput.addEventListener('change', async () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  const text = await file.text();
  tabsApi?.openDocument(null, text);
  fileInput.value = '';
});

void initSpellcheck();

void initThesaurus();
void initPhonetics().then(() => {
  editorLeft.view.dispatch({ effects: syllablesRefreshEffect.of() });
  editorRight.view.dispatch({ effects: syllablesRefreshEffect.of() });
});

document.getElementById('btn-find')!.addEventListener('click', () => {
  findBar.retarget(focusedEditor().view, paneElement(focus));
  findBar.open();
});

mountGrammarMenu(document.getElementById('btn-grammar') as HTMLButtonElement, () => focusedEditor().view);

for (const pane of ['left', 'right'] as const) {
  const el = paneElement(pane);
  const selectPane = () => {
    if (tabsApi && tabsApi.focusedPane() !== pane) tabsApi.focusPane(pane);
  };
  el.addEventListener('mousedown', selectPane);
  el.addEventListener('focusin', selectPane);
}

window.addEventListener('keydown', (event) => {
  if (document.body.classList.contains('modal-open')) return;
  const mod = event.metaKey || event.ctrlKey;
  if (!mod || event.altKey || event.key !== '\\') return;
  event.preventDefault();
  if (event.shiftKey) {
    if (!tabsApi?.splitEnabled()) return;
    const next: EditorPane = tabsApi.focusedPane() === 'left' ? 'right' : 'left';
    tabsApi.focusPane(next);
    if (assignment[next]) editorFor(next).view.focus();
    return;
  }
  toggleSplit();
});

setupAppMenu({
  onNew: () => {
    handleNew();
  },
  onOpen: () => {
    void handleOpen();
  },
  onSave: () => {
    void handleSave(false);
  },
  onSaveAs: () => {
    void handleSave(true);
  },
  onToggleView: toggleViewMode,
  onToggleSplit: toggleSplit,
  onToggleNotes: toggleNotes,
  onToggleMarks: toggleMarks,
  onToggleOutline: toggleOutline,
  onPublishGuide: () => {
    publishModal.open();
  },
  onFind: () => {
    findBar.retarget(focusedEditor().view, paneElement(focus));
    findBar.open();
  },
}).catch((error) => {
  console.error('Failed to set up menu listeners:', error);
});
