import type { ElementId, PageDocument, Rect } from '@inkleaf/core';
import {
  composeAffine,
  createPageDocument,
  rectContainsRect,
  rectsIntersect,
  rotationAffine,
  scalingAffine,
  translationAffine,
} from '@inkleaf/core';
import { afterEach, describe, expect, it } from 'vitest';
import { strokeBounds } from '../geometry/stroke-bounds';
import {
  HIGHLIGHTER_STYLE,
  lineStroke,
  randomSimilarity,
  randomStroke,
} from '../testing/ink-fixtures';
import { createSeededRandom } from '../testing/seeded-random';
import type { SceneChange, SceneStroke } from './ink-scene';
import { InkScene } from './ink-scene';

const pages: PageDocument[] = [];
const scenes: InkScene[] = [];

function openScene(): { page: PageDocument; scene: InkScene; changes: SceneChange[] } {
  const page = createPageDocument();
  const scene = new InkScene(page);
  const changes: SceneChange[] = [];
  scene.onChange((change) => changes.push(change));
  pages.push(page);
  scenes.push(scene);
  return { page, scene, changes };
}

function sceneStrokeOf(scene: InkScene, id: ElementId): SceneStroke {
  const sceneStroke = scene.getStroke(id);
  if (sceneStroke === undefined) {
    throw new Error(`The scene has no stroke ${id}`);
  }
  return sceneStroke;
}

function boundsOf(scene: InkScene, id: ElementId): Rect {
  const bounds = sceneStrokeOf(scene, id).bounds;
  if (bounds === null) {
    throw new Error(`Stroke ${id} paints nothing`);
  }
  return bounds;
}

function idsOf(sceneStrokes: readonly SceneStroke[]): ElementId[] {
  return sceneStrokes.map((sceneStroke) => sceneStroke.id);
}

const EVERYWHERE: Rect = { x: -1e6, y: -1e6, width: 2e6, height: 2e6 };

afterEach(() => {
  scenes.splice(0).forEach((scene) => scene.destroy());
  pages.splice(0).forEach((page) => page.destroy());
});

