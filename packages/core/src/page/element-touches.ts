import * as Y from 'yjs';
import { ELEMENT_KEY } from './element-schema';

/** What one transaction did to the element stored under one id. */
export interface ElementTouch {
  /**
   * The element as an object was created, deleted or replaced — or the keys that give it its
   * identity (`kind`, and a text block's `body`) were. Anything bound to it must let go.
   */
  isReplaced: boolean;
  /** One of its own properties changed, including its cuts. */
  hasPropertyChange: boolean;
  /** The Markdown body of a text block was edited in place. */
  hasTextEdit: boolean;
}

const IDENTITY_KEYS: readonly string[] = [ELEMENT_KEY.kind, ELEMENT_KEY.body];

function changedKeysOf(event: Y.YEvent<Y.AbstractType<unknown>>): string[] {
  return event instanceof Y.YMapEvent ? [...(event.keysChanged as Set<string>)] : [];
}

/**
 * Sorts the events of one transaction, as delivered to a deep observer on the `elements` map, by
 * the element they concern. Purely structural: whether an element is readable before or after is
 * for the caller to decide.
 */
export function collectElementTouches(
  events: readonly Y.YEvent<Y.AbstractType<unknown>>[],
): Map<string, ElementTouch> {
  const touches = new Map<string, ElementTouch>();
  const touch = (id: string): ElementTouch => {
    let entry = touches.get(id);
    if (entry === undefined) {
      entry = { isReplaced: false, hasPropertyChange: false, hasTextEdit: false };
      touches.set(id, entry);
    }
    return entry;
  };

  for (const event of events) {
    const { path } = event;
    const id = path[0];
    if (id === undefined) {
      // The `elements` map itself: its changed keys are element ids.
      for (const key of changedKeysOf(event)) {
        touch(key).isReplaced = true;
      }
    } else if (typeof id !== 'string') {
      continue;
    } else if (path.length === 1) {
      if (changedKeysOf(event).some((key) => IDENTITY_KEYS.includes(key))) {
        touch(id).isReplaced = true;
      } else {
        touch(id).hasPropertyChange = true;
      }
    } else if (
      path.length === 2 &&
      path[1] === ELEMENT_KEY.body &&
      event.target instanceof Y.Text
    ) {
      touch(id).hasTextEdit = true;
    } else {
      // Cuts, and any nested structure a later version may add.
      touch(id).hasPropertyChange = true;
    }
  }
  return touches;
}
