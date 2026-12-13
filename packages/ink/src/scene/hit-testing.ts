import type { Point, Rect, StrokeLayer } from '@inkleaf/core';
import { expandRect, rectCenter, visibleIntervals } from '@inkleaf/core';
import { eraseIntervals } from '../geometry/erase-intervals';
import { isPointInPolygon } from '../geometry/intersection';
import { pointsBounds } from '../geometry/polyline';
import type { InkScene, SceneStroke } from './ink-scene';

/** A lasso selects a stroke when at least this fraction of its visible samples is inside. */
export const LASSO_INSIDE_FRACTION = 0.7;
/**
 * A stroke whose bounds are no larger than this on either side, in page units, is selected by
 * its centre alone: a dot or a comma has too few samples for a fraction to mean anything.
 */
export const LASSO_TINY_STROKE_SIZE = 8;

export interface HitTestOptions {
  /** Consider only strokes of this layer. */
  readonly layer?: StrokeLayer;
}

/**
 * True when a round tip of `radius` swept along `path` (page space; one point is a tap)
 * reaches visible ink of the stroke: when the brush disc at some visible point of the stroke
 * touches it. This is exactly the condition under which the precise eraser would cut the
 * stroke, so "hit" and "erasable" can never disagree. Erased ink is never hit.
 */
export function isStrokeTouched(
  sceneStroke: SceneStroke,
  path: readonly Point[],
  radius: number,
): boolean {
  if (sceneStroke.bounds === null || !(radius >= 0)) {
    return false;
  }
  return eraseIntervals(sceneStroke.stroke, path, radius, sceneStroke.halfWidths).length > 0;
}

function strokesTouchingPath(
  scene: InkScene,
  path: readonly Point[],
  radius: number,
  options: HitTestOptions,
): SceneStroke[] {
  if (!(radius >= 0)) {
    return [];
  }
  const reach: Rect = expandRect(pointsBounds(path), radius);
  return scene
    .strokesInRect(reach, options.layer)
    .filter((sceneStroke) => isStrokeTouched(sceneStroke, path, radius));
}

/**
 * The strokes with visible ink within `radius` of `center`, in paint order (topmost last):
 * the stroke eraser's tap and tap-to-select. The stroke's width, transform and cuts all count.
 */
export function strokesTouchingCircle(
  scene: InkScene,
  center: Point,
  radius: number,
  options: HitTestOptions = {},
): SceneStroke[] {
  return strokesTouchingPath(scene, [center], radius, options);
}

/**
 * The strokes with visible ink within `radius` of the segment `from`–`to`, in paint order:
 * an eraser of that radius dragged from one sample to the next.
 */
export function strokesCrossingSegment(
  scene: InkScene,
  from: Point,
  to: Point,
  radius: number,
  options: HitTestOptions = {},
): SceneStroke[] {
  return strokesTouchingPath(scene, [from, to], radius, options);
}

/**
 * The page positions a lasso judges a stroke by: every sample that is still visible, and for
 * a visible stretch that lies wholly between two samples, its middle.
 */
function visibleSamplePoints(sceneStroke: SceneStroke): Point[] {
  const { samples, transform, cuts } = sceneStroke.stroke;
  const [a, b, c, d, e, f] = transform ?? [1, 0, 0, 1, 0, 0];
  const lastIndex = samples.count - 1;
  const points: Point[] = [];
  const addAt = (parameter: number): void => {
    const index = Math.min(Math.max(0, lastIndex - 1), Math.floor(parameter));
    const nextIndex = Math.min(lastIndex, index + 1);
    const fraction = parameter - index;
    const startX = samples.positions[index * 2] ?? 0;
    const startY = samples.positions[index * 2 + 1] ?? 0;
    const x = startX + ((samples.positions[nextIndex * 2] ?? startX) - startX) * fraction;
    const y = startY + ((samples.positions[nextIndex * 2 + 1] ?? startY) - startY) * fraction;
    points.push({ x: a * x + c * y + e, y: b * x + d * y + f });
  };
  for (const interval of visibleIntervals(samples.count, cuts)) {
    const firstSample = Math.ceil(interval.from);
    const lastSample = Math.floor(interval.to);
    if (firstSample > lastSample) {
      addAt((interval.from + interval.to) / 2);
      continue;
    }
    for (let index = firstSample; index <= lastSample; index += 1) {
      addAt(index);
    }
  }
  return points;
}

/**
 * True when a lasso around `polygon` (page space, the closing edge implied) selects the
 * stroke: at least {@link LASSO_INSIDE_FRACTION} of its visible samples are inside, or, for a
 * stroke no larger than {@link LASSO_TINY_STROKE_SIZE}, the centre of its bounds is. "Inside"
 * follows the non-zero rule, so every loop of a self-crossing lasso counts.
 */
export function isStrokeInsidePolygon(
  sceneStroke: SceneStroke,
  polygon: readonly Point[],
): boolean {
  const bounds = sceneStroke.bounds;
  if (bounds === null || polygon.length < 3) {
    return false;
  }
  if (Math.max(bounds.width, bounds.height) <= LASSO_TINY_STROKE_SIZE) {
    return isPointInPolygon(rectCenter(bounds), polygon);
  }
  const points = visibleSamplePoints(sceneStroke);
  if (points.length === 0) {
    return false;
  }
  // Counting stops as soon as the answer is known either way.
  const needed = Math.ceil(points.length * LASSO_INSIDE_FRACTION - 1e-9);
  let inside = 0;
  let remaining = points.length;
  for (const point of points) {
    remaining -= 1;
    if (isPointInPolygon(point, polygon)) {
      inside += 1;
      if (inside >= needed) {
        return true;
      }
    } else if (inside + remaining < needed) {
      return false;
    }
  }
  return inside >= needed;
}

/** The strokes a lasso around `polygon` selects, in paint order. See {@link isStrokeInsidePolygon}. */
export function strokesInsidePolygon(
  scene: InkScene,
  polygon: readonly Point[],
  options: HitTestOptions = {},
): SceneStroke[] {
  if (polygon.length < 3) {
    return [];
  }
  return scene
    .strokesInRect(pointsBounds(polygon), options.layer)
    .filter((sceneStroke) => isStrokeInsidePolygon(sceneStroke, polygon));
}
