import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { rotationAffine, scalingAffine, translationAffine } from '../geometry';
import type { ElementId, PageId } from '../ids';
import { createElementId, createPageId, isIdString } from '../ids';
import { POSITION_QUANTUM } from '../stroke/stroke';
import { encodeStrokeSamples } from '../stroke/stroke-codec';
import { strokeSamplesFromPoints } from '../stroke/stroke-samples';
import {
  ASSET_HASH,
  HIGHLIGHTER_STYLE,
  PEN_STYLE,
  foreignUpdate,
  idsOf,
  image,
  imageOf,
  penStroke,
  probe,
  storedElements,
  strokeOf,
  textBlock,
  textBlockOf,
} from '../testing/page-fixtures';
import { createPageDocument } from './yjs-page-document';

const UNKNOWN_ID = 'zzzzzzzzzzzzzzzz' as ElementId;

describe('createPageDocument', () => {
  it('starts as an empty, editable page with default paper', () => {
    const pageId = createPageId();
    const page = createPageDocument(pageId);
    expect(page.pageId).toBe(pageId);
    expect(page.elementCount).toBe(0);
    expect(page.listElements()).toEqual([]);
    expect(page.getPaper()).toBe('blank');
    expect(page.canUndo).toBe(false);
    expect(page.canRedo).toBe(false);
    expect(page.hasPendingUpdates).toBe(false);
  });

  it('generates a page id when none is given and rejects a malformed one', () => {
    expect(isIdString(createPageDocument().pageId)).toBe(true);
    expect(() => createPageDocument('not-an-id' as PageId)).toThrow(RangeError);
  });
});

describe('adding elements', () => {
  it('adds a stroke as one change, one update and one snapshot', () => {
    const page = createPageDocument();
    const events = probe(page);
    const id = page.addStroke({ ...penStroke(), transform: translationAffine(5, 6) });

    expect(events.changes).toEqual([
      {
        origin: 'local',
        added: [id],
        updated: [],
        removed: [],
        textEdited: [],
        paperChanged: false,
      },
    ]);
    expect(events.updates).toHaveLength(1);
    expect(page.elementCount).toBe(1);

    const stroke = strokeOf(page, id);
    expect(stroke.style).toEqual(PEN_STYLE);
    expect(stroke.input).toBe('pen');
    expect(stroke.startedAt).toBe(1_000);
    expect(stroke.transform).toEqual([1, 0, 0, 1, 5, 6]);
    expect(stroke.cuts).toEqual([]);
    expect(stroke.samples.count).toBe(5);
    expect(Array.from(stroke.samples.positions)).toEqual([0, 0, 4, 0, 8, 0, 12, 0, 16, 0]);
  });

  it('exposes samples as they are stored, quantised', () => {
    const page = createPageDocument();
    const samples = strokeSamplesFromPoints([
      { x: 0.01, y: 0.02 },
      { x: 10.49, y: 3.3333 },
    ]);
    const id = page.addStroke({ ...penStroke(), samples });
    const stored = strokeOf(page, id).samples.positions;
    stored.forEach((value, index) => {
      expect(Number.isInteger(value * POSITION_QUANTUM)).toBe(true);
      expect(Math.abs(value - (samples.positions[index] ?? 0))).toBeLessThanOrEqual(
        0.5 / POSITION_QUANTUM + 1e-6,
      );
    });
  });

  it('stores an identity transform as no transform', () => {
    const page = createPageDocument();
    const id = page.addStroke({ ...penStroke(), transform: [1, 0, 0, 1, 0, 0] });
    expect(strokeOf(page, id).transform).toBeNull();
    expect(storedElements(page)[id]).not.toHaveProperty('transform');
  });

  it('adds several strokes in one step, in the order given', () => {
    const page = createPageDocument();
    const events = probe(page);
    const ids = page.addStrokes([penStroke({ y: 0 }), penStroke({ y: 10 }), penStroke({ y: 20 })]);
    expect(events.changes).toHaveLength(1);
    expect(events.changes[0]?.added).toEqual(ids);
    expect(events.updates).toHaveLength(1);
    expect(idsOf(page.listElements())).toEqual(ids);
    expect(page.addStrokes([])).toEqual([]);
    expect(events.updates).toHaveLength(1);
  });

  it('adds a text block with its Markdown', () => {
    const page = createPageDocument();
    const id = page.addTextBlock(textBlock('# Title', { x: 10, y: 20, width: 300 }));
    expect(textBlockOf(page, id)).toEqual({
      id,
      kind: 'text',
      order: textBlockOf(page, id).order,
      x: 10,
      y: 20,
      width: 300,
      mathSyntax: 'latex',
    });
    expect(page.getTextBlockMarkdown(id)).toBe('# Title');
    const empty = page.addTextBlock({ x: 0, y: 0, width: 100, mathSyntax: 'typst' });
    expect(page.getTextBlockMarkdown(empty)).toBe('');
    expect(textBlockOf(page, empty).mathSyntax).toBe('typst');
  });

  it('adds an image, unlocked unless asked', () => {
    const page = createPageDocument();
    const id = page.addImage(image({ x: 5, y: 6 }));
    expect(imageOf(page, id)).toMatchObject({
      x: 5,
      y: 6,
      width: 200,
      height: 100,
      assetHash: ASSET_HASH,
      mime: 'image/png',
      isLocked: false,
    });
    expect(storedElements(page)[id]).not.toHaveProperty('locked');
    const locked = page.addImage(image({ isLocked: true }));
    expect(imageOf(page, locked).isLocked).toBe(true);
  });

  it('answers undefined for the Markdown of anything that is not a text block', () => {
    const page = createPageDocument();
    const strokeId = page.addStroke(penStroke());
    expect(page.getTextBlockMarkdown(strokeId)).toBeUndefined();
    expect(page.getTextBlockMarkdown(UNKNOWN_ID)).toBeUndefined();
    expect(page.getElement(UNKNOWN_ID)).toBeUndefined();
  });

  it('writes the element keys of format §4.1', () => {
    const page = createPageDocument();
    const strokeId = page.addStroke(penStroke());
    const textId = page.addTextBlock(textBlock('hi'));
    const imageId = page.addImage(image({ isLocked: true }));
    const stored = storedElements(page);
    expect(Object.keys(stored[strokeId] ?? {}).sort()).toEqual([
      'brush',
      'color',
      'cuts',
      'input',
      'kind',
      'layer',
      'order',
      'samples',
      'startedAt',
      'width',
    ]);
    expect(stored[strokeId]).toMatchObject({
      kind: 'stroke',
      layer: 'over-text',
      brush: 'pen/1',
      color: '#1a1a1aff',
      width: 2,
      input: 'pen',
      startedAt: 1_000,
      cuts: {},
    });
    expect(stored[strokeId]?.['samples']).toEqual(encodeStrokeSamples(penStroke().samples));
    expect(stored[textId]).toMatchObject({
      kind: 'text',
      x: 40,
      y: 40,
      width: 400,
      mathSyntax: 'latex',
      body: 'hi',
    });
    expect(stored[imageId]).toMatchObject({
      kind: 'image',
      x: 0,
      y: 0,
      width: 200,
      height: 100,
      assetHash: ASSET_HASH,
      mime: 'image/png',
      locked: true,
    });
  });
});

