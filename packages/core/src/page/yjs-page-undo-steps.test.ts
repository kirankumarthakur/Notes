import { describe, expect, it, vi } from 'vitest';
import { translationAffine } from '../geometry';
import type { ElementId } from '../ids';
import { idsOf, image, penStroke, textBlock } from '../testing/page-fixtures';
import { getYjsTextBinding } from '../yjs-binding';
import type { PageDocument } from './page-document';
import { createPageDocument } from './yjs-page-document';

// Yjs reads the clock through a reference it takes when its modules load, so the fake clock has
// to be in place before the imports above are evaluated, and stays for the whole file.
vi.hoisted(() => {
  vi.useFakeTimers();
});

/** Types into a text block the way the editor binding does: its own origin, tracked by undo. */
function createTypist(page: PageDocument, textBlockId: ElementId): (text: string) => void {
  const binding = getYjsTextBinding(page);
  const origin = { name: 'editor binding' };
  binding.undoManager.addTrackedOrigin(origin);
  return (text) => {
    const body = binding.textBody(textBlockId);
    if (body === undefined) {
      throw new Error('The text block has no body');
    }
    body.doc?.transact(() => body.insert(body.length, text), origin);
  };
}

function undoUntilEmpty(page: PageDocument): number {
  let steps = 0;
  while (page.canUndo) {
    expect(page.undo()).toBe('applied');
    steps += 1;
    if (steps > 1000) {
      throw new Error('Undo never emptied the history');
    }
  }
  return steps;
}

describe('one mutation, one undo step', () => {
  it.each([0, 1, 150, 499, 500, 2000])(
    'needs N undos for N strokes drawn %i ms apart',
    (spacingMs) => {
      const page = createPageDocument();
      const ids: ElementId[] = [];
      for (let index = 0; index < 10; index += 1) {
        ids.push(page.addStroke(penStroke({ y: index })));
        vi.advanceTimersByTime(spacingMs);
      }

      for (let remaining = 10; remaining > 0; remaining -= 1) {
        expect(page.elementCount).toBe(remaining);
        expect(page.undo()).toBe('applied');
        expect(page.getElement(ids[remaining - 1] as ElementId)).toBeUndefined();
      }
      expect(page.elementCount).toBe(0);
      expect(page.canUndo).toBe(false);
      expect(page.undo()).toBe('nothing-to-undo');
    },
  );

  it('keeps every kind of mutation in its own step, even back to back', () => {
    const page = createPageDocument();
    const strokeId = page.addStroke(penStroke({ sampleCount: 9 }));
    const textId = page.addTextBlock(textBlock('text'));
    const imageId = page.addImage(image());
    page.transformElements([strokeId], translationAffine(5, 5));
    page.setStrokeStyle([strokeId], { width: 7 });
    page.eraseStrokeIntervals(strokeId, [{ from: 1, to: 2 }]);
    page.setTextBlockFrame(textId, { x: 99 });
    page.setTextBlockMarkdown(textId, 'changed');
    page.setImageFrame(imageId, { width: 50 });
    page.setImageLocked(imageId, true);
    page.bringToFront([strokeId]);
    page.setPaper('grid');
    page.replaceStrokes([strokeId], [penStroke()]);
    page.removeElements([imageId]);
    page.transact(() => page.setPaper('dots'));

    // bringToFront wrote nothing (the stroke was already on top of its layer).
    expect(undoUntilEmpty(page)).toBe(14);
    expect(page.elementCount).toBe(0);
    expect(page.getPaper()).toBe('blank');
  });

  it('never merges a stroke with typing, on either side', () => {
    const page = createPageDocument();
    const textId = page.addTextBlock(textBlock(''));
    const type = createTypist(page, textId);

    type('a');
    vi.advanceTimersByTime(50);
    type('b');
    vi.advanceTimersByTime(50);
    const strokeId = page.addStroke(penStroke());
    vi.advanceTimersByTime(50);
    type('c');
    vi.advanceTimersByTime(50);
    type('d');

    expect(page.getTextBlockMarkdown(textId)).toBe('abcd');
    expect(page.undo()).toBe('applied');
    expect(page.getTextBlockMarkdown(textId)).toBe('ab');
    expect(page.getElement(strokeId)).toBeDefined();
    expect(page.undo()).toBe('applied');
    expect(page.getElement(strokeId)).toBeUndefined();
    expect(page.getTextBlockMarkdown(textId)).toBe('ab');
    expect(page.undo()).toBe('applied');
    expect(page.getTextBlockMarkdown(textId)).toBe('');
    expect(page.undo()).toBe('applied');
    expect(page.getElement(textId)).toBeUndefined();
    expect(page.canUndo).toBe(false);
  });

  it('merges only consecutive keystrokes, and only within the capture timeout', () => {
    const page = createPageDocument();
    const textId = page.addTextBlock(textBlock(''));
    const type = createTypist(page, textId);

    type('a');
    vi.advanceTimersByTime(100);
    type('b');
    vi.advanceTimersByTime(600);
    type('c');
    vi.advanceTimersByTime(100);
    type('d');
    page.commitUndoStep();
    type('e');

    page.undo();
    expect(page.getTextBlockMarkdown(textId)).toBe('abcd');
    page.undo();
    expect(page.getTextBlockMarkdown(textId)).toBe('ab');
    page.undo();
    expect(page.getTextBlockMarkdown(textId)).toBe('');
  });

  it('makes a mutation issued from a change listener its own step', () => {
    const page = createPageDocument();
    let followUp: ElementId | undefined;
    const unsubscribe = page.onChange((change) => {
      if (change.added.length > 0 && followUp === undefined) {
        followUp = page.addStroke(penStroke({ y: 50 }));
      }
    });
    const first = page.addStroke(penStroke());
    unsubscribe();
    const third = page.addStroke(penStroke({ y: 100 }));

    expect(idsOf(page.listElements())).toEqual([first, followUp, third]);
    page.undo();
    expect(idsOf(page.listElements())).toEqual([first, followUp]);
    page.undo();
    expect(idsOf(page.listElements())).toEqual([first]);
    page.undo();
    expect(page.elementCount).toBe(0);
  });
});
