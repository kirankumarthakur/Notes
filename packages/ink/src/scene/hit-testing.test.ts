import type { ElementId, PageDocument, Point, Stroke } from '@inkleaf/core';
import {
  affineScaleFactor,
  applyAffine,
  createPageDocument,
  rotationAffine,
  sampleAt,
  scalingAffine,
  translationAffine,
  visibleIntervals,
} from '@inkleaf/core';
import { afterEach, describe, expect, it } from 'vitest';
import { distanceBetweenSegments } from '../geometry/intersection';
import {
  HIGHLIGHTER_STYLE,
  lineStroke,
  randomStroke,
  strokeThrough,
} from '../testing/ink-fixtures';
import type { SeededRandom } from '../testing/seeded-random';
import { createSeededRandom } from '../testing/seeded-random';
import {
  LASSO_INSIDE_FRACTION,
  isStrokeInsidePolygon,
  isStrokeTouched,
  strokesCrossingSegment,
  strokesInsidePolygon,
  strokesTouchingCircle,
} from './hit-testing';
import type { SceneStroke } from './ink-scene';
import { InkScene } from './ink-scene';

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

function idsOf(sceneStrokes: readonly SceneStroke[]): ElementId[] {
  return sceneStrokes.map((sceneStroke) => sceneStroke.id);
}

/** Sub-steps per stroke segment in the swept-disc ground truth. */
const GROUND_TRUTH_STEPS = 48;

/**
 * Ground truth by brute force: walks the visible part of the stroke in small steps, places the
 * brush disc of each step on the page, and returns how far the nearest disc's edge is from the
 * segment `from`–`to` (negative when the segment reaches into a disc).
 */
function inkDistanceToSegment(
  stroke: Stroke,
  halfWidths: Float32Array,
  from: Point,
  to: Point,
): number {
  const transform = stroke.transform ?? [1, 0, 0, 1, 0, 0];
  const scale = affineScaleFactor(transform);
  let nearest = Number.POSITIVE_INFINITY;
  const visit = (parameter: number): void => {
    const index = Math.min(Math.max(0, stroke.samples.count - 2), Math.floor(parameter));
    const fraction = parameter - index;
    const startRadius = halfWidths[index] ?? 0;
    const endRadius = halfWidths[index + 1] ?? startRadius;
    const radius = (startRadius + (endRadius - startRadius) * fraction) * scale;
    const center = applyAffine(transform, sampleAt(stroke.samples, parameter));
    nearest = Math.min(nearest, distanceBetweenSegments(center, center, from, to) - radius);
  };
  for (const interval of visibleIntervals(stroke.samples.count, stroke.cuts)) {
    const stepCount = Math.max(1, Math.ceil((interval.to - interval.from) * GROUND_TRUTH_STEPS));
    for (let step = 0; step <= stepCount; step += 1) {
      visit(interval.from + ((interval.to - interval.from) * step) / stepCount);
    }
  }
  return nearest;
}

/** Whether `point` is inside a convex polygon, by half-planes: independent of winding numbers. */
function isInsideConvex(point: Point, polygon: readonly Point[]): boolean {
  let sign = 0;
  for (let index = 0; index < polygon.length; index += 1) {
    const start = polygon[index];
    const end = polygon[(index + 1) % polygon.length];
    if (start === undefined || end === undefined) {
      continue;
    }
    const side = (end.x - start.x) * (point.y - start.y) - (end.y - start.y) * (point.x - start.x);
    if (side !== 0) {
      if (sign !== 0 && Math.sign(side) !== sign) {
        return false;
      }
      sign = Math.sign(side);
    }
  }
  return true;
}

function randomConvexPolygon(random: SeededRandom, extent: number): Point[] {
  const center = { x: random.between(-extent, extent), y: random.between(-extent, extent) };
  const radiusX = random.between(20, extent);
  const radiusY = random.between(20, extent);
  const cornerCount = 3 + random.integer(8);
  const turn = random.chance(0.5) ? 1 : -1;
  const startAngle = random.between(0, 2 * Math.PI);
  const polygon: Point[] = [];
  for (let corner = 0; corner < cornerCount; corner += 1) {
    const angle = startAngle + (turn * corner * 2 * Math.PI) / cornerCount;
    polygon.push({
      x: center.x + radiusX * Math.cos(angle),
      y: center.y + radiusY * Math.sin(angle),
    });
  }
  return polygon;
}

