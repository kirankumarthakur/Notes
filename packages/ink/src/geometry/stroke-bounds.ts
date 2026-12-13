import type { Rect, Stroke } from '@inkleaf/core';
import { affineScaleFactor, visibleIntervals } from '@inkleaf/core';
import { brushHalfWidths } from './brush';
import type { Capsule } from './stroke-shape';

/** The bounding box of one capsule. Flat ends only remove area, so this holds for them too. */
export function capsuleBounds(capsule: Capsule): Rect {
  const minX = Math.min(capsule.startX - capsule.startRadius, capsule.endX - capsule.endRadius);
  const minY = Math.min(capsule.startY - capsule.startRadius, capsule.endY - capsule.endRadius);
  const maxX = Math.max(capsule.startX + capsule.startRadius, capsule.endX + capsule.endRadius);
  const maxY = Math.max(capsule.startY + capsule.startRadius, capsule.endY + capsule.endRadius);
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/**
 * A rectangle in page space that contains everything a stroke paints: the bounds of its
 * visible centreline after the transform, expanded by the largest half-width of the visible
 * part scaled by `√|det transform|`. `null` when the stroke is erased completely.
 *
 * The rectangle is conservative, not tight: it is for culling, damage and spatial indexing.
 *
 * @param halfWidths - the brush's half-widths for this stroke, if the caller has them cached.
 */
export function strokeBounds(stroke: Stroke, halfWidths?: Float32Array): Rect | null {
  const samples = stroke.samples;
  const visible = visibleIntervals(samples.count, stroke.cuts);
  if (visible.length === 0) {
    return null;
  }
  const brushWidths =
    halfWidths ?? brushHalfWidths(stroke.style.brush, samples, stroke.style.width, stroke.input);
  const [a, b, c, d, e, f] = stroke.transform ?? [1, 0, 0, 1, 0, 0];
  const lastIndex = samples.count - 1;

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxHalfWidth = 0;

  const include = (parameter: number): void => {
    const index = Math.min(Math.max(0, lastIndex - 1), Math.floor(parameter));
    const nextIndex = Math.min(lastIndex, index + 1);
    const fraction = parameter - index;
    const startX = samples.positions[index * 2] ?? 0;
    const startY = samples.positions[index * 2 + 1] ?? 0;
    const x = startX + ((samples.positions[nextIndex * 2] ?? startX) - startX) * fraction;
    const y = startY + ((samples.positions[nextIndex * 2 + 1] ?? startY) - startY) * fraction;
    const pageX = a * x + c * y + e;
    const pageY = b * x + d * y + f;
    minX = Math.min(minX, pageX);
    minY = Math.min(minY, pageY);
    maxX = Math.max(maxX, pageX);
    maxY = Math.max(maxY, pageY);
    const startWidth = brushWidths[index] ?? 0;
    const halfWidth = startWidth + ((brushWidths[nextIndex] ?? startWidth) - startWidth) * fraction;
    if (halfWidth > maxHalfWidth) {
      maxHalfWidth = halfWidth;
    }
  };

  for (const interval of visible) {
    // Position and half-width are linear between samples, so the extremes of a visible stretch
    // are at its two ends and at the samples in between.
    include(interval.from);
    for (let index = Math.floor(interval.from) + 1; index < interval.to; index += 1) {
      include(index);
    }
    include(interval.to);
  }

  const margin =
    maxHalfWidth * (stroke.transform === null ? 1 : affineScaleFactor(stroke.transform));
  return {
    x: minX - margin,
    y: minY - margin,
    width: maxX - minX + 2 * margin,
    height: maxY - minY + 2 * margin,
  };
}