describe('validation of writes', () => {
  it('rejects invalid arguments with RangeError and changes nothing', () => {
    const page = createPageDocument();
    const strokeId = page.addStroke(penStroke());
    const textId = page.addTextBlock(textBlock('text'));
    const imageId = page.addImage(image());
    const events = probe(page);
    const stroke = penStroke();

    const invalidCalls: (() => unknown)[] = [
      () => page.addStroke({ ...stroke, style: { ...PEN_STYLE, color: 'red' } }),
      () => page.addStroke({ ...stroke, style: { ...PEN_STYLE, color: '#fff' } }),
      () => page.addStroke({ ...stroke, style: { ...PEN_STYLE, width: 0 } }),
      () => page.addStroke({ ...stroke, style: { ...PEN_STYLE, width: Number.NaN } }),
      () => page.addStroke({ ...stroke, style: { ...PEN_STYLE, brush: 'pen' } }),
      () => page.addStroke({ ...stroke, style: { ...PEN_STYLE, layer: 'top' as 'over-text' } }),
      () => page.addStroke({ ...stroke, input: 'finger' as 'touch' }),
      () => page.addStroke({ ...stroke, startedAt: Number.POSITIVE_INFINITY }),
      () => page.addStroke({ ...stroke, transform: [1, 0, 0, 1, Number.NaN, 0] }),
      () => page.addStroke({ ...stroke, transform: [2, 0, 0, 1, 0, 0] }),
      () => page.addStroke({ ...stroke, transform: [0, 0, 0, 0, 0, 0] }),
      () =>
        page.addStroke({
          ...stroke,
          samples: { ...stroke.samples, count: 0, positions: new Float32Array(0) },
        }),
      () => page.addStrokes([stroke, { ...stroke, style: { ...PEN_STYLE, width: -1 } }]),
      () => page.replaceStrokes([strokeId], [{ ...stroke, style: { ...PEN_STYLE, width: -1 } }]),
      () => page.addTextBlock(textBlock('', { width: 0 })),
      () => page.addTextBlock(textBlock('', { x: Number.NaN })),
      () => page.addTextBlock(textBlock('', { mathSyntax: 'asciimath' as 'latex' })),
      () => page.addImage(image({ height: -5 })),
      () => page.addImage(image({ assetHash: 'abc' as typeof ASSET_HASH })),
      () => page.addImage(image({ mime: '' })),
      () => page.transformElements([strokeId], [1, 0, 0, 2, 0, 0]),
      () => page.transformElements([strokeId], [1, 0, 0, 1, Number.POSITIVE_INFINITY, 0]),
      () => page.setStrokeStyle([strokeId], { color: '#12345' }),
      () => page.setStrokeStyle([strokeId], { width: 0 }),
      () => page.eraseStrokeIntervals(strokeId, [{ from: 0, to: Number.NaN }]),
      () => page.setTextBlockFrame(textId, { width: 0 }),
      () => page.setTextBlockFrame(textId, { x: Number.NaN }),
      () => page.setImageFrame(imageId, { height: 0 }),
      () => page.setPaper('lined' as 'ruled'),
    ];
    for (const call of invalidCalls) {
      expect(call).toThrow(RangeError);
    }
    expect(events.changes).toEqual([]);
    expect(events.updates).toEqual([]);
    expect(page.elementCount).toBe(3);
  });

  it('accepts a colour in upper case and stores it in lower case', () => {
    const page = createPageDocument();
    const id = page.addStroke({ ...penStroke(), style: { ...PEN_STYLE, color: '#AABBCCDD' } });
    expect(strokeOf(page, id).style.color).toBe('#aabbccdd');
    page.setStrokeStyle([id], { color: '#00FF00FF' });
    expect(strokeOf(page, id).style.color).toBe('#00ff00ff');
  });

  it('ignores ids that do not exist, without writing anything', () => {
    const page = createPageDocument();
    const textId = page.addTextBlock(textBlock('text'));
    const events = probe(page);

    page.removeElements([UNKNOWN_ID]);
    page.transformElements([UNKNOWN_ID], translationAffine(1, 1));
    page.setStrokeStyle([UNKNOWN_ID, textId], { width: 3 });
    page.eraseStrokeIntervals(UNKNOWN_ID, [{ from: 0, to: 1 }]);
    page.eraseStrokeIntervals(textId, [{ from: 0, to: 1 }]);
    page.setTextBlockFrame(UNKNOWN_ID, { x: 1 });
    page.setTextBlockMarkdown(UNKNOWN_ID, 'x');
    page.setImageFrame(textId, { x: 1 });
    page.setImageLocked(UNKNOWN_ID, true);
    page.bringToFront([UNKNOWN_ID]);
    page.sendToBack([UNKNOWN_ID]);
    expect(page.replaceStrokes([UNKNOWN_ID, textId], [])).toEqual([]);

    expect(events.changes).toEqual([]);
    expect(events.updates).toEqual([]);
    expect(page.canUndo).toBe(true);
    expect(page.undo()).toBe('applied');
    expect(page.canUndo).toBe(false);
  });
});