describe('InkScene mirroring the page', () => {
  it('loads the strokes already on the page, and only the strokes', () => {
    const page = createPageDocument();
    pages.push(page);
    const strokeId = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 100, y: 0 }));
    page.addTextBlock({ x: 0, y: 0, width: 200, mathSyntax: 'latex', markdown: 'text' });
    const scene = new InkScene(page);
    scenes.push(scene);

    expect(scene.strokeCount).toBe(1);
    expect(idsOf([...scene.strokes()])).toEqual([strokeId]);
    const sceneStroke = sceneStrokeOf(scene, strokeId);
    expect(sceneStroke.stroke).toBe(page.getElement(strokeId));
    expect(sceneStroke.committed).toBe(sceneStroke.stroke);
    expect(sceneStroke.layer).toBe('over-text');
    expect(sceneStroke.bounds).toEqual(strokeBounds(sceneStroke.stroke));
    expect(sceneStroke.halfWidths).toHaveLength(11);
    expect(sceneStroke.maxHalfWidth).toBeCloseTo(Math.max(...sceneStroke.halfWidths), 6);
  });

  it('adds a stroke drawn later and reports its bounds as damage on its layer', () => {
    const { page, scene, changes } = openScene();
    const id = page.addStroke(lineStroke({ x: 10, y: 10 }, { x: 60, y: 10 }));
    const highlightId = page.addStroke(
      lineStroke({ x: 0, y: 50 }, { x: 80, y: 50 }, 5, { style: HIGHLIGHTER_STYLE }),
    );

    expect(changes).toEqual([
      {
        damage: [{ layer: 'over-text', rect: boundsOf(scene, id) }],
        changed: [id],
        removed: [],
        isProvisional: false,
      },
      {
        damage: [{ layer: 'under-text', rect: boundsOf(scene, highlightId) }],
        changed: [highlightId],
        removed: [],
        isProvisional: false,
      },
    ]);
  });

  it('removes a stroke and damages where it was', () => {
    const { page, scene, changes } = openScene();
    const id = page.addStroke(lineStroke({ x: 10, y: 10 }, { x: 60, y: 10 }));
    const bounds = boundsOf(scene, id);
    changes.length = 0;

    page.removeElements([id]);

    expect(scene.getStroke(id)).toBeUndefined();
    expect(scene.strokesInRect(EVERYWHERE)).toEqual([]);
    expect(changes).toEqual([
      {
        damage: [{ layer: 'over-text', rect: bounds }],
        changed: [],
        removed: [id],
        isProvisional: false,
      },
    ]);
  });

  it('follows undo and redo', () => {
    const { page, scene } = openScene();
    const id = page.addStroke(lineStroke({ x: 10, y: 10 }, { x: 60, y: 10 }));
    page.undo();
    expect(scene.strokeCount).toBe(0);
    page.redo();
    expect(scene.getStroke(id)?.bounds).not.toBeNull();
  });

  it('ignores changes to text blocks and images', () => {
    const { page, scene, changes } = openScene();
    const textId = page.addTextBlock({ x: 0, y: 0, width: 200, mathSyntax: 'latex' });
    page.setTextBlockFrame(textId, { x: 40 });
    page.removeElements([textId]);
    expect(changes).toEqual([]);
    expect(scene.strokeCount).toBe(0);
  });

  it('mirrors strokes that arrive from another replica', () => {
    const { page, scene, changes } = openScene();
    const other = createPageDocument(page.pageId);
    pages.push(other);
    const updates: Uint8Array[] = [];
    other.onLocalUpdate((update) => updates.push(update));
    const id = other.addStroke(lineStroke({ x: 0, y: 0 }, { x: 40, y: 40 }));
    other.transformElements([id], translationAffine(100, 0));

    page.applyUpdateBatches([updates]);

    expect(boundsOf(scene, id).x).toBeGreaterThan(90);
    expect(changes).toHaveLength(1);
    expect(changes[0]?.changed).toEqual([id]);
  });

  it('keeps half-widths, bounds and shape through a recolour and a reorder', () => {
    const { page, scene } = openScene();
    const id = page.addStroke(lineStroke({ x: 10, y: 10 }, { x: 60, y: 10 }));
    page.addStroke(lineStroke({ x: 10, y: 20 }, { x: 60, y: 20 }));
    const before = sceneStrokeOf(scene, id);

    page.setStrokeStyle([id], { color: '#ff0000ff' });
    page.bringToFront([id]);

    const after = sceneStrokeOf(scene, id);
    expect(after).not.toBe(before);
    expect(after.stroke.style.color).toBe('#ff0000ff');
    expect(after.halfWidths).toBe(before.halfWidths);
    expect(after.bounds).toBe(before.bounds);
    expect(after.shapeRevision).toBe(before.shapeRevision);
  });

  it('keeps half-widths and shape through a transform, and moves the bounds', () => {
    const { page, scene, changes } = openScene();
    const id = page.addStroke(lineStroke({ x: 10, y: 10 }, { x: 60, y: 10 }));
    const before = sceneStrokeOf(scene, id);
    changes.length = 0;

    page.transformElements([id], translationAffine(1_000, 500));

    const after = sceneStrokeOf(scene, id);
    expect(after.halfWidths).toBe(before.halfWidths);
    expect(after.shapeRevision).toBe(before.shapeRevision);
    expect(after.bounds).toEqual(strokeBounds(after.stroke));
    expect(changes[0]?.damage).toEqual([
      { layer: 'over-text', rect: before.bounds },
      { layer: 'over-text', rect: after.bounds },
    ]);
    expect(idsOf(scene.strokesInRect({ x: 0, y: 0, width: 100, height: 100 }))).toEqual([]);
    expect(idsOf(scene.strokesInRect({ x: 1_000, y: 500, width: 100, height: 100 }))).toEqual([id]);
  });

  it('scales the largest half-width with the transform', () => {
    const { page, scene } = openScene();
    const id = page.addStroke(lineStroke({ x: 10, y: 10 }, { x: 60, y: 10 }));
    const before = sceneStrokeOf(scene, id).maxHalfWidth;
    page.transformElements([id], scalingAffine(3, 3));
    expect(sceneStrokeOf(scene, id).maxHalfWidth).toBeCloseTo(before * 3, 5);
  });

  it('re-derives half-widths when the width changes and only then', () => {
    const { page, scene } = openScene();
    const id = page.addStroke(lineStroke({ x: 10, y: 10 }, { x: 60, y: 10 }));
    const before = sceneStrokeOf(scene, id);

    page.setStrokeStyle([id], { width: 12 });

    const after = sceneStrokeOf(scene, id);
    expect(after.halfWidths).not.toBe(before.halfWidths);
    expect(after.halfWidths[0]).toBeCloseTo((before.halfWidths[0] ?? 0) * 3, 5);
    expect(after.shapeRevision).not.toBe(before.shapeRevision);
    expect(after.bounds).toEqual(strokeBounds(after.stroke));
  });

  it('gives a cut stroke a new shape and smaller bounds, keeping its half-widths', () => {
    const { page, scene } = openScene();
    const id = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 100, y: 0 }));
    const before = sceneStrokeOf(scene, id);

    page.eraseStrokeIntervals(id, [{ from: 5, to: 10 }]);

    const after = sceneStrokeOf(scene, id);
    expect(after.halfWidths).toBe(before.halfWidths);
    expect(after.shapeRevision).not.toBe(before.shapeRevision);
    expect(boundsOf(scene, id).width).toBeLessThan((before.bounds?.width ?? 0) * 0.6);
  });

  it('moves a stroke between layers, damaging both', () => {
    const { page, scene, changes } = openScene();
    const id = page.addStroke(lineStroke({ x: 10, y: 10 }, { x: 60, y: 10 }));
    changes.length = 0;

    page.setStrokeStyle([id], { layer: 'under-text' });

    expect(sceneStrokeOf(scene, id).layer).toBe('under-text');
    expect(changes[0]?.damage.map((damage) => damage.layer)).toEqual(['over-text', 'under-text']);
    expect(scene.strokesInRect(EVERYWHERE, 'over-text')).toEqual([]);
    expect(idsOf(scene.strokesInRect(EVERYWHERE, 'under-text'))).toEqual([id]);
  });

  it('lists strokes in paint order: under-text first, then by order key', () => {
    const { page, scene } = openScene();
    const first = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 50, y: 0 }));
    const second = page.addStroke(lineStroke({ x: 0, y: 5 }, { x: 50, y: 5 }));
    const highlight = page.addStroke(
      lineStroke({ x: 0, y: 2 }, { x: 50, y: 2 }, 5, { style: HIGHLIGHTER_STYLE }),
    );
    const third = page.addStroke(lineStroke({ x: 0, y: 8 }, { x: 50, y: 8 }));
    expect(idsOf(scene.strokesInRect(EVERYWHERE))).toEqual([highlight, first, second, third]);

    page.bringToFront([first]);
    expect(idsOf(scene.strokesInRect(EVERYWHERE))).toEqual([highlight, second, third, first]);
    page.sendToBack([third]);
    expect(idsOf(scene.strokesInRect(EVERYWHERE, 'over-text'))).toEqual([third, second, first]);
  });

  it('reports the bounds of all visible ink', () => {
    const { page, scene } = openScene();
    expect(scene.inkBounds()).toBeNull();
    const pen = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 50, y: 0 }));
    const highlight = page.addStroke(
      lineStroke({ x: 500, y: 500 }, { x: 600, y: 500 }, 5, { style: HIGHLIGHTER_STYLE }),
    );
    expect(scene.inkBounds('over-text')).toEqual(boundsOf(scene, pen));
    const all = scene.inkBounds();
    expect(all !== null && rectContainsRect(all, boundsOf(scene, pen))).toBe(true);
    expect(all !== null && rectContainsRect(all, boundsOf(scene, highlight))).toBe(true);
  });

  it('stops following the page once destroyed', () => {
    const { page, scene, changes } = openScene();
    scene.destroy();
    page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 50, y: 0 }));
    expect(changes).toEqual([]);
    expect(scene.strokeCount).toBe(0);
    scene.destroy();
  });

  it('stops notifying a listener that unsubscribed', () => {
    const page = createPageDocument();
    const scene = new InkScene(page);
    pages.push(page);
    scenes.push(scene);
    let calls = 0;
    const unsubscribe = scene.onChange(() => {
      calls += 1;
    });
    page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 50, y: 0 }));
    unsubscribe();
    page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 50, y: 0 }));
    expect(calls).toBe(1);
  });
});

