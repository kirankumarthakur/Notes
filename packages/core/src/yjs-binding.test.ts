import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import type { ElementId } from './ids';
import type { PageDocument } from './page/page-document';
import { createPageDocument } from './page/yjs-page-document';
import { penStroke, probe, textBlock } from './testing/page-fixtures';
import { getYjsTextBinding } from './yjs-binding';

describe('getYjsTextBinding', () => {
  it('gives the live text of a text block', () => {
    const page = createPageDocument();
    const id = page.addTextBlock(textBlock('hello'));
    const binding = getYjsTextBinding(page);
    const body = binding.textBody(id);

    expect(body).toBeInstanceOf(Y.Text);
    expect(body?.toString()).toBe('hello');
    expect(binding.textBody(id)).toBe(body);

    const events = probe(page);
    body?.insert(5, ' world');
    expect(page.getTextBlockMarkdown(id)).toBe('hello world');
    expect(events.changes).toMatchObject([{ origin: 'local', textEdited: [id], updated: [] }]);
    expect(events.updates).toHaveLength(1);
  });

  it('has no text for strokes, unknown ids or removed blocks', () => {
    const page = createPageDocument();
    const binding = getYjsTextBinding(page);
    const strokeId = page.addStroke(penStroke());
    const textId = page.addTextBlock(textBlock('text'));
    expect(binding.textBody(strokeId)).toBeUndefined();
    expect(binding.textBody('0000000000000000' as ElementId)).toBeUndefined();
    page.removeElements([textId]);
    expect(binding.textBody(textId)).toBeUndefined();
  });

  it('shares the page’s single undo history', () => {
    const page = createPageDocument();
    const id = page.addTextBlock(textBlock(''));
    const binding = getYjsTextBinding(page);
    const origin = { name: 'editor binding' };
    binding.undoManager.addTrackedOrigin(origin);
    expect(binding.undoManager).toBeInstanceOf(Y.UndoManager);

    const body = binding.textBody(id);
    body?.doc?.transact(() => body.insert(0, 'typed'), origin);
    expect(page.canUndo).toBe(true);
    expect(page.undo()).toBe('applied');
    expect(page.getTextBlockMarkdown(id)).toBe('');
    expect(page.redo()).toBe('applied');
    expect(page.getTextBlockMarkdown(id)).toBe('typed');
  });

  it('throws TypeError for a page document it did not create', () => {
    const real = createPageDocument();
    const impostor = Object.create(real) as PageDocument;
    expect(() => getYjsTextBinding(impostor)).toThrow(TypeError);
    expect(() => getYjsTextBinding({} as PageDocument)).toThrow(TypeError);
    expect(() => getYjsTextBinding(null as unknown as PageDocument)).toThrow(TypeError);
  });
});