describe('snapshots', () => {
  it('returns the same snapshot and the same list until the page changes', () => {
    const page = createPageDocument();
    const first = page.addStroke(penStroke());
    const second = page.addStroke(penStroke({ y: 10 }));
    const list = page.listElements();
    const snapshot = page.getElement(first);
    expect(page.listElements()).toBe(list);
    expect(page.getElement(first)).toBe(snapshot);

    page.setStrokeStyle([second], { width: 5 });
    expect(page.getElement(first)).toBe(snapshot);
    expect(page.getElement(second)).not.toBe(list[1]);
    expect(page.listElements()).not.toBe(list);
    expect(page.listElements()[0]).toBe(snapshot);
    // The old list is a snapshot too: it still shows the page as it was.
    expect(list).toHaveLength(2);
    expect(strokeOf(page, second).style.width).toBe(5);
    expect(list[1]).toMatchObject({ style: { width: 2 } });
  });

  it('keeps the list and the snapshot when only text or paper changes', () => {
    const page = createPageDocument();
    const id = page.addTextBlock(textBlock('one'));
    const list = page.listElements();
    const snapshot = page.getElement(id);
    page.setTextBlockMarkdown(id, 'one two');
    page.setPaper('grid');
    expect(page.listElements()).toBe(list);
    expect(page.getElement(id)).toBe(snapshot);
  });

  it('decodes a stroke once, however often it is moved, restyled, erased or restored', () => {
    const page = createPageDocument();
    const ids = page.addStrokes(
      Array.from({ length: 500 }, (_, index) => penStroke({ y: index, sampleCount: 20 })),
    );
    const decoded = ids.map((id) => strokeOf(page, id).samples);

    page.transformElements(ids, translationAffine(30, 40));
    page.setStrokeStyle(ids, { color: '#ff0000ff' });
    page.bringToFront(ids.slice(0, 10));
    page.eraseStrokeIntervals(ids[0] as ElementId, [{ from: 2, to: 3 }]);
    page.removeElements(ids.slice(0, 5));
    page.undo();

    ids.forEach((id, index) => {
      expect(strokeOf(page, id).samples).toBe(decoded[index]);
    });
    expect(strokeOf(page, ids[0] as ElementId).cuts).toEqual([{ from: 2, to: 3 }]);
    expect(strokeOf(page, ids[7] as ElementId).transform).toEqual([1, 0, 0, 1, 30, 40]);
  });

  it('lists elements by (order, id) and puts each new element on top of its layer', () => {
    const page = createPageDocument();
    const pen = page.addStroke(penStroke());
    const highlight = page.addStroke(penStroke({ style: HIGHLIGHTER_STYLE }));
    const text = page.addTextBlock(textBlock('text'));
    const picture = page.addImage(image());
    const secondPen = page.addStroke(penStroke({ y: 5 }));
    const secondHighlight = page.addStroke(penStroke({ y: 5, style: HIGHLIGHTER_STYLE }));

    const orderOf = (id: ElementId): string => page.getElement(id)?.order ?? '';
    expect(orderOf(secondPen) > orderOf(pen)).toBe(true);
    expect(orderOf(secondHighlight) > orderOf(highlight)).toBe(true);

    const listed = page.listElements();
    expect(new Set(idsOf(listed))).toEqual(
      new Set([pen, highlight, text, picture, secondPen, secondHighlight]),
    );
    for (let index = 1; index < listed.length; index += 1) {
      const previous = listed[index - 1];
      const current = listed[index];
      if (previous !== undefined && current !== undefined) {
        const isAscending =
          previous.order < current.order ||
          (previous.order === current.order && previous.id < current.id);
        expect(isAscending).toBe(true);
      }
    }
  });
});

describe('removeElements', () => {
  it('removes elements of any kind in one step', () => {
    const page = createPageDocument();
    const strokeId = page.addStroke(penStroke());
    const textId = page.addTextBlock(textBlock('text'));
    const kept = page.addImage(image());
    const events = probe(page);

    page.removeElements([strokeId, textId, strokeId, UNKNOWN_ID]);

    expect(events.changes).toHaveLength(1);
    expect(events.changes[0]).toMatchObject({ origin: 'local', added: [], updated: [] });
    expect(new Set(events.changes[0]?.removed)).toEqual(new Set([strokeId, textId]));
    expect(idsOf(page.listElements())).toEqual([kept]);
    expect(page.getElement(strokeId)).toBeUndefined();
    expect(page.getTextBlockMarkdown(textId)).toBeUndefined();
  });
});

