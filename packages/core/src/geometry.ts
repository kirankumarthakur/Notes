/**
 * Geometry primitives shared by every layer.
 *
 * Page space: units are CSS pixels at 100 % zoom, origin at the page's top-left, x right, y down.
 * Everything here is a pure function over plain immutable data.
 */

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** Axis-aligned rectangle. `width` and `height` are never negative. */
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * 2-D affine transform in canvas `setTransform(a, b, c, d, e, f)` order:
 *
 *     x' = a·x + c·y + e
 *     y' = b·x + d·y + f
 */
export type Affine = readonly [a: number, b: number, c: number, d: number, e: number, f: number];

export const IDENTITY_AFFINE: Affine = [1, 0, 0, 1, 0, 0];

export const EMPTY_RECT: Rect = { x: 0, y: 0, width: 0, height: 0 };

export function isIdentityAffine(transform: Affine): boolean {
  return (
    transform[0] === 1 &&
    transform[1] === 0 &&
    transform[2] === 0 &&
    transform[3] === 1 &&
    transform[4] === 0 &&
    transform[5] === 0
  );
}

/** Returns the transform that applies `inner` first, then `outer`. */
export function composeAffine(outer: Affine, inner: Affine): Affine {
  const [a1, b1, c1, d1, e1, f1] = outer;
  const [a2, b2, c2, d2, e2, f2] = inner;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

/** @throws RangeError if the transform is singular (collapses the plane). */
export function invertAffine(transform: Affine): Affine {
  const [a, b, c, d, e, f] = transform;
  const determinant = a * d - b * c;
  if (determinant === 0 || !Number.isFinite(determinant)) {
    throw new RangeError('Cannot invert a singular affine transform');
  }
  return [
    d / determinant,
    -b / determinant,
    -c / determinant,
    a / determinant,
    (c * f - d * e) / determinant,
    (b * e - a * f) / determinant,
  ];
}

export function applyAffine(transform: Affine, point: Point): Point {
  return {
    x: transform[0] * point.x + transform[2] * point.y + transform[4],
    y: transform[1] * point.x + transform[3] * point.y + transform[5],
  };
}

export function translationAffine(deltaX: number, deltaY: number): Affine {
  return [1, 0, 0, 1, deltaX, deltaY];
}

/** Scales by (`scaleX`, `scaleY`) keeping `origin` fixed. */
export function scalingAffine(
  scaleX: number,
  scaleY: number,
  origin: Point = { x: 0, y: 0 },
): Affine {
  return [scaleX, 0, 0, scaleY, origin.x - scaleX * origin.x, origin.y - scaleY * origin.y];
}

/** Rotates clockwise on screen (y down) by `angleRadians` keeping `origin` fixed. */
export function rotationAffine(angleRadians: number, origin: Point = { x: 0, y: 0 }): Affine {
  const cos = Math.cos(angleRadians);
  const sin = Math.sin(angleRadians);
  return [
    cos,
    sin,
    -sin,
    cos,
    origin.x - cos * origin.x + sin * origin.y,
    origin.y - sin * origin.x - cos * origin.y,
  ];
}

/**
 * The uniform scale a transform applies to lengths, `sqrt(|det|)`. Used to scale a stroke's
 * width when the stroke is resized.
 */
export function affineScaleFactor(transform: Affine): number {
  return Math.sqrt(Math.abs(transform[0] * transform[3] - transform[1] * transform[2]));
}

export function rectFromCorners(first: Point, second: Point): Rect {
  const x = Math.min(first.x, second.x);
  const y = Math.min(first.y, second.y);
  return { x, y, width: Math.abs(first.x - second.x), height: Math.abs(first.y - second.y) };
}

export function rectRight(rect: Rect): number {
  return rect.x + rect.width;
}

export function rectBottom(rect: Rect): number {
  return rect.y + rect.height;
}

export function rectCenter(rect: Rect): Point {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

/** Grows (or, with a negative margin, shrinks) a rectangle on every side. */
export function expandRect(rect: Rect, margin: number): Rect {
  const width = Math.max(0, rect.width + 2 * margin);
  const height = Math.max(0, rect.height + 2 * margin);
  return { x: rect.x - margin, y: rect.y - margin, width, height };
}

/** Smallest rectangle containing both. */
export function unionRects(first: Rect, second: Rect): Rect {
  const x = Math.min(first.x, second.x);
  const y = Math.min(first.y, second.y);
  const right = Math.max(rectRight(first), rectRight(second));
  const bottom = Math.max(rectBottom(first), rectBottom(second));
  return { x, y, width: right - x, height: bottom - y };
}

/** Smallest rectangle containing every input, or `null` for an empty list. */
export function boundingRect(rects: Iterable<Rect>): Rect | null {
  let result: Rect | null = null;
  for (const rect of rects) {
    result = result === null ? rect : unionRects(result, rect);
  }
  return result;
}

/** True when the rectangles share at least one point (touching edges count). */
export function rectsIntersect(first: Rect, second: Rect): boolean {
  return (
    first.x <= rectRight(second) &&
    second.x <= rectRight(first) &&
    first.y <= rectBottom(second) &&
    second.y <= rectBottom(first)
  );
}

export function rectContainsPoint(rect: Rect, point: Point): boolean {
  return (
    point.x >= rect.x &&
    point.x <= rectRight(rect) &&
    point.y >= rect.y &&
    point.y <= rectBottom(rect)
  );
}

export function rectContainsRect(outer: Rect, inner: Rect): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    rectRight(inner) <= rectRight(outer) &&
    rectBottom(inner) <= rectBottom(outer)
  );
}

/** Axis-aligned bounding box of a rectangle after a transform. */
export function transformRect(transform: Affine, rect: Rect): Rect {
  const corners = [
    applyAffine(transform, { x: rect.x, y: rect.y }),
    applyAffine(transform, { x: rectRight(rect), y: rect.y }),
    applyAffine(transform, { x: rect.x, y: rectBottom(rect) }),
    applyAffine(transform, { x: rectRight(rect), y: rectBottom(rect) }),
  ];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const corner of corners) {
    minX = Math.min(minX, corner.x);
    minY = Math.min(minY, corner.y);
    maxX = Math.max(maxX, corner.x);
    maxY = Math.max(maxY, corner.y);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function distanceBetween(first: Point, second: Point): number {
  return Math.hypot(first.x - second.x, first.y - second.y);
}

/**
 * True when the transform preserves shape: translation, rotation, uniform scale and mirroring.
 * Hit tests may then run in a stroke's local space with the query radius divided by the scale.
 */
export function isSimilarityAffine(transform: Affine, tolerance = 1e-6): boolean {
  const [a, b, c, d] = transform;
  const firstLengthSquared = a * a + b * b;
  const secondLengthSquared = c * c + d * d;
  const scaleSquared = Math.max(firstLengthSquared, secondLengthSquared);
  if (scaleSquared === 0) {
    return false;
  }
  const lengthsMatch =
    Math.abs(firstLengthSquared - secondLengthSquared) <= tolerance * scaleSquared;
  const axesPerpendicular = Math.abs(a * c + b * d) <= tolerance * scaleSquared;
  return lengthsMatch && axesPerpendicular;
}
