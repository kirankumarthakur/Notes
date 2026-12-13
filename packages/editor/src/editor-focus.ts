import { StateEffect, StateField } from '@codemirror/state';
import type { EditorState, Extension } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import type { ViewUpdate } from '@codemirror/view';

/** Reports whether the editor has focus; dispatched by the view, or directly by a test. */
export const setEditorFocused = StateEffect.define<boolean>();

/**
 * Focus, held in the state: what is revealed depends on it, and decorations that change the
 * vertical layout must be computable from the state alone.
 */
export const editorFocusField = StateField.define<boolean>({
  create: () => false,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setEditorFocused)) return effect.value;
    }
    return value;
  },
});

/**
 * Brings the field back in line with the DOM when the view's own notification was lost.
 *
 * CodeMirror announces a focus change in a transaction of its own, 10 ms after the DOM event. If
 * another update reaches the view first it schedules that transaction for the next microtask,
 * and drops it when the state has moved on again by then — which is what happens when a batch
 * of remote changes arrives just as the user leaves the block. The editor would then stay
 * revealed and editable without focus. So every update compares the field with the DOM, and a
 * difference is corrected as soon as the view is done updating.
 */
const focusReconciler = ViewPlugin.define((view) => {
  let isScheduled = false;
  let isDestroyed = false;

  const reconcile = (): void => {
    isScheduled = false;
    if (isDestroyed) return;
    const { hasFocus } = view;
    if (view.state.field(editorFocusField) !== hasFocus) {
      view.dispatch({ effects: setEditorFocused.of(hasFocus) });
    }
  };

  return {
    update(update: ViewUpdate): void {
      if (isScheduled || update.view.hasFocus === update.state.field(editorFocusField)) return;
      isScheduled = true;
      // Not now: a view cannot be updated from inside an update.
      queueMicrotask(reconcile);
    },
    destroy(): void {
      isDestroyed = true;
    },
  };
});

/**
 * Tracks focus in the editor state. One value, so that every part of the editor that includes
 * it shares a single field and a single notification.
 */
export const editorFocus: Extension = [
  editorFocusField,
  EditorView.focusChangeEffect.of((_state, isFocusing) => setEditorFocused.of(isFocusing)),
  focusReconciler,
];

/** Whether the editor of `state` has focus; `false` for a state that does not track it. */
export function isEditorFocused(state: EditorState): boolean {
  return state.field(editorFocusField, false) ?? false;
}

/**
 * What `update` did to the editor's focus: `true` if it gained it, `false` if it lost it and
 * `null` if it stayed as it was. Each change is reported by exactly one update.
 */
export function focusChange(update: ViewUpdate): boolean | null {
  const hasFocus = isEditorFocused(update.state);
  return hasFocus === isEditorFocused(update.startState) ? null : hasFocus;
}