describe('transformElements', () => {
  it('composes the transform onto a stroke, never touching its samples', () => {
    const page = createPageDocument();
    const id = page.addStroke(penStroke());
    const events = probe(page);
    const before = storedElements(page)[id]?.['samples'];

    page.transformElements([id], translationAffine(10, 0));
    page.transformElements([id], scalingAffine(2, 2));

    // given ∘ existing: translate first, then scale about the origin.
    expect(strokeOf(page, id).transform).toEqual([2, 0, 0, 2, 20, 0]);
    expect(storedElements(page)[id]?.['samples']).toEqual(before);
    expect(events.changes.map((change) => change.updated)).toEqual([[id], [id]]);
  });

  it('moves and scales an image about its centre without rotating it', () => {
    const page = createPageDocument();
    const id = page.addImage(image({ x: 100, y: 100, width: 200, height: 100 }));

    page.transformElements([id], scalingAffine(2, 2, { x: 200, y: 150 }));
    expect(imageOf(page, id)).toMatchObject({ x: 0, y: 50, width: 400, height: 200 });

    // A quarter turn about the origin carries the centre (200, 150) to (-150, 200).
    page.transformElements([id], rotationAffine(Math.PI / 2));
    const rotated = imageOf(page, id);
    expect(rotated.width).toBeCloseTo(400);
    expect(rotated.height).toBeCloseTo(200);
    expect(rotated.x + rotated.width / 2).toBeCloseTo(-150);
    expect(rotated.y + rotated.height / 2).toBeCloseTo(200);
  });

  it('only moves a text block, by how its top-left corner is displaced', () => {
    const page = createPageDocument();
    const id = page.addTextBlock(textBlock('text', { x: 10, y: 20, width: 300 }));
    page.transformElements([id], scalingAffine(2, 2));
    expect(textBlockOf(page, id)).toMatchObject({ x: 20, y: 40, width: 300 });
    page.transformElements([id], translationAffine(-5, 5));
    expect(textBlockOf(page, id)).toMatchObject({ x: 15, y: 45, width: 300 });
  });

  it('transforms a mixed selection in one step and ignores the identity', () => {
    const page = createPageDocument();
    const strokeId = page.addStroke(penStroke());
    const textId = page.addTextBlock(textBlock('text'));
    const imageId = page.addImage(image());
    const events = probe(page);

    page.transformElements([strokeId, textId, imageId], [1, 0, 0, 1, 0, 0]);
    expect(events.updates).toHaveLength(0);

    page.transformElements([strokeId, textId, imageId, UNKNOWN_ID], translationAffine(0, 50));
    expect(events.changes).toHaveLength(1);
    expect(new Set(events.changes[0]?.updated)).toEqual(new Set([strokeId, textId, imageId]));
    expect(events.updates).toHaveLength(1);
    page.undo();
    expect(strokeOf(page, strokeId).transform).toBeNull();
    expect(textBlockOf(page, textId).y).toBe(40);
    expect(imageOf(page, imageId).y).toBe(0);
  });
});

describe('setStrokeStyle', () => {
  it('changes only the properties given, on strokes only', () => {
    const page = createPageDocument();
    const first = page.addStroke(penStroke());
    const second = page.addStroke(penStroke({ y: 10 }));
    const textId = page.addTextBlock(textBlock('text'));
    const events = probe(page);

    page.setStrokeStyle([first, second, textId], { color: '#ff0000ff', width: 4 });
    expect(strokeOf(page, first).style).toEqual({ ...PEN_STYLE, color: '#ff0000ff', width: 4 });
    expect(events.changes[0]?.updated).toEqual([first, second]);

    page.setStrokeStyle([first], { layer: 'under-text', brush: 'highlighter/1' });
    expect(strokeOf(page, first).style).toMatchObject({
      layer: 'under-text',
      brush: 'highlighter/1',
    });
    expect(strokeOf(page, second).style.layer).toBe('over-text');
  });

  it('writes nothing when the style is already as asked', () => {
    const page = createPageDocument();
    const id = page.addStroke(penStroke());
    const events = probe(page);
    page.setStrokeStyle([id], { color: PEN_STYLE.color, width: PEN_STYLE.width });
    page.setStrokeStyle([id], {});
    expect(events.updates).toEqual([]);
  });
});