describe('InkScene provisional changes', () => {
  it('hides strokes without touching the page', () => {
    const { page, scene, changes } = openScene();
    const id = page.addStroke(lineStroke({ x: 10, y: 10 }, { x: 60, y: 10 }));
    const bounds = boundsOf(scene, id);
    changes.length = 0;

    scene.hideProvisionally([id]);

    const hidden = sceneStrokeOf(scene, id);
    expect(hidden.isHidden).toBe(true);
    expect(hidden.bounds).toBeNull();
    expect(scene.strokesInRect(EVERYWHERE)).toEqual([]);
    expect(scene.hasProvisionalChanges).toBe(true);
    expect(scene.provisionalIds()).toEqual([id]);
    expect(page.getElement(id)).toBe(hidden.committed);
    expect(changes).toEqual([
      {
        damage: [{ layer: 'over-text', rect: bounds }],
        changed: [id],
        removed: [],
        isProvisional: true,
      },
    ]);

    scene.hideProvisionally([id]);
    expect(changes).toHaveLength(1);

    scene.clearProvisional();
    expect(sceneStrokeOf(scene, id).bounds).toEqual(bounds);
    expect(scene.hasProvisionalChanges).toBe(false);
    expect(changes).toHaveLength(2);
  });

  it('previews cuts on top of the committed ones and accumulates them', () => {
    const { page, scene } = openScene();
    const id = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 100, y: 0 }));
    page.eraseStrokeIntervals(id, [{ from: 0, to: 2 }]);
    const before = sceneStrokeOf(scene, id);

    scene.addProvisionalCuts(id, [{ from: 8, to: 10 }]);
    scene.addProvisionalCuts(id, [{ from: 6, to: 8.5 }]);

    const preview = sceneStrokeOf(scene, id);
    expect(preview.stroke.cuts).toEqual([
      { from: 0, to: 2 },
      { from: 6, to: 10 },
    ]);
    expect(preview.committed.cuts).toEqual([{ from: 0, to: 2 }]);
    expect(preview.halfWidths).toBe(before.halfWidths);
    expect(preview.shapeRevision).not.toBe(before.shapeRevision);
    expect(preview.bounds).toEqual(strokeBounds(preview.stroke));
    expect(scene.provisionalChangeOf(id)?.cuts).toEqual([
      { from: 8, to: 10 },
      { from: 6, to: 8.5 },
    ]);
  });

  it('treats a stroke cut away entirely as painting nothing', () => {
    const { page, scene } = openScene();
    const id = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 100, y: 0 }));
    scene.addProvisionalCuts(id, [{ from: 0, to: 10 }]);
    expect(sceneStrokeOf(scene, id).bounds).toBeNull();
    expect(sceneStrokeOf(scene, id).isHidden).toBe(false);
    expect(scene.strokesInRect(EVERYWHERE)).toEqual([]);
  });

  it('previews a transform on top of the stroke own, keeping its shape', () => {
    const { page, scene, changes } = openScene();
    const id = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 100, y: 0 }));
    page.transformElements([id], translationAffine(0, 50));
    const before = sceneStrokeOf(scene, id);
    changes.length = 0;

    scene.setProvisionalTransform([id], translationAffine(200, 0));

    const preview = sceneStrokeOf(scene, id);
    expect(preview.stroke.transform).toEqual([1, 0, 0, 1, 200, 50]);
    expect(preview.committed.transform).toEqual([1, 0, 0, 1, 0, 50]);
    expect(preview.shapeRevision).toBe(before.shapeRevision);
    expect(preview.halfWidths).toBe(before.halfWidths);
    expect(preview.bounds).toEqual(strokeBounds(preview.stroke));
    expect(changes[0]?.damage).toEqual([
      { layer: 'over-text', rect: before.bounds },
      { layer: 'over-text', rect: preview.bounds },
    ]);

    scene.setProvisionalTransform([id], translationAffine(200, 0));
    expect(changes).toHaveLength(1);

    scene.setProvisionalTransform([id], rotationAffine(Math.PI / 2));
    expect(sceneStrokeOf(scene, id).shapeRevision).toBe(before.shapeRevision);
    expect(boundsOf(scene, id).height).toBeGreaterThan(90);

    scene.setProvisionalTransform([id], null);
    expect(sceneStrokeOf(scene, id).stroke).toBe(before.stroke);
    expect(scene.hasProvisionalChanges).toBe(false);
  });

  it('applies the preview after the stroke own transform, in page space', () => {
    const { page, scene } = openScene();
    const id = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 100, y: 0 }));
    page.transformElements([id], translationAffine(0, 50));

    // A quarter turn about the page origin carries the line at y = 50 to the line at x = -50.
    scene.setProvisionalTransform([id], rotationAffine(Math.PI / 2));

    const preview = sceneStrokeOf(scene, id);
    expect(preview.stroke.transform).toEqual(
      composeAffine(rotationAffine(Math.PI / 2), translationAffine(0, 50)),
    );
    const bounds = boundsOf(scene, id);
    expect(bounds.x + bounds.width / 2).toBeCloseTo(-50, 6);
    expect(bounds.y + bounds.height / 2).toBeCloseTo(50, 6);
  });

  it('gives a stroke under a shearing preview a new shape each time', () => {
    const { page, scene } = openScene();
    const id = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 100, y: 0 }));
    const before = sceneStrokeOf(scene, id);
    scene.setProvisionalTransform([id], [2, 0, 0, 1, 0, 0]);
    const sheared = sceneStrokeOf(scene, id);
    expect(sheared.shapeRevision).not.toBe(before.shapeRevision);
    scene.setProvisionalTransform([id], [3, 0, 0, 1, 0, 0]);
    expect(sceneStrokeOf(scene, id).shapeRevision).not.toBe(sheared.shapeRevision);
  });

  it('previews a restyle, moving the stroke between layers when the layer changes', () => {
    const { page, scene } = openScene();
    const id = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 100, y: 0 }));
    const before = sceneStrokeOf(scene, id);

    scene.setProvisionalStyle([id], { color: '#00ff00ff' });
    expect(sceneStrokeOf(scene, id).stroke.style.color).toBe('#00ff00ff');
    expect(sceneStrokeOf(scene, id).halfWidths).toBe(before.halfWidths);

    scene.setProvisionalStyle([id], { layer: 'under-text', width: 8 });
    const preview = sceneStrokeOf(scene, id);
    expect(preview.stroke.style).toEqual({ ...before.stroke.style, layer: 'under-text', width: 8 });
    expect(preview.halfWidths).not.toBe(before.halfWidths);
    expect(idsOf(scene.strokesInRect(EVERYWHERE, 'under-text'))).toEqual([id]);
    expect(scene.strokesInRect(EVERYWHERE, 'over-text')).toEqual([]);

    scene.setProvisionalStyle([id], null);
    expect(sceneStrokeOf(scene, id).stroke).toBe(before.stroke);
  });

  it('combines several kinds of provisional change on one stroke', () => {
    const { page, scene } = openScene();
    const id = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 100, y: 0 }));
    scene.addProvisionalCuts(id, [{ from: 0, to: 5 }]);
    scene.setProvisionalTransform([id], translationAffine(0, 300));
    scene.setProvisionalStyle([id], { color: '#0000ffff' });

    const preview = sceneStrokeOf(scene, id);
    expect(preview.stroke.cuts).toEqual([{ from: 0, to: 5 }]);
    expect(preview.stroke.transform).toEqual([1, 0, 0, 1, 0, 300]);
    expect(preview.stroke.style.color).toBe('#0000ffff');
    expect(boundsOf(scene, id).y).toBeGreaterThan(290);
    expect(boundsOf(scene, id).x).toBeGreaterThan(40);
  });

  it('clears the changes of some strokes and keeps the rest', () => {
    const { page, scene } = openScene();
    const first = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 100, y: 0 }));
    const second = page.addStroke(lineStroke({ x: 0, y: 20 }, { x: 100, y: 20 }));
    scene.hideProvisionally([first, second]);
    scene.clearProvisional([first]);
    expect(sceneStrokeOf(scene, first).isHidden).toBe(false);
    expect(sceneStrokeOf(scene, second).isHidden).toBe(true);
  });

  it('keeps a preview in place while the page changes underneath it', () => {
    const { page, scene } = openScene();
    const id = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 100, y: 0 }));
    scene.setProvisionalTransform([id], translationAffine(0, 100));

    page.setStrokeStyle([id], { color: '#ff0000ff' });

    const preview = sceneStrokeOf(scene, id);
    expect(preview.stroke.style.color).toBe('#ff0000ff');
    expect(preview.stroke.transform).toEqual([1, 0, 0, 1, 0, 100]);
  });

  it('shows no intermediate state when a tool commits and then clears', () => {
    const { page, scene, changes } = openScene();
    const id = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 100, y: 0 }));
    scene.addProvisionalCuts(id, [{ from: 4, to: 6 }]);
    const preview = sceneStrokeOf(scene, id);
    changes.length = 0;

    page.eraseStrokeIntervals(id, scene.provisionalChangeOf(id)?.cuts ?? []);
    expect(sceneStrokeOf(scene, id).stroke.cuts).toEqual(preview.stroke.cuts);
    expect(sceneStrokeOf(scene, id).shapeRevision).toBe(preview.shapeRevision);
    scene.clearProvisional();

    const committed = sceneStrokeOf(scene, id);
    expect(committed.stroke).toBe(page.getElement(id));
    expect(committed.stroke.cuts).toEqual([{ from: 4, to: 6 }]);
    expect(committed.shapeRevision).toBe(preview.shapeRevision);
    expect(committed.bounds).toBe(preview.bounds);
  });

  it('ignores provisional changes for strokes that do not exist, and remembers them', () => {
    const { page, scene, changes } = openScene();
    const id = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 100, y: 0 }));
    page.undo();
    changes.length = 0;

    scene.hideProvisionally([id]);
    expect(changes).toEqual([]);

    page.redo();
    expect(sceneStrokeOf(scene, id).isHidden).toBe(true);
  });
});

