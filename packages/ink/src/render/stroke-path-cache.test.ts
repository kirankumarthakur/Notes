import type { ElementId, PageDocument } from '@inkleaf/core';
import { createPageDocument, rotationAffine, translationAffine } from '@inkleaf/core';
import { afterEach, describe, expect, it } from 'vitest';
import type { PathCommand } from '../geometry/path-sink';
import { RecordingPathSink, flattenPathCommands, isPointInFilledPath } from '../geometry/path-sink';
import { buildStrokePath } from '../geometry/stroke-shape';
import type { SceneStroke } from '../scene/ink-scene';
import { InkScene } from '../scene/ink-scene';
import { lineStroke, strokeThrough } from '../testing/ink-fixtures';
import { createRecordingPath } from '../testing/recording-canvas';
import { StrokePathCache, addCentrelineToPath } from './stroke-path-cache';

const pages: PageDocument[] = [];
const scenes: InkScene[] = [];

function openScene(): { page: PageDocument; scene: InkScene } {
  const page = createPageDocument();
  const scene = new InkScene(page);
  pages.push(page);
  scenes.push(scene);
  return { page, scene };
}

afterEach(() => {
  scenes.splice(0).forEach((scene) => scene.destroy());
  pages.splice(0).forEach((page) => page.destroy());
});

function sceneStrokeOf(scene: InkScene, id: ElementId): SceneStroke {
  const sceneStroke = scene.getStroke(id);
  if (sceneStroke === undefined) {
    throw new Error(`The scene has no stroke ${id}`);
  }
  return sceneStroke;
}

function commandsOf(path: unknown): readonly PathCommand[] {
  if (!(path instanceof RecordingPathSink)) {
    throw new Error('Expected a recording path');
  }
  return path.commands;
}

function createCache(maxVertexCount?: number): StrokePathCache {
  return new StrokePathCache({
    createPath: createRecordingPath,
    ...(maxVertexCount === undefined ? {} : { maxVertexCount }),
  });
}

