/**
 * The one place the CRDT library shows through `@inkleaf/core`'s interfaces.
 *
 * This is a separate entry point (`@inkleaf/core/yjs-binding`) so that only the text editor can
 * reach it: ESLint forbids the import everywhere else. Everything else in the workspace sees
 * pages through `PageReader`, `PageEditor` and `PageHistory`.
 */
import type * as Y from 'yjs';
import type { ElementId } from './ids';
import type { PageDocument } from './page/page-document';
import { findYjsTextBinding } from './page/yjs-page-document';

export interface YjsTextBinding {
  /**
   * The live CRDT text of a text block, or `undefined` if there is no such block. After an undo
   * re-creates a deleted block (reported as `added` in the page's change event) this returns a
   * different object, and an editor must bind to it afresh.
   */
  textBody(id: ElementId): Y.Text | undefined;
  /** The page's shared undo manager, so the editor's keystrokes join the single history. */
  readonly undoManager: Y.UndoManager;
}

/**
 * The text binding of a page created by `createPageDocument`.
 *
 * @throws TypeError for any other implementation of `PageDocument`: only the Yjs-backed document
 * has CRDT text to bind to.
 */
export function getYjsTextBinding(page: PageDocument): YjsTextBinding {
  const binding = findYjsTextBinding(page);
  if (binding === undefined) {
    throw new TypeError('This page document was not created by createPageDocument()');
  }
  return binding;
}