describe('InkScene on a large page', () => {
  it('builds, queries and updates without looking at every stroke each time', () => {
    const random = createSeededRandom(0xb16);
    const page = createPageDocument();
    pages.push(page);
    page.addStrokes(Array.from({ length: 5_000 }, () => randomStroke(random, { extent: 3_000 })));

    const startedAt = performance.now();
    const scene = new InkScene(page);
    scenes.push(scene);
    const builtAt = performance.now();
    let foundCount = 0;
    for (let query = 0; query < 300; query += 1) {
      foundCount += scene.strokesInRect({
        x: random.between(-3_000, 3_000),
        y: random.between(-3_000, 3_000),
        width: 400,
        height: 300,
      }).length;
    }
    const queriedAt = performance.now();
    for (let edit = 0; edit < 300; edit += 1) {
      page.addStroke(randomStroke(random, { extent: 3_000 }));
    }
    const editedAt = performance.now();

    expect(scene.strokeCount).toBe(5_300);
    // A window of 400 × 300 on a 6 000 × 6 000 page holds a small share of the strokes.
    expect(foundCount / 300).toBeLessThan(200);
    // Loose bounds: they catch a scan of the whole page per query or per edit, not jitter.
    // Measured on the machine this was written on: about 80 ms, 15 ms and 130 ms.
    expect(builtAt - startedAt).toBeLessThan(2_000);
    expect(queriedAt - builtAt).toBeLessThan(1_000);
    expect(editedAt - queriedAt).toBeLessThan(3_000);
  });
});

