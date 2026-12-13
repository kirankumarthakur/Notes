import type { Point } from '@inkleaf/core';
import { distanceToSegment } from './polyline';

/** Where two segments meet. */
export interface SegmentIntersection {
  readonly point: Point;
  /** Position along the first segment, 0 at its start and 1 at its end. */
  readonly firstFraction: number;
  /** Position along the second segment. */
  readonly secondFraction: number;
}

/** A stretch of a segment as fractions of its length, `0 ≤ from ≤ to ≤ 1`. */
export interface FractionInterval {
  readonly from: number;
  readonly to: number;
}

function cross(firstX: number, firstY: number, secondX: number, secondY: number): number {
  return firstX * secondY - firstY * secondX;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/**
 * The point where two segments meet, or `null` if they do not. Touching at an end counts.
 * Collinear segments that overlap meet in a whole stretch; the point of it nearest the first
 * segment's start is returned.
 */
export function segmentIntersection(
  firstStart: Point,
  firstEnd: Point,
  secondStart: Point,
  secondEnd: Point,
): SegmentIntersection | null {
  const firstX = firstEnd.x - firstStart.x;
  const firstY = firstEnd.y - firstStart.y;
  const secondX = secondEnd.x - secondStart.x;
  const secondY = secondEnd.y - secondStart.y;
  const offsetX = secondStart.x - firstStart.x;
  const offsetY = secondStart.y - firstStart.y;
  const denominator = cross(firstX, firstY, secondX, secondY);

  if (denominator !== 0) {
    const firstFraction = cross(offsetX, offsetY, secondX, secondY) / denominator;
    const secondFraction = cross(offsetX, offsetY, firstX, firstY) / denominator;
    if (firstFraction < 0 || firstFraction > 1 || secondFraction < 0 || secondFraction > 1) {
      return null;
    }
    return {
      point: {
        x: firstStart.x + firstX * firstFraction,
        y: firstStart.y + firstY * firstFraction,
      },
      firstFraction,
      secondFraction,
    };
  }

  // Parallel. They meet only if collinear and overlapping.
  if (cross(offsetX, offsetY, firstX, firstY) !== 0) {
    return null;
  }
  const firstLengthSquared = firstX * firstX + firstY * firstY;
  const secondLengthSquared = secondX * secondX + secondY * secondY;
  if (firstLengthSquared === 0) {
    // The first segment is a point: it meets the second only by lying on it.
    if (distanceToSegment(firstStart, secondStart, secondEnd) !== 0) {
      return null;
    }
    const secondFraction =
      secondLengthSquared === 0
        ? 0
        : clamp01(-(offsetX * secondX + offsetY * secondY) / secondLengthSquared);
    return { point: firstStart, firstFraction: 0, secondFraction };
  }
  const startFraction = (offsetX * firstX + offsetY * firstY) / firstLengthSquared;
  const endFraction =
    ((secondEnd.x - firstStart.x) * firstX + (secondEnd.y - firstStart.y) * firstY) /
    firstLengthSquared;
  const overlapFrom = Math.max(0, Math.min(startFraction, endFraction));
  const overlapTo = Math.min(1, Math.max(startFraction, endFraction));
  if (overlapFrom > overlapTo) {
    return null;
  }
  const point = {
    x: firstStart.x + firstX * overlapFrom,
    y: firstStart.y + firstY * overlapFrom,
  };
  const secondFraction =
    secondLengthSquared === 0
      ? 0
      : clamp01(
          ((point.x - secondStart.x) * secondX + (point.y - secondStart.y) * secondY) /
            secondLengthSquared,
        );
  return { point, firstFraction: overlapFrom, secondFraction };
}

/** Smallest distance between any point of one segment and any point of the other. */
export function distanceBetweenSegments(
  firstStart: Point,
  firstEnd: Point,
  secondStart: Point,
  secondEnd: Point,
): number {
  if (segmentIntersection(firstStart, firstEnd, secondStart, secondEnd) !== null) {
    return 0;
  }
  // Segments that do not cross are closest at an end of one of them.
  return Math.min(
    distanceToSegment(firstStart, secondStart, secondEnd),
    distanceToSegment(firstEnd, secondStart, secondEnd),
    distanceToSegment(secondStart, firstStart, firstEnd),
    distanceToSegment(secondEnd, firstStart, firstEnd),
  );
}

/**
 * The stretch of the segment `start`–`end` that lies inside the disc of `radius` around
 * `center` (its edge included), or `null` if the segment misses the disc.
 */
export function segmentCircleInterval(
  start: Point,
  end: Point,
  center: Point,
  radius: number,
): FractionInterval | null {
  if (!(radius >= 0)) {
    return null;
  }
  const deltaX = end.x - start.x;
  const deltaY = end.y - start.y;
  const offsetX = start.x - center.x;
  const offsetY = start.y - center.y;
  const quadratic = deltaX * deltaX + deltaY * deltaY;
  const constant = offsetX * offsetX + offsetY * offsetY - radius * radius;
  if (quadratic === 0) {
    return constant <= 0 ? { from: 0, to: 1 } : null;
  }
  const halfLinear = offsetX * deltaX + offsetY * deltaY;
  const discriminant = halfLinear * halfLinear - quadratic * constant;
  if (discriminant < 0) {
    return null;
  }
  const root = Math.sqrt(discriminant);
  const from = (-halfLinear - root) / quadratic;
  const to = (-halfLinear + root) / quadratic;
  if (to < 0 || from > 1) {
    return null;
  }
  return { from: Math.max(0, from), to: Math.min(1, to) };
}

/**
 * How many times the polygon whose vertices are given (the closing edge is implied) winds
 * around `point`: positive for clockwise on screen (y down), negative for counter-clockwise,
 * zero outside. Points exactly on an edge may fall either way.
 */
export function windingNumber(point: Point, polygon: readonly Point[]): number {
  let winding = 0;
  let previous = polygon[polygon.length - 1];
  for (const current of polygon) {
    if (previous !== undefined) {
      const side = cross(
        current.x - previous.x,
        current.y - previous.y,
        point.x - previous.x,
        point.y - previous.y,
      );
      if (previous.y <= point.y) {
        if (current.y > point.y && side > 0) {
          winding += 1;
        }
      } else if (current.y <= point.y && side < 0) {
        winding -= 1;
      }
    }
    previous = current;
  }
  return winding;
}

/**
 * True when `point` is inside the polygon. Uses the non-zero winding rule, so every region a
 * self-crossing lasso loops around counts as inside.
 */
export function isPointInPolygon(point: Point, polygon: readonly Point[]): boolean {
  return windingNumber(point, polygon) !== 0;
}
