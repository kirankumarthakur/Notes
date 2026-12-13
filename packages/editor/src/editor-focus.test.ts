// @vitest-environment happy-dom
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it } from 'vitest';
import { editorFocus, focusChange, isEditorFocused, setEditorFocused } from './editor-focus';

/** Longer than the delay after which CodeMirror announces a focus change by itself. */
const FOCUS_NOTIFICATION_MS = 30;

const wait = (durationMs: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, durationMs));

const views: EditorView[] = [];

function mount(): { view: EditorView; changes: boolean[] } {
  const parent = document.createElement('div');
  document.body.append(parent);
  const changes: boolean[] = [];
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: 'text',
      extensions: [
        editorFocus,
        EditorView.updateListener.of((update) => {
          const hasFocus = focusChange(update);
          if (hasFocus !== null) changes.push(hasFocus);
        }),
      ],
    }),
  });
  views.push(view);
  return { view, changes };
}

afterEach(() => {
  for (const view of views.splice(0)) {
    view.destroy();
    view.dom.parentElement?.remove();
  }
});

describe('editorFocus', () => {
  it('is false for a state that does not track focus', () => {
    expect(isEditorFocused(EditorState.create({ doc: 'text' }))).toBe(false);
  });

  it('follows the effect', () => {
    const state = EditorState.create({ extensions: [editorFocus] });
    expect(isEditorFocused(state)).toBe(false);
    const focused = state.update({ effects: setEditorFocused.of(true) }).state;
    expect(isEditorFocused(focused)).toBe(true);
    expect(isEditorFocused(focused.update({ changes: { from: 0, insert: 'a' } }).state)).toBe(true);
  });

  it('reports gaining and losing focus once each', async () => {
    const { view, changes } = mount();
    view.focus();
    await wait(FOCUS_NOTIFICATION_MS);
    expect(isEditorFocused(view.state)).toBe(true);
    expect(changes).toEqual([true]);

    view.contentDOM.blur();
    await wait(FOCUS_NOTIFICATION_MS);
    expect(isEditorFocused(view.state)).toBe(false);
    expect(changes).toEqual([true, false]);
  });

  it('notices lost focus when changes arrive right after it', async () => {
    const { view, changes } = mount();
    view.focus();
    await wait(FOCUS_NOTIFICATION_MS);

    // Two updates in one task, before the view has announced the blur: its own announcement
    // is scheduled after the first and dropped because of the second.
    view.contentDOM.blur();
    view.dispatch({ changes: { from: 0, insert: 'a' } });
    view.dispatch({ changes: { from: 0, insert: 'b' } });
    await wait(FOCUS_NOTIFICATION_MS);

    expect(view.state.doc.toString()).toBe('batext');
    expect(isEditorFocused(view.state)).toBe(false);
    expect(changes).toEqual([true, false]);
  });

  it('notices focus when updates follow right after it', async () => {
    const { view, changes } = mount();
    view.focus();
    // Transactions without changes: this DOM reports a selection change synchronously, in the
    // middle of the update that draws a change, which no browser does.
    view.dispatch({});
    view.dispatch({});
    await Promise.resolve();
    expect(isEditorFocused(view.state)).toBe(true);
    await wait(FOCUS_NOTIFICATION_MS);
    expect(changes).toEqual([true]);
  });

  it('does not touch a view that was destroyed in the meantime', async () => {
    const { view, changes } = mount();
    view.focus();
    view.dispatch({});
    view.destroy();
    await wait(FOCUS_NOTIFICATION_MS);
    expect(changes).toEqual([]);
  });
});