describe('eraseStrokeIntervals', () => {
  it('adds cuts and reports them normalised', () => {
    const page = createPageDocument();
    const id = page.addStroke(penStroke({ sampleCount: 11 }));
    const events = probe(page);

    page.eraseStrokeIntervals(id, [
      { from: 6, to: 7.5 },
      { from: 1, to: 2 },
    ]);
    expect(strokeOf(page, id).cuts).toEqual([
      { from: 1, to: 2 },
      { from: 6, to: 7.5 },
    ]);
    page.eraseStrokeIntervals(id, [{ from: 1.5, to: 6.2 }]);
    expect(strokeOf(page, id).cuts).toEqual([{ from: 1, to: 7.5 }]);

    expect(events.changes.map((change) => change.updated)).toEqual([[id], [id]]);
    // The samples are never rewritten: each erase stored only its intervals.
    expect(Object.values(storedElements(page)[id]?.['cuts'] ?? {})).toHaveLength(3);
  });

  it('removes a stroke once nothing of it is left, in the same step', () => {
    const page = createPageDocument();
    const id = page.addStroke(penStroke({ sampleCount: 11 }));
    page.eraseStrokeIntervals(id, [{ from: 0, to: 4 }]);
    const events = probe(page);

    page.eraseStrokeIntervals(id, [{ from: 3.5, to: 10 }]);

    expect(events.changes).toHaveLength(1);
    expect(events.changes[0]).toMatchObject({ removed: [id], updated: [] });
    expect(page.getElement(id)).toBeUndefined();
    expect(storedElements(page)).not.toHaveProperty(id);

    // One undo brings back the stroke with the earlier erase still applied.
    expect(page.undo()).toBe('applied');
    expect(strokeOf(page, id).cuts).toEqual([{ from: 0, to: 4 }]);
  });

  it('erases a dot with the interval [0, 0]', () => {
    const page = createPageDocument();
    const id = page.addStroke(penStroke({ sampleCount: 1 }));
    page.eraseStrokeIntervals(id, [{ from: 0, to: 0 }]);
    expect(page.getElement(id)).toBeUndefined();
  });

  it('clamps intervals to the stroke and ignores ones that erase nothing', () => {
    const page = createPageDocument();
    const id = page.addStroke(penStroke({ sampleCount: 5 }));
    const events = probe(page);
    page.eraseStrokeIntervals(id, [{ from: 2, to: 2 }]);
    page.eraseStrokeIntervals(id, [{ from: 9, to: 12 }]);
    page.eraseStrokeIntervals(id, []);
    expect(events.updates).toEqual([]);

    page.eraseStrokeIntervals(id, [{ from: 3, to: 99 }]);
    expect(strokeOf(page, id).cuts).toEqual([{ from: 3, to: 4 }]);
  });
});

describe('replaceStrokes', () => {
  it('swaps strokes for others at the same place in the paint order, as one step', () => {
    const page = createPageDocument();
    const [below, replaced, above] = page.addStrokes([
      penStroke({ y: 0 }),
      penStroke({ y: 10 }),
      penStroke({ y: 20 }),
    ]) as [ElementId, ElementId, ElementId];
    const events = probe(page);

    const added = page.replaceStrokes([replaced], [penStroke({ y: 11 }), penStroke({ y: 12 })]);

    expect(added).toHaveLength(2);
    expect(idsOf(page.listElements())).toEqual([below, ...added, above]);
    expect(events.changes).toEqual([
      {
        origin: 'local',
        added,
        updated: [],
        removed: [replaced],
        textEdited: [],
        paperChanged: false,
      },
    ]);
    expect(events.updates).toHaveLength(1);

    expect(page.undo()).toBe('applied');
    expect(idsOf(page.listElements())).toEqual([below, replaced, above]);
  });

  it('puts the new strokes on top when nothing is removed from their layer', () => {
    const page = createPageDocument();
    const pen = page.addStroke(penStroke());
    const highlight = page.addStroke(penStroke({ style: HIGHLIGHTER_STYLE }));
    const [added] = page.replaceStrokes([highlight], [penStroke({ y: 30 })]);
    expect(page.getElement(highlight)).toBeUndefined();
    expect((page.getElement(added as ElementId)?.order ?? '') > strokeOf(page, pen).order).toBe(
      true,
    );
  });

  it('replaces the topmost stroke with something that is still topmost', () => {
    const page = createPageDocument();
    const [first, second] = page.addStrokes([penStroke(), penStroke({ y: 10 })]) as [
      ElementId,
      ElementId,
    ];
    const [replacement] = page.replaceStrokes([second], [penStroke({ y: 11 })]) as [ElementId];
    const later = page.addStroke(penStroke({ y: 20 }));
    expect(idsOf(page.listElements())).toEqual([first, replacement, later]);
  });
});

describe('frames, text and images', () => {
  it('sets the parts of a text block frame that are given', () => {
    const page = createPageDocument();
    const id = page.addTextBlock(textBlock('text', { x: 1, y: 2, width: 300 }));
    const events = probe(page);
    page.setTextBlockFrame(id, { y: 50 });
    expect(textBlockOf(page, id)).toMatchObject({ x: 1, y: 50, width: 300 });
    page.setTextBlockFrame(id, { x: 7, width: 320 });
    expect(textBlockOf(page, id)).toMatchObject({ x: 7, y: 50, width: 320 });
    page.setTextBlockFrame(id, { x: 7 });
    page.setTextBlockFrame(id, {});
    expect(events.updates).toHaveLength(2);
    expect(events.changes.map((change) => change.updated)).toEqual([[id], [id]]);
  });

  it('replaces a text body as a text edit, not an element update', () => {
    const page = createPageDocument();
    const id = page.addTextBlock(textBlock('hello world'));
    const events = probe(page);

    page.setTextBlockMarkdown(id, 'hello brave world');

    expect(page.getTextBlockMarkdown(id)).toBe('hello brave world');
    expect(events.changes).toEqual([
      {
        origin: 'local',
        added: [],
        updated: [],
        removed: [],
        textEdited: [id],
        paperChanged: false,
      },
    ]);
    page.setTextBlockMarkdown(id, 'hello brave world');
    expect(events.updates).toHaveLength(1);
    page.setTextBlockMarkdown(id, '');
    expect(page.getTextBlockMarkdown(id)).toBe('');
  });

  it('sets an image frame and its lock', () => {
    const page = createPageDocument();
    const id = page.addImage(image());
    const events = probe(page);
    page.setImageFrame(id, { x: 10, height: 50 });
    expect(imageOf(page, id)).toMatchObject({ x: 10, y: 0, width: 200, height: 50 });
    page.setImageLocked(id, false);
    expect(events.updates).toHaveLength(1);
    page.setImageLocked(id, true);
    expect(imageOf(page, id).isLocked).toBe(true);
    page.setImageLocked(id, false);
    expect(imageOf(page, id).isLocked).toBe(false);
    expect(events.updates).toHaveLength(3);
  });

  it('sets the paper', () => {
    const page = createPageDocument();
    const events = probe(page);
    page.setPaper('blank');
    expect(events.updates).toEqual([]);
    page.setPaper('dots');
    expect(page.getPaper()).toBe('dots');
    expect(events.changes).toEqual([
      {
        origin: 'local',
        added: [],
        updated: [],
        removed: [],
        textEdited: [],
        paperChanged: true,
      },
    ]);
    page.undo();
    expect(page.getPaper()).toBe('blank');
  });
});

