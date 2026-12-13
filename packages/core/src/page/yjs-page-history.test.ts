import { describe, expect, it } from 'vitest';
import { penStroke, probe, strokeOf, textBlock, textBlockOf } from '../testing/page-fixtures';
import { getYjsTextBinding } from '../yjs-binding';
import { createPageDocument } from './yjs-page-document';

describe('undo and redo', () => {
  it('walks back and forth through the steps', () => {
    const page = createPageDocument();
    const id = page.addStroke(penStroke());
    page.setStrokeStyle([id], { width: 8 });
    expect(page.canRedo).toBe(false);

    expect(page.undo()).toBe('applied');
    expect(strokeOf(page, id).style.width).toBe(2);
    expect(page.canRedo).toBe(true);
    expect(page.redo()).toBe('applied');
    expect(strokeOf(page, id).style.width).toBe(8);
    expect(page.redo()).toBe('nothing-to-undo');

    page.undo();
    page.undo();
    expect(page.elementCount).toBe(0);
    expect(page.redo()).toBe('applied');
    expect(page.redo()).toBe('applied');
    expect(strokeOf(page, id).style.width).toBe(8);
  });

  it('drops the redo steps when a new edit is made', () => {
    const page = createPageDocument();
    page.addStroke(penStroke());
    page.undo();
    expect(page.canRedo).toBe(true);
    page.addStroke(penStroke());
    expect(page.canRedo).toBe(false);
  });

  it('reports history changes when and only when canUndo or canRedo change', () => {
    const page = createPageDocument();
    const states: string[] = [];
    page.onHistoryChange(() => states.push(`${page.canUndo}/${page.canRedo}`));

    page.addStroke(penStroke());
    page.addStroke(penStroke());
    page.undo();
    page.undo();
    page.redo();
    page.addStroke(penStroke());

    expect(states).toEqual(['true/false', 'true/true', 'false/true', 'true/true', 'true/false']);
  });

  it('reports undo and redo as history changes that are persisted', () => {
    const page = createPageDocument();
    const id = page.addStroke(penStroke());
    const events = probe(page);
    page.undo();
    page.redo();
    expect(events.changes).toMatchObject([
      { origin: 'history', removed: [id], added: [] },
      { origin: 'history', added: [id], removed: [] },
    ]);
    expect(events.updates).toHaveLength(2);
  });

  it('re-creates a deleted text block as added, with a new text body', () => {
    const page = createPageDocument();
    const binding = getYjsTextBinding(page);
    const id = page.addTextBlock(textBlock('remember me'));
    const bodyBefore = binding.textBody(id);
    page.removeElements([id]);
    expect(binding.textBody(id)).toBeUndefined();
    const events = probe(page);

    expect(page.undo()).toBe('applied');

    expect(events.changes).toMatchObject([{ origin: 'history', added: [id], updated: [] }]);
    expect(page.getTextBlockMarkdown(id)).toBe('remember me');
    expect(textBlockOf(page, id)).toMatchObject({ x: 40, y: 40, width: 400 });
    expect(binding.textBody(id)).toBeDefined();
    expect(binding.textBody(id)).not.toBe(bodyBefore);
  });

  it('undoes only this instance’s edits, never remote ones', () => {
    const page = createPageDocument();
    const other = createPageDocument(page.pageId);
    const remoteId = other.addStroke(penStroke());
    page.applyUpdateBatches([[other.encodeState()]]);
    expect(page.canUndo).toBe(false);
    expect(page.undo()).toBe('nothing-to-undo');

    const localId = page.addStroke(penStroke({ y: 10 }));
    expect(page.undo()).toBe('applied');
    expect(page.getElement(localId)).toBeUndefined();
    expect(page.getElement(remoteId)).toBeDefined();
    expect(page.undo()).toBe('nothing-to-undo');
  });

  it('says so when the step to undo was superseded by another replica', () => {
    const page = createPageDocument();
    const other = createPageDocument(page.pageId);
    const id = page.addStroke(penStroke());
    other.applyUpdateBatches([[page.encodeState()]]);

    page.setStrokeStyle([id], { width: 9 });
    other.removeElements([id]);
    page.applyUpdateBatches([[other.encodeState()]]);
    expect(page.getElement(id)).toBeUndefined();

    // Both remaining steps (restyle, add) concern a stroke that no longer exists.
    expect(page.undo()).toBe('nothing-to-undo');
    expect(page.canUndo).toBe(false);
    expect(page.getElement(id)).toBeUndefined();
  });
});
