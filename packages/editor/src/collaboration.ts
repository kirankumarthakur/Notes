import { Compartment } from '@codemirror/state';
import type { Extension } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import type { PluginValue, ViewUpdate } from '@codemirror/view';
import type { ElementId, PageDocument, Unsubscribe } from '@inkleaf/core';
import { getYjsTextBinding } from '@inkleaf/core/yjs-binding';
import type { YjsTextBinding } from '@inkleaf/core/yjs-binding';
import { YSyncConfig, ySync, ySyncAnnotation, ySyncFacet } from 'y-codemirror.next';
import type { YRange } from 'y-codemirror.next';
import type * as Y from 'yjs';
import { editorFocus, focusChange } from './editor-focus';

const IS_APPLE_PLATFORM =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform);

/**
 * Whether a key press is the platform's undo or redo chord.
 *
 * This reads the event itself instead of going through a keymap: a keymap matches a letter key
 * without regard to Shift first, and some input sources report Mod-Shift-Z with a lower-case
 * `z` — which would then undo where the user asked to redo.
 */
function historyKey(event: KeyboardEvent): 'undo' | 'redo' | null {
  const hasModifier = IS_APPLE_PLATFORM ? event.metaKey && !event.ctrlKey : event.ctrlKey;
  if (!hasModifier || event.altKey) return null;
  const key = event.key.toLowerCase();
  if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
  if (key === 'y' && !event.shiftKey && !IS_APPLE_PLATFORM) return 'redo';
  return null;
}

/** What the undo manager reports about a step; the part of Yjs's event that is used here. */
interface StackItemEvent {
  readonly stackItem: { readonly meta: Map<unknown, unknown> };
  readonly changedParentTypes: ReadonlyMap<unknown, unknown>;
}

/**
 * Joins one editor to the page's undo manager.
 *
 * The sync plugin writes keystrokes to the text in transactions whose origin is its own
 * configuration object; tracking that origin puts them in the page's single history, where
 * consecutive ones merge by the manager's capture timeout. The plugin also remembers where the
 * selection was before each step, and puts it back when the step is undone.
 */
class UndoParticipant implements PluginValue {
  private readonly sync: YSyncConfig;
  private selectionBeforeChange: YRange | null = null;

  constructor(
    private readonly view: EditorView,
    private readonly undoManager: Y.UndoManager,
    private readonly page: PageDocument,
  ) {
    this.sync = view.state.facet(ySyncFacet);
    undoManager.on('stack-item-added', this.rememberSelection);
    undoManager.on('stack-item-popped', this.restoreSelection);
    undoManager.addTrackedOrigin(this.sync);
  }

  update(update: ViewUpdate): void {
    const isOwn = update.transactions.every(
      (transaction) => transaction.annotation(ySyncAnnotation) === undefined,
    );
    if (isOwn && update.docChanged) {
      // This plugin runs before the sync plugin, so the text is still as it was before the
      // change, and so must be the selection that is recorded against it.
      this.selectionBeforeChange = this.sync.toYRange(update.startState.selection.main);
    } else if (isOwn && update.selectionSet) {
      this.selectionBeforeChange = this.sync.toYRange(update.state.selection.main);
      // Typing merges into one step only while the caret stays where typing left it.
      this.page.commitUndoStep();
    }
    if (focusChange(update) === false) this.page.commitUndoStep();
  }

  destroy(): void {
    this.undoManager.off('stack-item-added', this.rememberSelection);
    this.undoManager.off('stack-item-popped', this.restoreSelection);
    this.undoManager.removeTrackedOrigin(this.sync);
  }

  private readonly rememberSelection = ({
    stackItem,
    changedParentTypes,
  }: StackItemEvent): void => {
    const isAboutThisText = changedParentTypes.has(this.sync.ytext);
    if (isAboutThisText && this.selectionBeforeChange !== null && !stackItem.meta.has(this)) {
      stackItem.meta.set(this, this.selectionBeforeChange);
    }
  };

  private readonly restoreSelection = ({ stackItem }: StackItemEvent): void => {
    const remembered: unknown = stackItem.meta.get(this);
    if (remembered === undefined) return;
    try {
      const selection = this.sync.fromYRange(remembered as YRange);
      this.view.dispatch({ selection });
    } catch {
      // The position was in text that no longer exists; the caret stays where it is.
    }
  };
}

/**
 * Binds a CodeMirror editor to a text block of a page.
 *
 * The editor's document mirrors the block's CRDT text in both directions through
 * y-codemirror.next; edits made in the editor are undoable through the page's history, and
 * Mod-Z in the editor undoes whatever the page did last — ink included. When an undo re-creates
 * the block after it was removed, the block has a new text object and the editor is bound to
 * that one.
 */
export class TextBlockBinding {
  private readonly yjs: YjsTextBinding;
  private readonly compartment = new Compartment();
  private text: Y.Text;
  private view: EditorView | null = null;
  private unsubscribe: Unsubscribe | null = null;

  /**
   * @throws TypeError if `page` was not made by `createPageDocument()`.
   * @throws RangeError if the page has no text block `textBlockId`.
   */
  constructor(
    private readonly page: PageDocument,
    private readonly textBlockId: ElementId,
  ) {
    this.yjs = getYjsTextBinding(page);
    const text = this.yjs.textBody(textBlockId);
    if (text === undefined) {
      throw new RangeError(`The page has no text block ${JSON.stringify(textBlockId)}`);
    }
    this.text = text;
  }

  /** The block's Markdown now: the document the editor must be created with. */
  get initialDocument(): string {
    return this.text.toString();
  }

  /** The extension that keeps the editor and the block in step. */
  get extension(): Extension {
    return [
      this.compartment.of(this.bindingTo(this.text)),
      EditorView.domEventHandlers({
        keydown: (event) => {
          const direction = historyKey(event);
          if (direction === null) return false;
          event.preventDefault();
          return direction === 'undo' ? this.undo() : this.redo();
        },
        // Undo from the browser's own menu or a shake gesture must not use the browser's
        // history of the contenteditable, which knows nothing of the page.
        beforeinput: (event) => {
          if (event.inputType === 'historyUndo') return this.undo();
          if (event.inputType === 'historyRedo') return this.redo();
          return false;
        },
      }),
      // Leaving the editor ends the undo step that typing was merging into.
      editorFocus,
    ];
  }

  /** Starts following the page with the editor made from {@link initialDocument}. */
  attach(view: EditorView): void {
    this.view = view;
    this.unsubscribe = this.page.onChange((change) => {
      if (change.added.includes(this.textBlockId)) this.rebind();
    });
  }

  destroy(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.view = null;
  }

  private bindingTo(text: Y.Text): Extension {
    const { undoManager } = this.yjs;
    const { page } = this;
    return [
      ySyncFacet.of(new YSyncConfig(text, null)),
      // Before the sync plugin, so the selection is recorded before a change reaches the text.
      ViewPlugin.define((view) => new UndoParticipant(view, undoManager, page)),
      ySync,
    ];
  }

  private rebind(): void {
    const text = this.yjs.textBody(this.textBlockId);
    const { view } = this;
    if (view === null || text === undefined || text === this.text) return;
    this.text = text;
    // The sync plugin reads its text once, when it is created: take the old one out first so
    // that the new configuration gets a new plugin.
    view.dispatch({ effects: this.compartment.reconfigure([]) });
    const binding = this.bindingTo(text);
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: text.toString() },
      effects: this.compartment.reconfigure(binding),
    });
  }

  private undo(): boolean {
    this.page.undo();
    return true;
  }

  private redo(): boolean {
    this.page.redo();
    return true;
  }
}