function populate(page: PageDocument, random: SeededRandom, strokeCount: number): void {
  for (let index = 0; index < strokeCount; index += 1) {
    const id = page.addStroke(randomStroke(random, { extent: 300 }));
    const element = page.getElement(id);
    if (element?.kind === 'stroke' && element.samples.count > 3 && random.chance(0.4)) {
      const lastParameter = element.samples.count - 1;
      const from = random.between(0, lastParameter - 1);
      page.eraseStrokeIntervals(id, [{ from, to: from + random.between(0.2, lastParameter / 2) }]);
    }
  }
}

describe('strokesTouchingCircle', () => {
  it('hits a stroke within reach of its edge, counting its width', () => {
    const { page, scene } = openScene();
    const id = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 100, y: 0 }));
    const halfWidth = scene.getStroke(id)?.maxHalfWidth ?? 0;
    expect(halfWidth).toBeGreaterThan(1);

    expect(idsOf(strokesTouchingCircle(scene, { x: 50, y: halfWidth + 2.9 }, 3))).toEqual([id]);
    expect(strokesTouchingCircle(scene, { x: 50, y: halfWidth + 3.1 }, 3)).toEqual([]);
    expect(idsOf(strokesTouchingCircle(scene, { x: 50, y: halfWidth - 0.1 }, 0))).toEqual([id]);
    expect(strokesTouchingCircle(scene, { x: 50, y: halfWidth + 0.1 }, 0)).toEqual([]);
  });

  it('hits a dot', () => {
    const { page, scene } = openScene();
    const id = page.addStroke(strokeThrough([{ x: 40, y: 40, pressure: 0.5 }]));
    expect(idsOf(strokesTouchingCircle(scene, { x: 42, y: 40 }, 1))).toEqual([id]);
    expect(strokesTouchingCircle(scene, { x: 60, y: 40 }, 1)).toEqual([]);
  });

  it('cannot hit erased ink', () => {
    const { page, scene } = openScene();
    const id = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 100, y: 0 }));
    page.eraseStrokeIntervals(id, [{ from: 3, to: 7 }]);
    expect(strokesTouchingCircle(scene, { x: 50, y: 0 }, 2)).toEqual([]);
    expect(idsOf(strokesTouchingCircle(scene, { x: 15, y: 0 }, 2))).toEqual([id]);
    expect(idsOf(strokesTouchingCircle(scene, { x: 85, y: 0 }, 2))).toEqual([id]);
  });

  it('follows the transform, scaling the width with it', () => {
    const { page, scene } = openScene();
    const id = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 100, y: 0 }));
    const halfWidth = scene.getStroke(id)?.maxHalfWidth ?? 0;
    page.transformElements([id], translationAffine(0, 200));
    page.transformElements([id], scalingAffine(2, 2, { x: 0, y: 200 }));
    page.transformElements([id], rotationAffine(Math.PI / 2, { x: 0, y: 200 }));

    // The stroke now runs down from (0, 200) to (0, 400), twice as wide.
    expect(strokesTouchingCircle(scene, { x: 50, y: 0 }, 5)).toEqual([]);
    expect(idsOf(strokesTouchingCircle(scene, { x: 2 * halfWidth + 0.9, y: 300 }, 1))).toEqual([
      id,
    ]);
    expect(strokesTouchingCircle(scene, { x: 2 * halfWidth + 1.1, y: 300 }, 1)).toEqual([]);
    expect(idsOf(strokesTouchingCircle(scene, { x: 0, y: 399 }, 1))).toEqual([id]);
  });

  it('sees provisional changes: hidden and cut ink cannot be hit, moved ink is hit where shown', () => {
    const { page, scene } = openScene();
    const hidden = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 100, y: 0 }));
    const cut = page.addStroke(lineStroke({ x: 0, y: 50 }, { x: 100, y: 50 }));
    const moved = page.addStroke(lineStroke({ x: 0, y: 100 }, { x: 100, y: 100 }));
    scene.hideProvisionally([hidden]);
    scene.addProvisionalCuts(cut, [{ from: 4, to: 6 }]);
    scene.setProvisionalTransform([moved], translationAffine(0, 400));

    expect(strokesTouchingCircle(scene, { x: 50, y: 0 }, 2)).toEqual([]);
    expect(strokesTouchingCircle(scene, { x: 50, y: 50 }, 2)).toEqual([]);
    expect(idsOf(strokesTouchingCircle(scene, { x: 20, y: 50 }, 2))).toEqual([cut]);
    expect(strokesTouchingCircle(scene, { x: 50, y: 100 }, 2)).toEqual([]);
    expect(idsOf(strokesTouchingCircle(scene, { x: 50, y: 500 }, 2))).toEqual([moved]);
  });

  it('returns hits in paint order and can be limited to a layer', () => {
    const { page, scene } = openScene();
    const bottom = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 100, y: 0 }));
    const top = page.addStroke(lineStroke({ x: 50, y: -50 }, { x: 50, y: 50 }));
    const highlight = page.addStroke(
      lineStroke({ x: 0, y: 0 }, { x: 100, y: 0 }, 5, { style: HIGHLIGHTER_STYLE }),
    );
    const center = { x: 50, y: 0 };
    expect(idsOf(strokesTouchingCircle(scene, center, 1))).toEqual([highlight, bottom, top]);
    expect(idsOf(strokesTouchingCircle(scene, center, 1, { layer: 'under-text' }))).toEqual([
      highlight,
    ]);
    expect(idsOf(strokesTouchingCircle(scene, center, 1, { layer: 'over-text' }))).toEqual([
      bottom,
      top,
    ]);
  });

  it('hits nothing with a radius that is not a number or is negative', () => {
    const { page, scene } = openScene();
    const id = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 100, y: 0 }));
    expect(strokesTouchingCircle(scene, { x: 50, y: 0 }, Number.NaN)).toEqual([]);
    expect(strokesTouchingCircle(scene, { x: 50, y: 0 }, -1)).toEqual([]);
    const sceneStroke = scene.getStroke(id);
    expect(sceneStroke !== undefined && isStrokeTouched(sceneStroke, [{ x: 50, y: 0 }], -1)).toBe(
      false,
    );
  });
});

