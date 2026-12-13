// @vitest-environment happy-dom
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { createPageDocument } from '@inkleaf/core';
import type { ElementId, PageDocument } from '@inkleaf/core';
import { afterEach, describe, expect, it } from 'vitest';
import { TextBlockBinding } from './collaboration';

interface BoundEditor {
  readonly view: EditorView;
  readonly binding: TextBlockBinding;
}

const openEditors: BoundEditor[] = [];

function openEditor(page: PageDocument, textBlockId: ElementId): BoundEditor {
  const binding = new TextBlockBinding(page, textBlockId);
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({ doc: binding.initialDocument, extensions: [binding.extension] }),
  });
  binding.attach(view);
  const editor = { view, binding };
  openEditors.push(editor);
  return editor;
}

function createPageWithBlock(markdown = ''): { page: PageDocument; blockId: ElementId } {
  const page = createPageDocument();
  const blockId = page.addTextBlock({ x: 0, y: 0, width: 400, mathSyntax: 'latex', markdown });
  return { page, blockId };
}

function type(view: EditorView, text: string): void {
  const { head } = view.state.selection.main;
  view.dispatch({
    changes: { from: head, insert: text },
    selection: { anchor: head + text.length },
    userEvent: 'input.type',
  });
}

/** Sends every local update of each page to the other, as a sync would. */
function connect(first: PageDocument, second: PageDocument): void {
  first.onLocalUpdate((update) => second.applyUpdateBatches([[update]]));
  second.onLocalUpdate((update) => first.applyUpdateBatches([[update]]));
}

afterEach(() => {
  for (const { view, binding } of openEditors.splice(0)) {
    binding.destroy();
    view.destroy();
  }
});