describe('bringToFront and sendToBack', () => {
  it('moves elements within their own layer, keeping their relative order', () => {
    const page = createPageDocument();
    const pens = page.addStrokes([
      penStroke({ y: 0 }),
      penStroke({ y: 1 }),
      penStroke({ y: 2 }),
      penStroke({ y: 3 }),
    ]) as [ElementId, ElementId, ElementId, ElementId];
    const highlights = page.addStrokes([
      penStroke({ y: 0, style: HIGHLIGHTER_STYLE }),
      penStroke({ y: 1, style: HIGHLIGHTER_STYLE }),
    ]) as [ElementId, ElementId];
    const layerIds = (layer: string): ElementId[] =>
      idsOf(
        page
          .listElements()
          .filter((element) => element.kind === 'stroke' && element.style.layer === layer),
      );

    page.bringToFront([pens[1], pens[0], highlights[0]]);
    expect(layerIds('over-text')).toEqual([pens[2], pens[3], pens[0], pens[1]]);
    expect(layerIds('under-text')).toEqual([highlights[1], highlights[0]]);

    page.sendToBack([pens[3], pens[1]]);
    expect(layerIds('over-text')).toEqual([pens[3], pens[1], pens[2], pens[0]]);
    expect(layerIds('under-text')).toEqual([highlights[1], highlights[0]]);
  });

  it('writes nothing when the elements are already there', () => {
    const page = createPageDocument();
    const ids = page.addStrokes([penStroke({ y: 0 }), penStroke({ y: 1 }), penStroke({ y: 2 })]);
    const events = probe(page);
    page.bringToFront(ids.slice(1));
    page.sendToBack(ids.slice(0, 2));
    page.bringToFront(ids);
    page.sendToBack(ids);
    expect(events.updates).toEqual([]);
  });

  it('is one undo step', () => {
    const page = createPageDocument();
    const ids = page.addStrokes([penStroke({ y: 0 }), penStroke({ y: 1 }), penStroke({ y: 2 })]);
    page.sendToBack([ids[2] as ElementId, ids[1] as ElementId]);
    expect(idsOf(page.listElements())).toEqual([ids[1], ids[2], ids[0]]);
    page.undo();
    expect(idsOf(page.listElements())).toEqual(ids);
  });
});

describe('transact', () => {
  it('groups several mutations into one change, one update and one undo step', () => {
    const page = createPageDocument();
    const events = probe(page);
    let strokeId: ElementId | undefined;
    let textId: ElementId | undefined;

    page.transact(() => {
      strokeId = page.addStroke(penStroke());
      textId = page.addTextBlock(textBlock('text'));
      page.setStrokeStyle([strokeId], { width: 9 });
      page.setPaper('ruled');
    });

    expect(events.changes).toEqual([
      {
        origin: 'local',
        added: [strokeId, textId],
        updated: [],
        removed: [],
        textEdited: [],
        paperChanged: true,
      },
    ]);
    expect(events.updates).toHaveLength(1);
    expect(strokeOf(page, strokeId as ElementId).style.width).toBe(9);

    expect(page.undo()).toBe('applied');
    expect(page.elementCount).toBe(0);
    expect(page.getPaper()).toBe('blank');
    expect(page.canUndo).toBe(false);
  });

  it('reports an element added and removed in the same transaction in neither list', () => {
    const page = createPageDocument();
    const kept = page.addStroke(penStroke());
    const events = probe(page);
    page.transact(() => {
      const id = page.addStroke(penStroke({ y: 10 }));
      page.removeElements([id]);
      page.setStrokeStyle([kept], { width: 3 });
    });
    expect(events.changes).toEqual([
      {
        origin: 'local',
        added: [],
        updated: [kept],
        removed: [],
        textEdited: [],
        paperChanged: false,
      },
    ]);
  });

  it('gives elements added in one transaction ascending orders', () => {
    const page = createPageDocument();
    const ids: ElementId[] = [];
    page.transact(() => {
      ids.push(page.addStroke(penStroke({ y: 0 })));
      ids.push(page.addStroke(penStroke({ y: 1 })));
      ids.push(...page.addStrokes([penStroke({ y: 2 }), penStroke({ y: 3 })]));
    });
    expect(idsOf(page.listElements())).toEqual(ids);
  });

  it('reports a property change and a text edit of one block together', () => {
    const page = createPageDocument();
    const id = page.addTextBlock(textBlock('one'));
    const events = probe(page);
    page.transact(() => {
      page.setTextBlockFrame(id, { x: 99 });
      page.setTextBlockMarkdown(id, 'two');
    });
    expect(events.changes).toMatchObject([{ updated: [id], textEdited: [id], added: [] }]);
  });
});