describe('strokesCrossingSegment', () => {
  it('hits strokes the eraser passes over between two samples', () => {
    const { page, scene } = openScene();
    const crossed = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 100, y: 0 }));
    const beside = page.addStroke(lineStroke({ x: 0, y: 200 }, { x: 100, y: 200 }));
    const hits = strokesCrossingSegment(scene, { x: 50, y: -30 }, { x: 50, y: 30 }, 1);
    expect(idsOf(hits)).toEqual([crossed]);
    expect(idsOf(hits)).not.toContain(beside);
  });

  it('passes through a gap that was erased', () => {
    const { page, scene } = openScene();
    const id = page.addStroke(lineStroke({ x: 0, y: 0 }, { x: 100, y: 0 }));
    page.eraseStrokeIntervals(id, [{ from: 3, to: 7 }]);
    expect(strokesCrossingSegment(scene, { x: 50, y: -30 }, { x: 50, y: 30 }, 2)).toEqual([]);
  });
});

describe('hit tests against brute force', () => {
  it('agree with a swept-disc ground truth on random scenes', () => {
    const random = createSeededRandom(0xc1c1e5);
    let hitCount = 0;
    let missCount = 0;
    for (let round = 0; round < 6; round += 1) {
      const { page, scene } = openScene();
      populate(page, random, 60);
      for (let query = 0; query < 80; query += 1) {
        const from = { x: random.between(-350, 350), y: random.between(-350, 350) };
        const isTap = random.chance(0.4);
        const to = isTap
          ? from
          : { x: from.x + random.between(-120, 120), y: from.y + random.between(-120, 120) };
        const radius = random.chance(0.2) ? 0 : random.between(0, 25);
        const found = new Set(
          idsOf(
            isTap
              ? strokesTouchingCircle(scene, from, radius)
              : strokesCrossingSegment(scene, from, to, radius),
          ),
        );
        for (const sceneStroke of scene.strokes()) {
          const margin =
            inkDistanceToSegment(sceneStroke.stroke, sceneStroke.halfWidths, from, to) - radius;
          // The ground truth steps along the stroke, so right at the edge it cannot decide.
          if (Math.abs(margin) < 0.05) {
            continue;
          }
          const expected = margin < 0;
          if (found.has(sceneStroke.id) !== expected) {
            throw new Error(
              `Round ${round}, query ${query}: stroke ${sceneStroke.id} is ${margin.toFixed(3)} ` +
                `from the eraser but was ${expected ? 'missed' : 'hit'}`,
            );
          }
          if (expected) {
            hitCount += 1;
          } else {
            missCount += 1;
          }
        }
      }
    }
    // The scenes must be dense enough for the comparison to mean something.
    expect(hitCount).toBeGreaterThan(300);
    expect(missCount).toBeGreaterThan(300);
  });

  it('agree with a count of visible samples inside random convex lassos', () => {
    const random = createSeededRandom(0x1a550);
    let selectedCount = 0;
    let rejectedCount = 0;
    for (let round = 0; round < 6; round += 1) {
      const { page, scene } = openScene();
      populate(page, random, 60);
      for (let query = 0; query < 40; query += 1) {
        const polygon = randomConvexPolygon(random, 320);
        const found = new Set(idsOf(strokesInsidePolygon(scene, polygon)));
        for (const sceneStroke of scene.strokes()) {
          const bounds = sceneStroke.bounds;
          if (bounds === null) {
            expect(found.has(sceneStroke.id)).toBe(false);
            continue;
          }
          let expected: boolean;
          if (Math.max(bounds.width, bounds.height) <= 8) {
            expected = isInsideConvex(
              { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 },
              polygon,
            );
          } else {
            const { samples, cuts, transform } = sceneStroke.stroke;
            const visible = visibleIntervals(samples.count, cuts);
            const points: Point[] = [];
            for (let index = 0; index < samples.count; index += 1) {
              if (visible.some((interval) => interval.from <= index && index <= interval.to)) {
                points.push(sampleAt(samples, index));
              }
            }
            for (const interval of visible) {
              if (Math.ceil(interval.from) > Math.floor(interval.to)) {
                points.push(sampleAt(samples, (interval.from + interval.to) / 2));
              }
            }
            const insideCount = points
              .map((point) => applyAffine(transform ?? [1, 0, 0, 1, 0, 0], point))
              .filter((point) => isInsideConvex(point, polygon)).length;
            expected = insideCount / points.length >= LASSO_INSIDE_FRACTION - 1e-9;
          }
          expect(found.has(sceneStroke.id)).toBe(expected);
          if (expected) {
            selectedCount += 1;
          } else {
            rejectedCount += 1;
          }
        }
      }
    }
    expect(selectedCount).toBeGreaterThan(300);
    expect(rejectedCount).toBeGreaterThan(300);
  });
});