describe('TextBlockBinding', () => {
  it('starts from the text of the block', () => {
    const { page, blockId } = createPageWithBlock('# Hello');
    const { view } = openEditor(page, blockId);
    expect(view.state.doc.toString()).toBe('# Hello');
  });

  it('refuses a block that does not exist and a page it cannot bind to', () => {
    const { page } = createPageWithBlock();
    expect(() => new TextBlockBinding(page, 'missing' as ElementId)).toThrow(RangeError);
    expect(() => new TextBlockBinding({} as PageDocument, 'missing' as ElementId)).toThrow(
      TypeError,
    );
  });

  it('writes edits made in the editor to the page', () => {
    const { page, blockId } = createPageWithBlock('one');
    const { view } = openEditor(page, blockId);
    const edited: ElementId[] = [];
    page.onChange((change) => edited.push(...change.textEdited));

    view.dispatch({ changes: { from: 3, insert: ' two' } });
    view.dispatch({ changes: { from: 0, to: 3, insert: 'ONE' } });

    expect(page.getTextBlockMarkdown(blockId)).toBe('ONE two');
    expect(edited).toEqual([blockId, blockId]);
  });

  it('shows changes made to the block elsewhere', () => {
    const { page, blockId } = createPageWithBlock('one');
    const { view } = openEditor(page, blockId);
    page.setTextBlockMarkdown(blockId, 'replaced');
    expect(view.state.doc.toString()).toBe('replaced');
  });

  it('puts typing into the page history, merging quick keystrokes into one step', () => {
    const { page, blockId } = createPageWithBlock('');
    const { view } = openEditor(page, blockId);
    type(view, 'a');
    type(view, 'b');
    type(view, 'c');
    expect(page.canUndo).toBe(true);

    expect(page.undo()).toBe('applied');
    expect(view.state.doc.toString()).toBe('');
    expect(page.getTextBlockMarkdown(blockId)).toBe('');
    expect(page.redo()).toBe('applied');
    expect(view.state.doc.toString()).toBe('abc');
  });

  it('starts a new undo step when the caret jumps', () => {
    const { page, blockId } = createPageWithBlock('');
    const { view } = openEditor(page, blockId);
    type(view, 'world');
    view.dispatch({ selection: { anchor: 0 } });
    type(view, 'hello ');
    expect(view.state.doc.toString()).toBe('hello world');

    page.undo();
    expect(view.state.doc.toString()).toBe('world');
    page.undo();
    expect(view.state.doc.toString()).toBe('');
  });

  it('starts a new undo step when the editor loses focus', async () => {
    // Longer than the delay after which the view announces a focus change.
    const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 30));
    const { page, blockId } = createPageWithBlock();
    const { view } = openEditor(page, blockId);
    view.focus();
    await settle();
    view.contentDOM.blur();
    type(view, 'one');
    // Still within the time in which keystrokes merge; only the blur separates the two.
    await settle();
    type(view, ' two');
    expect(page.getTextBlockMarkdown(blockId)).toBe('one two');

    page.undo();
    expect(page.getTextBlockMarkdown(blockId)).toBe('one');
  });

  it('puts the caret back where the undone text was', () => {
    const { page, blockId } = createPageWithBlock('start end');
    const { view } = openEditor(page, blockId);
    view.dispatch({ selection: { anchor: 5 } });
    type(view, ' middle');
    view.dispatch({ selection: { anchor: 0 } });

    page.undo();
    expect(view.state.doc.toString()).toBe('start end');
    expect(view.state.selection.main.head).toBe(5);
  });

  it('keeps text and other page edits in one history, in order', () => {
    const { page, blockId } = createPageWithBlock('');
    const { view } = openEditor(page, blockId);
    type(view, 'note');
    page.setPaper('grid');
    type(view, '!');

    page.undo();
    expect(view.state.doc.toString()).toBe('note');
    expect(page.getPaper()).toBe('grid');
    page.undo();
    expect(page.getPaper()).toBe('blank');
    expect(view.state.doc.toString()).toBe('note');
    page.undo();
    expect(view.state.doc.toString()).toBe('');
  });

  it('does not put edits from another replica into the history', () => {
    const { page, blockId } = createPageWithBlock('');
    const replica = createPageDocument(page.pageId);
    replica.applyUpdateBatches([[page.encodeState()]]);
    connect(page, replica);
    const { view } = openEditor(page, blockId);
    const { view: replicaView } = openEditor(replica, blockId);

    type(view, 'mine');
    page.commitUndoStep();
    type(replicaView, 'theirs ');
    expect(view.state.doc.toString()).toBe('theirs mine');

    page.undo();
    expect(view.state.doc.toString()).toBe('theirs ');
    expect(replicaView.state.doc.toString()).toBe('theirs ');
  });

  it('converges when two replicas edit the same block while apart', () => {
    const { page, blockId } = createPageWithBlock('shared');
    const replica = createPageDocument(page.pageId);
    replica.applyUpdateBatches([[page.encodeState()]]);
    const { view } = openEditor(page, blockId);
    const { view: replicaView } = openEditor(replica, blockId);

    view.dispatch({ changes: { from: 0, insert: 'A ' } });
    replicaView.dispatch({ changes: { from: 6, insert: ' B' } });
    replica.applyUpdateBatches([[page.encodeState()]]);
    page.applyUpdateBatches([[replica.encodeState()]]);

    expect(view.state.doc.toString()).toBe('A shared B');
    expect(replicaView.state.doc.toString()).toBe('A shared B');
  });

  it('binds to the new text when an undo brings a removed block back', () => {
    const { page, blockId } = createPageWithBlock('kept');
    const { view } = openEditor(page, blockId);
    page.removeElements([blockId]);
    expect(page.getElement(blockId)).toBeUndefined();

    page.undo();
    expect(page.getTextBlockMarkdown(blockId)).toBe('kept');
    expect(view.state.doc.toString()).toBe('kept');

    view.dispatch({ changes: { from: 4, insert: ' and edited' } });
    expect(page.getTextBlockMarkdown(blockId)).toBe('kept and edited');
    page.setTextBlockMarkdown(blockId, 'again');
    expect(view.state.doc.toString()).toBe('again');
  });

  it('leaves the page history alone once destroyed', () => {
    const { page, blockId } = createPageWithBlock('text');
    const { view, binding } = openEditor(page, blockId);
    binding.destroy();
    view.destroy();
    page.setTextBlockMarkdown(blockId, 'changed');
    expect(page.undo()).toBe('applied');
    expect(page.getTextBlockMarkdown(blockId)).toBe('text');
  });
});