describe('InkScene on random pages', () => {
  it('stays equal to a scene built from scratch through random edits and previews', () => {
    const random = createSeededRandom(0x1ce5ce);
    const { page, scene, changes } = openScene();
    const ids: ElementId[] = [];
    const pick = (): ElementId | undefined => ids[random.integer(ids.length)];

    for (let step = 0; step < 400; step += 1) {
      const id = pick();
      const action = random.integer(9);
      const before = id === undefined ? undefined : scene.getStroke(id);
      changes.length = 0;
      if (action <= 1 || id === undefined) {
        ids.push(page.addStroke(randomStroke(random, { extent: 600 })));
      } else if (action === 2) {
        page.transformElements([id], randomSimilarity(random, { x: 0, y: 0 }));
      } else if (action === 3) {
        const count = scene.getStroke(id)?.stroke.samples.count ?? 1;
        const from = random.between(0, count - 1);
        page.eraseStrokeIntervals(id, [{ from, to: from + random.between(0, 3) }]);
      } else if (action === 4) {
        page.setStrokeStyle([id], { width: random.between(1, 20), color: '#123456ff' });
      } else if (action === 5) {
        page.removeElements([id]);
      } else if (action === 6) {
        page.undo();
      } else if (action === 7) {
        scene.setProvisionalTransform([id], randomSimilarity(random, { x: 0, y: 0 }));
      } else {
        scene.clearProvisional();
      }

      // Whatever changed, the damage covers where the stroke was and where it is now.
      const after = id === undefined ? undefined : scene.getStroke(id);
      if (before !== after) {
        const damaged = changes.flatMap((change) => change.damage);
        for (const state of [before, after]) {
          const bounds = state?.bounds ?? null;
          if (state !== undefined && bounds !== null) {
            expect(
              damaged.some((damage) => damage.layer === state.layer && damage.rect === bounds),
            ).toBe(true);
          }
        }
      }
    }
    scene.clearProvisional();

    const fresh = new InkScene(page);
    scenes.push(fresh);
    expect(scene.strokeCount).toBe(fresh.strokeCount);
    for (const expected of fresh.strokes()) {
      const actual = sceneStrokeOf(scene, expected.id);
      expect(actual.stroke).toBe(expected.stroke);
      expect(actual.bounds).toEqual(expected.bounds);
      expect([...actual.halfWidths]).toEqual([...expected.halfWidths]);
      expect(actual.maxHalfWidth).toBeCloseTo(expected.maxHalfWidth, 5);
      expect(actual.layer).toBe(expected.layer);
    }
    for (let query = 0; query < 50; query += 1) {
      const rect: Rect = {
        x: random.between(-800, 800),
        y: random.between(-800, 800),
        width: random.between(0, 400),
        height: random.between(0, 400),
      };
      const found = scene.strokesInRect(rect);
      expect(idsOf(found)).toEqual(idsOf(fresh.strokesInRect(rect)));
      const expected = [...scene.strokes()].filter(
        (sceneStroke) => sceneStroke.bounds !== null && rectsIntersect(sceneStroke.bounds, rect),
      );
      expect(idsOf(found).sort()).toEqual(idsOf(expected).sort());
    }
  });
});
