import type { ChangeSpec, EditorState } from '@codemirror/state';
import { WidgetType } from '@codemirror/view';
import type { EditorView } from '@codemirror/view';

const TASK_MARKER = /^\[([ xX])\]$/;

/**
 * The change that ticks or unticks the task marker starting at `markerFrom`, or `null` if there
 * is no task marker there (the document changed since the checkbox was drawn).
 */
export function toggleTaskMarker(state: EditorState, markerFrom: number): ChangeSpec | null {
  const match = TASK_MARKER.exec(state.sliceDoc(markerFrom, markerFrom + 3));
  if (match === null) return null;
  return { from: markerFrom + 1, to: markerFrom + 2, insert: match[1] === ' ' ? 'x' : ' ' };
}

/** A checkbox in place of `[ ]` or `[x]`. Clicking it edits the text, read-only or not. */
export class TaskCheckboxWidget extends WidgetType {
  constructor(readonly isChecked: boolean) {
    super();
  }

  override eq(other: TaskCheckboxWidget): boolean {
    return other.isChecked === this.isChecked;
  }

  override toDOM(view: EditorView): HTMLElement {
    const document = view.dom.ownerDocument;
    const wrapper = document.createElement('span');
    wrapper.className = 'il-task';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'il-task-checkbox';
    checkbox.checked = this.isChecked;
    checkbox.setAttribute('aria-label', 'Task done');
    // The checkbox must not take focus from the text: ticking a task is not a caret move.
    checkbox.addEventListener('mousedown', (event) => event.preventDefault());
    checkbox.addEventListener('click', (event) => {
      // The document is the source of truth; the box is redrawn from the edit below.
      event.preventDefault();
      const change = toggleTaskMarker(view.state, view.posAtDOM(wrapper));
      if (change !== null) view.dispatch({ changes: change, userEvent: 'input.toggle-task' });
    });
    wrapper.append(checkbox);
    return wrapper;
  }

  /** The widget handles its own clicks; the editor must not move the caret for them. */
  override ignoreEvent(): boolean {
    return true;
  }
}

/** A list bullet in place of `-`, `*` or `+`. */
export class BulletWidget extends WidgetType {
  override eq(): boolean {
    return true;
  }

  override toDOM(view: EditorView): HTMLElement {
    const bullet = view.dom.ownerDocument.createElement('span');
    bullet.className = 'il-prefix il-bullet';
    bullet.setAttribute('aria-hidden', 'true');
    bullet.textContent = '•';
    return bullet;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}