describe('strokesInsidePolygon', () => {
  const square = (min: number, max: number): Point[] => [
    { x: min, y: min },
    { x: max, y: min },
    { x: max, y: max },
    { x: min, y: max },
  ];

  it('selects a stroke with at least 70 % of its samples inside, and not one with fewer', () => {
    const { page, scene } = openScene();
    // Eleven samples at x = 0, 10, … 100; the lasso's right edge decides how many are inside.
    const id = page.addStroke(lineStroke({ x: 0, y: 50 }, { x: 100, y: 50 }));
    const lassoTo = (right: number): Point[] => [
      { x: -10, y: 0 },
      { x: right, y: 0 },
      { x: right, y: 100 },
      { x: -10, y: 100 },
    ];
    expect(idsOf(strokesInsidePolygon(scene, lassoTo(75)))).toEqual([id]);
    expect(strokesInsidePolygon(scene, lassoTo(65))).toEqual([]);
  });

  it('counts only the samples that are still visible', () => {
    const { page, scene } = openScene();
    const id = page.addStroke(lineStroke({ x: 0, y: 50 }, { x: 100, y: 50 }));
    const lasso = [
      { x: -10, y: 0 },
      { x: 45, y: 0 },
      { x: 45, y: 100 },
      { x: -10, y: 100 },
    ];
    expect(strokesInsidePolygon(scene, lasso)).toEqual([]);
    // With the right half erased, what is left is all inside.
    page.eraseStrokeIntervals(id, [{ from: 4.5, to: 10 }]);
    expect(idsOf(strokesInsidePolygon(scene, lasso))).toEqual([id]);
  });

  it('judges a visible sliver between two samples by its middle', () => {
    const { page, scene } = openScene();
    const id = page.addStroke(lineStroke({ x: 0, y: 50 }, { x: 1_000, y: 50 }));
    page.eraseStrokeIntervals(id, [
      { from: 0, to: 4.2 },
      { from: 4.8, to: 10 },
    ]);
    const around = (centerX: number): Point[] => [
      { x: centerX - 20, y: 0 },
      { x: centerX + 20, y: 0 },
      { x: centerX + 20, y: 100 },
      { x: centerX - 20, y: 100 },
    ];
    expect(idsOf(strokesInsidePolygon(scene, around(450)))).toEqual([id]);
    expect(strokesInsidePolygon(scene, around(550))).toEqual([]);
  });

  it('selects a tiny stroke by its centre', () => {
    const { page, scene } = openScene();
    const dot = page.addStroke(strokeThrough([{ x: 50, y: 50, pressure: 0.5 }]));
    const tick = page.addStroke(
      strokeThrough(
        [
          { x: 200, y: 50, pressure: 0.2 },
          { x: 203, y: 50, pressure: 0.2 },
        ],
        { style: { layer: 'over-text', brush: 'pen/1', color: '#000000ff', width: 1 } },
      ),
    );
    expect(idsOf(strokesInsidePolygon(scene, square(0, 100)))).toEqual([dot]);
    // Only the tick's first sample is inside this lasso, but its centre is.
    const aroundTickStart = [
      { x: 190, y: 0 },
      { x: 202, y: 0 },
      { x: 202, y: 100 },
      { x: 190, y: 100 },
    ];
    expect(idsOf(strokesInsidePolygon(scene, aroundTickStart))).toEqual([tick]);
  });

  it('selects inside every loop of a self-crossing lasso', () => {
    const { page, scene } = openScene();
    const left = page.addStroke(lineStroke({ x: 10, y: 45 }, { x: 30, y: 55 }));
    const right = page.addStroke(lineStroke({ x: 70, y: 45 }, { x: 90, y: 55 }));
    const outside = page.addStroke(lineStroke({ x: 40, y: 5 }, { x: 60, y: 8 }));
    // A figure of eight: two triangles meeting at (50, 50), wound in opposite directions.
    const bowTie = [
      { x: 0, y: 20 },
      { x: 100, y: 80 },
      { x: 100, y: 20 },
      { x: 0, y: 80 },
    ];
    const found = idsOf(strokesInsidePolygon(scene, bowTie));
    expect(found.sort()).toEqual([left, right].sort());
    expect(found).not.toContain(outside);
  });

  it('follows transforms and skips hidden strokes', () => {
    const { page, scene } = openScene();
    const moved = page.addStroke(lineStroke({ x: 10, y: 50 }, { x: 90, y: 50 }));
    const hidden = page.addStroke(lineStroke({ x: 10, y: 60 }, { x: 90, y: 60 }));
    page.transformElements([moved], translationAffine(1_000, 0));
    scene.hideProvisionally([hidden]);
    expect(strokesInsidePolygon(scene, square(0, 100))).toEqual([]);
    const sceneStroke = scene.getStroke(hidden);
    expect(sceneStroke !== undefined && isStrokeInsidePolygon(sceneStroke, square(0, 100))).toBe(
      false,
    );
    const shifted = square(0, 100).map((point) => ({ x: point.x + 1_000, y: point.y }));
    expect(idsOf(strokesInsidePolygon(scene, shifted))).toEqual([moved]);
  });

  it('selects nothing with fewer than three corners', () => {
    const { page, scene } = openScene();
    page.addStroke(lineStroke({ x: 10, y: 50 }, { x: 90, y: 50 }));
    expect(
      strokesInsidePolygon(scene, [
        { x: 0, y: 0 },
        { x: 100, y: 100 },
      ]),
    ).toEqual([]);
  });
});