describe('StrokePathCache', () => {
  it('builds the stroke shape once and hands the same path back', () => {
    const { page, scene } = openScene();
    const id = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 100, y: 0 }));
    const cache = createCache();

    const first = cache.fillPath(sceneStrokeOf(scene, id));
    const second = cache.fillPath(sceneStrokeOf(scene, id));

    expect(second.path).toBe(first.path);
    expect(first.transform).toBeNull();
    const expected = new RecordingPathSink();
    buildStrokePath(expected, sceneStrokeOf(scene, id).stroke);
    expect(commandsOf(first.path)).toEqual(expected.commands);
    expect(cache.size).toBe(1);
    expect(cache.vertexCount).toBe(11);
  });

  it('keeps the path of a moved, rotated or recoloured stroke and places it by its transform', () => {
    const { page, scene } = openScene();
    const id = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 100, y: 0 }));
    const cache = createCache();
    const original = cache.fillPath(sceneStrokeOf(scene, id));

    page.transformElements([id], translationAffine(40, 70));
    page.setStrokeStyle([id], { color: '#ff0000ff' });
    const moved = cache.fillPath(sceneStrokeOf(scene, id));
    expect(moved.path).toBe(original.path);
    expect(moved.transform).toEqual([1, 0, 0, 1, 40, 70]);

    scene.setProvisionalTransform([id], rotationAffine(Math.PI / 2));
    const previewed = cache.fillPath(sceneStrokeOf(scene, id));
    expect(previewed.path).toBe(original.path);
    expect(previewed.transform).toEqual(sceneStrokeOf(scene, id).stroke.transform);
  });

  it('draws a transformed stroke where the page-space shape is', () => {
    const { page, scene } = openScene();
    const id = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 100, y: 0 }));
    page.transformElements([id], rotationAffine(0.7, { x: 20, y: 10 }));
    page.transformElements([id], [2, 0, 0, 2, 30, -15]);
    const sceneStroke = sceneStrokeOf(scene, id);
    const placed = createCache().fillPath(sceneStroke);
    const transform = placed.transform;
    if (transform === null) {
      throw new Error('Expected a path in the stroke own space');
    }
    const [a, b, c, d, e, f] = transform;
    const placedPolygons = flattenPathCommands(commandsOf(placed.path)).map((polygon) =>
      polygon.map((point) => ({
        x: a * point.x + c * point.y + e,
        y: b * point.x + d * point.y + f,
      })),
    );
    const pageSpace = new RecordingPathSink();
    buildStrokePath(pageSpace, sceneStroke.stroke);
    const pagePolygons = flattenPathCommands(pageSpace.commands);
    const bounds = sceneStroke.bounds;
    if (bounds === null) {
      throw new Error('Expected a visible stroke');
    }
    let insideCount = 0;
    for (let row = 0; row <= 40; row += 1) {
      for (let column = 0; column <= 40; column += 1) {
        const point = {
          x: bounds.x + (bounds.width * column) / 40,
          y: bounds.y + (bounds.height * row) / 40,
        };
        const expected = isPointInFilledPath(point, pagePolygons);
        // Skip points on the outline, where the two flattenings may round differently.
        const nudged = { x: point.x + 0.02, y: point.y + 0.02 };
        if (expected !== isPointInFilledPath(nudged, pagePolygons)) {
          continue;
        }
        expect(isPointInFilledPath(point, placedPolygons)).toBe(expected);
        insideCount += expected ? 1 : 0;
      }
    }
    expect(insideCount).toBeGreaterThan(10);
  });

  it('rebuilds when the stroke is cut or its width changes', () => {
    const { page, scene } = openScene();
    const id = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 100, y: 0 }));
    const cache = createCache();
    const original = cache.fillPath(sceneStrokeOf(scene, id));

    page.eraseStrokeIntervals(id, [{ from: 4, to: 6 }]);
    const cut = cache.fillPath(sceneStrokeOf(scene, id));
    expect(cut.path).not.toBe(original.path);
    expect(commandsOf(cut.path)).not.toEqual(commandsOf(original.path));

    scene.setProvisionalStyle([id], { width: 9 });
    const wider = cache.fillPath(sceneStrokeOf(scene, id));
    expect(wider.path).not.toBe(cut.path);
    expect(cache.size).toBe(1);
    expect(cache.vertexCount).toBe(11);
  });

  it('builds a stroke under a shear in page space', () => {
    const { page, scene } = openScene();
    const id = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 100, y: 0 }));
    const cache = createCache();
    const original = cache.fillPath(sceneStrokeOf(scene, id));

    scene.setProvisionalTransform([id], [2, 0, 0, 1, 5, 5]);
    const sheared = cache.fillPath(sceneStrokeOf(scene, id));

    expect(sheared.transform).toBeNull();
    expect(sheared.path).not.toBe(original.path);
    const expected = new RecordingPathSink();
    buildStrokePath(expected, sceneStrokeOf(scene, id).stroke);
    expect(commandsOf(sheared.path)).toEqual(expected.commands);
  });

  it('offers the visible centreline as a hairline, cached separately', () => {
    const { page, scene } = openScene();
    const id = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 100, y: 0 }, 5));
    page.eraseStrokeIntervals(id, [{ from: 1.5, to: 2.5 }]);
    const cache = createCache();

    const hairline = cache.hairlinePath(sceneStrokeOf(scene, id));
    expect(commandsOf(hairline.path)).toEqual([
      { type: 'moveTo', x: 0, y: 0 },
      { type: 'lineTo', x: 25, y: 0 },
      { type: 'lineTo', x: 37.5, y: 0 },
      { type: 'moveTo', x: 62.5, y: 0 },
      { type: 'lineTo', x: 75, y: 0 },
      { type: 'lineTo', x: 100, y: 0 },
    ]);
    expect(cache.hairlinePath(sceneStrokeOf(scene, id)).path).toBe(hairline.path);
    expect(cache.fillPath(sceneStrokeOf(scene, id)).path).not.toBe(hairline.path);
    expect(cache.vertexCount).toBe(10);
  });

  it('draws the centreline of a dot as a line of no length', () => {
    const sink = new RecordingPathSink();
    const dot = strokeThrough([{ x: 7, y: 9, pressure: 0.5 }]).samples;
    addCentrelineToPath(sink, dot, [{ from: 0, to: 0 }]);
    expect(sink.commands).toEqual([
      { type: 'moveTo', x: 7, y: 9 },
      { type: 'lineTo', x: 7, y: 9 },
    ]);
  });

  it('evicts the least recently used strokes beyond its bound', () => {
    const { page, scene } = openScene();
    const ids = [0, 1, 2, 3].map((row) =>
      page.addStroke(lineStroke({ x: 0, y: row * 10 }, { x: 100, y: row * 10 }, 10)),
    );
    const [first, second, third, fourth] = ids.map((id) => sceneStrokeOf(scene, id));
    if (
      first === undefined ||
      second === undefined ||
      third === undefined ||
      fourth === undefined
    ) {
      throw new Error('Expected four strokes');
    }
    const cache = createCache(30);

    const firstPath = cache.fillPath(first).path;
    cache.fillPath(second);
    cache.fillPath(third);
    expect(cache.vertexCount).toBe(30);
    // Using the first again makes the second the oldest.
    expect(cache.fillPath(first).path).toBe(firstPath);
    cache.fillPath(fourth);

    expect(cache.vertexCount).toBe(30);
    expect(cache.has(first.id)).toBe(true);
    expect(cache.has(second.id)).toBe(false);
    expect(cache.has(third.id)).toBe(true);
    expect(cache.has(fourth.id)).toBe(true);
  });

  it('holds a stroke larger than its whole bound for as long as it is the one in use', () => {
    const { page, scene } = openScene();
    const big = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 100, y: 0 }, 50));
    const small = page.addStroke(lineStroke({ x: 0, y: 10 }, { x: 100, y: 10 }, 5));
    const cache = createCache(20);

    cache.fillPath(sceneStrokeOf(scene, small));
    const bigPath = cache.fillPath(sceneStrokeOf(scene, big)).path;
    expect(cache.has(small)).toBe(false);
    expect(cache.fillPath(sceneStrokeOf(scene, big)).path).toBe(bigPath);

    cache.fillPath(sceneStrokeOf(scene, small));
    expect(cache.has(big)).toBe(false);
    expect(cache.vertexCount).toBe(5);
  });

  it('forgets strokes on request', () => {
    const { page, scene } = openScene();
    const id = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 100, y: 0 }));
    const cache = createCache();
    cache.fillPath(sceneStrokeOf(scene, id));
    cache.delete(id);
    expect(cache.size).toBe(0);
    expect(cache.vertexCount).toBe(0);
    cache.fillPath(sceneStrokeOf(scene, id));
    cache.clear();
    expect(cache.vertexCount).toBe(0);
  });

  it('rejects a bound that holds nothing', () => {
    expect(() => new StrokePathCache({ maxVertexCount: 0 })).toThrow(RangeError);
  });
});