describe('tolerant reading', () => {
  const validSamples = encodeStrokeSamples(penStroke().samples);

  function strokeEntries(overrides: Record<string, unknown> = {}): Y.Map<unknown> {
    const entries: Record<string, unknown> = {
      kind: 'stroke',
      order: 'a5',
      layer: 'over-text',
      brush: 'pen/1',
      color: '#000000ff',
      width: 2,
      samples: validSamples,
      input: 'pen',
      startedAt: 5,
      ...overrides,
    };
    return new Y.Map(Object.entries(entries).filter(([, value]) => value !== undefined));
  }

  it('skips malformed elements, leaves them in the document, and reads the rest', () => {
    const page = createPageDocument();
    const events = probe(page);
    const goodId = createElementId();
    const malformed: Record<string, () => unknown> = {
      'not a map': () => 'just a string',
      'an array': () => new Y.Array(),
      'unknown kind': () => strokeEntries({ kind: 'pdf-page' }),
      'missing kind': () => strokeEntries({ kind: undefined }),
      'missing order': () => strokeEntries({ order: undefined }),
      'numeric order': () => strokeEntries({ order: 5 }),
      'unknown layer': () => strokeEntries({ layer: 'top' }),
      'numeric brush': () => strokeEntries({ brush: 1 }),
      'bad colour': () => strokeEntries({ color: 'red' }),
      'zero width': () => strokeEntries({ width: 0 }),
      'string width': () => strokeEntries({ width: '2' }),
      'missing samples': () => strokeEntries({ samples: undefined }),
      'samples not bytes': () => strokeEntries({ samples: [1, 2, 3] }),
      'undecodable samples': () => strokeEntries({ samples: new Uint8Array([9, 9, 9]) }),
      'unknown input': () => strokeEntries({ input: 'laser' }),
      'missing startedAt': () => strokeEntries({ startedAt: undefined }),
      'short transform': () => strokeEntries({ transform: [1, 0, 0, 1] }),
      'non-numeric transform': () => strokeEntries({ transform: [1, 0, 0, 1, 'x', 0] }),
      'singular transform': () => strokeEntries({ transform: [0, 0, 0, 0, 5, 5] }),
      'cuts not a map': () => strokeEntries({ cuts: [[0, 1]] }),
      'text without body': () =>
        new Y.Map(
          Object.entries({ kind: 'text', order: 'a1', x: 0, y: 0, width: 10, mathSyntax: 'latex' }),
        ),
      'text with string body': () =>
        new Y.Map(
          Object.entries({
            kind: 'text',
            order: 'a1',
            x: 0,
            y: 0,
            width: 10,
            mathSyntax: 'latex',
            body: 'hi',
          }),
        ),
      'text with unknown math syntax': () =>
        new Y.Map<unknown>([
          ...Object.entries({
            kind: 'text',
            order: 'a1',
            x: 0,
            y: 0,
            width: 10,
            mathSyntax: 'mathml',
          }),
          ['body', new Y.Text('hi')],
        ]),
      'image with bad hash': () =>
        new Y.Map(
          Object.entries({
            kind: 'image',
            order: 'a1',
            x: 0,
            y: 0,
            width: 1,
            height: 1,
            assetHash: 'xyz',
            mime: 'image/png',
          }),
        ),
      'image with negative height': () =>
        new Y.Map(
          Object.entries({
            kind: 'image',
            order: 'a1',
            x: 0,
            y: 0,
            width: 1,
            height: -1,
            assetHash: ASSET_HASH,
            mime: 'image/png',
          }),
        ),
      'image with non-boolean lock': () =>
        new Y.Map(
          Object.entries({
            kind: 'image',
            order: 'a1',
            x: 0,
            y: 0,
            width: 1,
            height: 1,
            assetHash: ASSET_HASH,
            mime: 'image/png',
            locked: 'yes',
          }),
        ),
    };
    const malformedIds = new Map<string, string>();

    page.applyUpdateBatches([
      [
        foreignUpdate(page, (elements) => {
          for (const [name, build] of Object.entries(malformed)) {
            const id = createElementId();
            malformedIds.set(name, id);
            elements.set(id, build());
          }
          elements.set('not an element id', strokeEntries());
          elements.set(goodId, strokeEntries());
        }),
      ],
    ]);

    expect(idsOf(page.listElements())).toEqual([goodId]);
    expect(page.elementCount).toBe(1);
    expect(events.changes).toEqual([
      {
        origin: 'remote',
        added: [goodId],
        updated: [],
        removed: [],
        textEdited: [],
        paperChanged: false,
      },
    ]);
    for (const [name, id] of malformedIds) {
      expect(page.getElement(id as ElementId), name).toBeUndefined();
      expect(page.getTextBlockMarkdown(id as ElementId), name).toBeUndefined();
    }

    // Editing around them never touches them: they are all still stored.
    page.transformElements([...malformedIds.values()] as ElementId[], translationAffine(1, 1));
    page.addStroke(penStroke());
    const stored = storedElements(page);
    for (const [name, id] of malformedIds) {
      expect(stored, name).toHaveProperty(id);
    }
    expect(stored).toHaveProperty('not an element id');
    expect(stored[malformedIds.get('unknown kind') ?? '']).toMatchObject({ kind: 'pdf-page' });
  });

  it('ignores keys it does not know and tolerates loose but readable values', () => {
    const page = createPageDocument();
    const id = createElementId();
    page.applyUpdateBatches([
      [
        foreignUpdate(page, (elements) => {
          const cuts = new Y.Map<unknown>([
            ['good', [1, 2]],
            ['inverted', [3.5, 3]],
            ['garbage', 'not an interval'],
            ['short', [1]],
            ['non-numeric', ['a', 'b']],
          ]);
          elements.set(
            id,
            strokeEntries({
              brush: 'crayon/7',
              color: '#ABCDEF12',
              anchor: 'someelementidhere',
              futureKey: { nested: true },
              transform: [1, 0, 0, 1, 0, 0],
              cuts,
            }),
          );
        }),
      ],
    ]);
    const stroke = strokeOf(page, id);
    expect(stroke.style.brush).toBe('crayon/7');
    expect(stroke.style.color).toBe('#abcdef12');
    expect(stroke.transform).toBeNull();
    expect(stroke.cuts).toEqual([
      { from: 1, to: 2 },
      { from: 3, to: 3.5 },
    ]);
  });

  it('reads a stroke that has no cuts map, and can still erase part of it', () => {
    const page = createPageDocument();
    const id = createElementId();
    page.applyUpdateBatches([
      [foreignUpdate(page, (elements) => elements.set(id, strokeEntries()))],
    ]);
    expect(strokeOf(page, id).cuts).toEqual([]);
    page.eraseStrokeIntervals(id, [{ from: 1, to: 2 }]);
    expect(strokeOf(page, id).cuts).toEqual([{ from: 1, to: 2 }]);
  });

  it('reports an element as added once it becomes readable, and removed once it stops', () => {
    const page = createPageDocument();
    const id = createElementId();
    page.applyUpdateBatches([
      [foreignUpdate(page, (elements) => elements.set(id, strokeEntries({ width: undefined })))],
    ]);
    const events = probe(page);
    expect(page.getElement(id)).toBeUndefined();

    const setKey = (key: string, value: unknown): Uint8Array =>
      foreignUpdate(page, (elements) => (elements.get(id) as Y.Map<unknown>).set(key, value));
    page.applyUpdateBatches([[setKey('width', 3)]]);
    expect(strokeOf(page, id).style.width).toBe(3);
    page.applyUpdateBatches([[setKey('width', 4)]]);
    page.applyUpdateBatches([[setKey('color', 'nonsense')]]);
    expect(page.getElement(id)).toBeUndefined();
    page.applyUpdateBatches([[setKey('layer', 'under-text')]]);

    expect(events.changes.map((change) => [change.added, change.updated, change.removed])).toEqual([
      [[id], [], []],
      [[], [id], []],
      [[], [], [id]],
    ]);
    expect(page.elementCount).toBe(0);
  });

  it('orders elements with equal order keys by id, and still appends above them', () => {
    const page = createPageDocument();
    const lower = '0000000000000001' as ElementId;
    const higher = 'zzzzzzzzzzzzzzzy' as ElementId;
    page.applyUpdateBatches([
      [
        foreignUpdate(page, (elements) => {
          elements.set(higher, strokeEntries({ order: 'a5' }));
          elements.set(lower, strokeEntries({ order: 'a5' }));
        }),
      ],
    ]);
    expect(idsOf(page.listElements())).toEqual([lower, higher]);
    const replacement = page.replaceStrokes([lower], [penStroke()])[0] as ElementId;
    const top = page.addStroke(penStroke());
    expect(idsOf(page.listElements())).toEqual([higher, replacement, top]);
  });

  it('copes with order keys that are not fractional indexes', () => {
    const page = createPageDocument();
    const odd = createElementId();
    page.applyUpdateBatches([
      [
        foreignUpdate(page, (elements) =>
          elements.set(odd, strokeEntries({ order: '~~not a key' })),
        ),
      ],
    ]);
    const above = page.addStroke(penStroke());
    const below = page.addStroke(penStroke({ y: 5 }));
    page.sendToBack([below]);
    expect(idsOf(page.listElements())).toEqual([below, odd, above]);
  });

  it('treats a replaced element as added, so views bound to the old one let go', () => {
    const page = createPageDocument();
    const id = page.addTextBlock(textBlock('old'));
    const events = probe(page);
    page.applyUpdateBatches([
      [
        foreignUpdate(page, (elements) => {
          elements.set(
            id,
            new Y.Map<unknown>([
              ...Object.entries({
                kind: 'text',
                order: 'a0',
                x: 1,
                y: 2,
                width: 30,
                mathSyntax: 'typst',
              }),
              ['body', new Y.Text('new')],
            ]),
          );
        }),
      ],
    ]);
    expect(events.changes).toMatchObject([
      { origin: 'remote', added: [id], updated: [], removed: [] },
    ]);
    expect(page.getTextBlockMarkdown(id)).toBe('new');
  });

  it('falls back to the default paper for a value it does not know', () => {
    const page = createPageDocument();
    page.setPaper('grid');
    const events = probe(page);
    page.applyUpdateBatches([
      [foreignUpdate(page, (_elements, document) => document.getMap('meta').set('paper', 'hex'))],
    ]);
    expect(page.getPaper()).toBe('blank');
    expect(events.changes).toMatchObject([{ origin: 'remote', paperChanged: true }]);
  });
});

describe('destroy', () => {
  it('releases listeners and refuses further edits', () => {
    const page = createPageDocument();
    const id = page.addStroke(penStroke());
    const events = probe(page);
    page.destroy();
    page.destroy();
    expect(() => page.addStroke(penStroke())).toThrow(TypeError);
    expect(() => page.removeElements([id])).toThrow(TypeError);
    expect(() => page.undo()).toThrow(TypeError);
    expect(events.changes).toEqual([]);
    expect(events.updates).toEqual([]);
  });

  it('stops notifying a listener that unsubscribed', () => {
    const page = createPageDocument();
    let changeCount = 0;
    let historyCount = 0;
    const offChange = page.onChange(() => (changeCount += 1));
    const offHistory = page.onHistoryChange(() => (historyCount += 1));
    page.addStroke(penStroke());
    offChange();
    offHistory();
    page.addStroke(penStroke());
    page.undo();
    expect(changeCount).toBe(1);
    expect(historyCount).toBe(1);
  });
});
