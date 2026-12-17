import { Compartment, EditorState, type TransactionSpec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { syllableGutter } from './syllable-gutter';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { findBindings, findHighlightPlugin } from './findbar';
import { grammarPlugin } from './grammar';
import { invisiblesPlugin, invisiblesStyles, setShowInvisiblesEffect, showInvisiblesField } from './invisibles';
import { markdownHighlight, markdownStyles, renderedModeField, setRenderedModeEffect } from './markdown';
import { spellcheckPlugin } from './spellcheck';
import { scriptureModeField, scripturePlugin, scriptureStyles, setScriptureModeEffect } from './scripture';
import { lyricsModeField, setLyricsModeEffect, sunoPlugin, sunoStyles } from './suno';
import { editorTheme } from './themes';
import { NOTE_CLOSE, NOTE_OPEN } from './notes';
import { computeWordCounts, type WordCountSnapshot } from './wordcount';

export interface EditorSnapshot {
  doc: string;
  cursorPos: number;
  counts: WordCountSnapshot;
}

export const WELCOME = `# Section 1 — Welcome

## Chapter One

Welcome to Simple Author. Sections (\`#\`) and chapters (\`##\`) build the outline on the left, and the word counts below track wherever your cursor is.

*Italics are set off in their own color — handy for inner voices, emphasis, or letters.*

[Notes]
Author notes live in blocks like this one. They stay visible while you write, and are stripped from every export.
[/Notes]

Open your manuscript, or select all and start typing. The story begins here.
`;

function withTrailingSpace(prefix: string): string {
  return prefix.endsWith(' ') ? prefix : `${prefix} `;
}

// Toolbar inserts leave the caret after the inserted text. A heading marker
// always includes its trailing space (`## `). A selection is prefixed per
// line, or wrapped, instead of being replaced by the marker.
export function linePrefixEdit(state: EditorState, prefix: string): TransactionSpec {
  const spaced = withTrailingSpace(prefix);
  const sel = state.selection.main;
  const doc = state.doc;

  if (sel.empty) {
    const line = doc.lineAt(sel.head);
    if (line.text.startsWith(spaced)) {
      const head = sel.head >= line.from + spaced.length ? sel.head - spaced.length : line.from;
      return {
        changes: { from: line.from, to: line.from + spaced.length, insert: '' },
        selection: { anchor: head },
        userEvent: 'input.insert',
      };
    }
    const existing = /^#{1,3} /.exec(line.text);
    if (existing) {
      return {
        changes: { from: line.from, to: line.from + existing[0].length, insert: spaced },
        selection: { anchor: line.from + spaced.length },
        userEvent: 'input.insert',
      };
    }
    return {
      changes: { from: line.from, insert: spaced },
      selection: { anchor: line.from + spaced.length },
      userEvent: 'input.insert',
    };
  }

  const startLine = doc.lineAt(sel.from);
  let endLine = doc.lineAt(sel.to);
  if (sel.to === endLine.from && endLine.number > startLine.number) {
    endLine = doc.line(endLine.number - 1);
  }

  const changes: { from: number; to?: number; insert: string }[] = [];
  for (let n = startLine.number; n <= endLine.number; n++) {
    const line = doc.line(n);
    if (line.text.startsWith(spaced)) continue;
    const existing = /^#{1,3} /.exec(line.text);
    if (existing) {
      changes.push({ from: line.from, to: line.from + existing[0].length, insert: spaced });
    } else {
      changes.push({ from: line.from, insert: spaced });
    }
  }

  return {
    changes,
    selection: { anchor: startLine.from + spaced.length },
    userEvent: 'input.insert',
  };
}

export function wrapEdit(state: EditorState, before: string, after: string): TransactionSpec {
  const { from, to } = state.selection.main;
  const selected = state.doc.sliceString(from, to);
  const insert = `${before}${selected}${after}`;
  // Nothing selected: caret between the markers, ready to type.
  // Something selected: wrap it and leave the caret after the closing marker.
  const anchor = selected.length === 0 ? from + before.length : from + insert.length;
  return {
    changes: { from, to, insert },
    selection: { anchor },
    userEvent: 'input.insert',
  };
}

export type EditorPane = 'left' | 'right';

export interface WriterEditor {
  view: EditorView;
  getContent: () => string;
  setContent: (text: string) => void;
  getState: () => EditorState;
  setState: (state: EditorState) => void;
  getScrollTop: () => number;
  setScrollTop: (top: number) => void;
  wrapSelection: (before: string, after: string) => void;
  insertLinePrefix: (prefix: string) => void;
  scrollTo: (pos: number) => void;
  scrollToRange: (from: number, to: number) => void;
  wrapInNotes: () => void;
  insertBlock: (text: string, placement: 'top' | 'cursor' | 'end') => void;
  setShowNotes: (show: boolean) => void;
  setShowInvisibles: (show: boolean) => void;
  setRenderedMode: (on: boolean) => void;
  setScriptureHighlight: (on: boolean) => void;
  setLyricsHighlight: (on: boolean) => void;
  setSyllableGutter: (on: boolean) => void;
}

export interface EditorSession {
  createState: (content: string) => EditorState;
  placeholder: () => EditorState;
  // State swaps must not autosave the empty placeholder over a manuscript.
  suppress: (on: boolean) => void;
  openPane: (parent: HTMLElement, shell: HTMLElement, pane: EditorPane) => WriterEditor;
}

function emitSnapshot(view: EditorView, onUpdate: (snapshot: EditorSnapshot) => void): void {
  const doc = view.state.doc.toString();
  const cursorPos = view.state.selection.main.head;
  onUpdate({ doc, cursorPos, counts: computeWordCounts(doc, cursorPos) });
}

export function createEditorSession(
  onUpdate: (pane: EditorPane, snapshot: EditorSnapshot) => void,
  draftKeyFor: (pane: EditorPane) => string | null,
): EditorSession {
  const syllableCompartment = new Compartment();
  const paneOfView = new WeakMap<EditorView, EditorPane>();
  let suppressed = false;

  // Shared by every tab's EditorState and both panes, so a document keeps
  // its selection and undo history when it moves from one pane to the other.
  const extensions = [
    syllableCompartment.of([]),
    history(),
    keymap.of([...findBindings, ...defaultKeymap, ...historyKeymap]),
    findHighlightPlugin,
    grammarPlugin,
    editorTheme(),
    markdownStyles,
    invisiblesStyles,
    renderedModeField,
    markdownHighlight,
    showInvisiblesField,
    invisiblesPlugin,
    scriptureModeField,
    scripturePlugin,
    scriptureStyles,
    lyricsModeField,
    sunoPlugin,
    sunoStyles,
    spellcheckPlugin,
    EditorView.lineWrapping,
    EditorView.updateListener.of((update) => {
      if (suppressed) return;
      const pane = paneOfView.get(update.view);
      if (!pane) return;
      if (update.docChanged) {
        const key = draftKeyFor(pane);
        if (key) {
          try {
            localStorage.setItem(key, update.state.doc.toString());
          } catch {
            /* storage unavailable */
          }
        }
      }
      if (update.docChanged || update.selectionSet) {
        emitSnapshot(update.view, (snapshot) => onUpdate(pane, snapshot));
      }
    }),
  ];

  const createState = (content: string) => EditorState.create({ doc: content, extensions });

  function openPane(parent: HTMLElement, shell: HTMLElement, pane: EditorPane): WriterEditor {
    const view = new EditorView({ state: createState(''), parent });
    paneOfView.set(view, pane);

    // Line heights are measured with the fallback font until Crimson Pro
    // arrives; without a re-measure, clicks resolve against stale geometry.
    void document.fonts?.ready.then(() => view.requestMeasure());

    return {
      view,
      getContent: () => view.state.doc.toString(),
      getState: () => view.state,
      setState: (state: EditorState) => {
        view.setState(state);
        view.requestMeasure();
      },
      getScrollTop: () => view.scrollDOM.scrollTop,
      setScrollTop: (top: number) => {
        view.scrollDOM.scrollTop = top;
        requestAnimationFrame(() => {
          if (Math.abs(view.scrollDOM.scrollTop - top) > 1) view.scrollDOM.scrollTop = top;
        });
      },
    setContent: (text: string) => {
      // Pin the cursor to the start of the newly opened document. Leaving it
      // to selection mapping can strand the caret off-screen, and WebKit
      // scrolls to an off-screen caret when the first click focuses the
      // editor — turning that click into a drag selection.
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
        selection: { anchor: 0 },
        effects: EditorView.scrollIntoView(0),
      });
    },
    wrapSelection: (before: string, after: string) => {
      view.dispatch(wrapEdit(view.state, before, after));
      view.focus();
    },
    insertLinePrefix: (prefix: string) => {
      view.dispatch(linePrefixEdit(view.state, prefix));
      view.focus();
    },
    scrollTo: (pos: number) => {
      view.dispatch({
        selection: { anchor: pos },
        effects: EditorView.scrollIntoView(pos, { y: 'start', yMargin: 80 }),
      });
      view.focus();
    },
    scrollToRange: (from: number, to: number) => {
      const max = view.state.doc.length;
      const start = Math.max(0, Math.min(from, max));
      const end = Math.max(start, Math.min(to, max));
      view.dispatch({
        selection: { anchor: start, head: end },
        effects: EditorView.scrollIntoView(start, { y: 'center' }),
      });
      view.focus();
    },
    wrapInNotes: () => {
      const { from, to } = view.state.selection.main;
      const doc = view.state.doc;
      const selected = doc.sliceString(from, to);
      // [Notes] and [/Notes] are only recognized alone on their own lines,
      // so pad with newlines when the insertion point touches other text.
      const prefix = from === 0 || doc.sliceString(from - 1, from) === '\n' ? '' : '\n';
      const suffix = to === doc.length || doc.sliceString(to, to + 1) === '\n' ? '' : '\n';
      if (selected.trim()) {
        const insert = `${prefix}${NOTE_OPEN}\n${selected}\n${NOTE_CLOSE}${suffix}`;
        view.dispatch({
          changes: { from, to, insert },
          selection: { anchor: from + insert.length },
          userEvent: 'input.insert',
        });
      } else {
        const block = `${prefix}${NOTE_OPEN}\n\n${NOTE_CLOSE}${suffix}`;
        view.dispatch({
          changes: { from, to, insert: block },
          selection: { anchor: from + prefix.length + NOTE_OPEN.length + 1 },
          userEvent: 'input.insert',
        });
      }
      view.focus();
    },
    insertBlock: (text: string, placement: 'top' | 'cursor' | 'end') => {
      const doc = view.state.doc;
      let pos: number;
      if (placement === 'top') pos = 0;
      else if (placement === 'end') pos = doc.length;
      else pos = doc.lineAt(view.state.selection.main.head).from;

      // Keep the block separated from surrounding text by blank lines.
      let prefix = '';
      if (pos > 0) {
        const before = doc.sliceString(Math.max(0, pos - 2), pos);
        if (!before.endsWith('\n')) prefix = '\n\n';
        else if (before !== '\n\n') prefix = '\n';
      }
      const suffix = pos === doc.length ? '\n' : '\n\n';

      const block = text.trim();
      view.dispatch({
        changes: { from: pos, insert: `${prefix}${block}${suffix}` },
        selection: { anchor: pos + prefix.length },
        effects: EditorView.scrollIntoView(pos + prefix.length, { y: 'start', yMargin: 80 }),
      });
      view.focus();
    },
    setShowNotes: (show: boolean) => {
      shell.classList.toggle('notes-hidden', !show);
      view.dom.classList.toggle('notes-hidden', !show);
    },
    setShowInvisibles: (show: boolean) => {
      view.dispatch({ effects: setShowInvisiblesEffect.of(show) });
    },
    setRenderedMode: (on: boolean) => {
      view.dispatch({ effects: setRenderedModeEffect.of(on) });
      shell.classList.toggle('rendered-mode', on);
    },
    setScriptureHighlight: (on: boolean) => {
      view.dispatch({ effects: setScriptureModeEffect.of(on) });
    },
    setLyricsHighlight: (on: boolean) => {
      view.dispatch({ effects: setLyricsModeEffect.of(on) });
    },
    setSyllableGutter: (on: boolean) => {
      view.dispatch({
        effects: syllableCompartment.reconfigure(on ? syllableGutter() : []),
      });
    },
    };
  }

  return {
    createState,
    placeholder: () => createState(''),
    suppress: (on: boolean) => {
      suppressed = on;
    },
    openPane,
  };
}