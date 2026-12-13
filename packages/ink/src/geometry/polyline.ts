import type { Point, Rect, StrokeSamples } from '@inkleaf/core';
import { EMPTY_RECT } from '@inkleaf/core';

/** Where a point falls on a segment. */
export interface SegmentProjection {
  /** The closest point of the segment. */
  readonly point: Point;
  /** Its position along the segment: 0 at `start`, 1 at `end`. */
  readonly fraction: number;
  /** Distance from the query point to {@link point}. */
  readonly distance: number;
}

/**
 * The point of the segment `start`–`end` closest to `point`. A zero-length segment is a point.
 */
export function projectOntoSegment(point: Point, start: Point, end: Point): SegmentProjection {
  const deltaX = end.x - start.x;
  const deltaY = end.y - start.y;
  const lengthSquared = deltaX * deltaX + deltaY * deltaY;
  const fraction =
    lengthSquared === 0
      ? 0
      : Math.min(
          1,
          Math.max(
            0,
            ((point.x - start.x) * deltaX + (point.y - start.y) * deltaY) / lengthSquared,
          ),
        );
  const closest = { x: start.x + deltaX * fraction, y: start.y + deltaY * fraction };
  return {
    point: closest,
    fraction,
    distance: Math.hypot(point.x - closest.x, point.y - closest.y),
  };
}

/** Distance from `point` to the nearest point of the segment `start`–`end`. */
export function distanceToSegment(point: Point, start: Point, end: Point): number {
  return projectOntoSegment(point, start, end).distance;
}

/**
 * Distance from `point` to the infinite line through `start` and `end`, positive on the right
 * of the direction of travel on screen (y down). For a zero-length line, the distance to
 * `start`.
 */
export function signedDistanceToLine(point: Point, start: Point, end: Point): number {
  const deltaX = end.x - start.x;
  const deltaY = end.y - start.y;
  const length = Math.hypot(deltaX, deltaY);
  if (length === 0) {
    return Math.hypot(point.x - start.x, point.y - start.y);
  }
  return (deltaX * (point.y - start.y) - deltaY * (point.x - start.x)) / length;
}

/** Total length of an open polyline; 0 for fewer than two points. */
export function polylineLength(points: readonly Point[]): number {
  let length = 0;
  let previous = points[0];
  for (const point of points) {
    if (previous !== undefined) {
      length += Math.hypot(point.x - previous.x, point.y - previous.y);
    }
    previous = point;
  }
  return length;
}

/** Distance from `point` to the nearest point of an open polyline; `Infinity` if it is empty. */
export function distanceToPolyline(point: Point, points: readonly Point[]): number {
  const first = points[0];
  if (first === undefined) {
    return Number.POSITIVE_INFINITY;
  }
  let nearest = Math.hypot(point.x - first.x, point.y - first.y);
  let previous = first;
  for (const current of points) {
    nearest = Math.min(nearest, distanceToSegment(point, previous, current));
    previous = current;
  }
  return nearest;
}

/**
 * `count` points evenly spaced by arc length along a polyline, the first and last being its
 * ends. A polyline of no length yields `count` copies of its first point.
 *
 * @throws RangeError if `points` is empty or `count` is less than 2.
 */
export function resamplePolyline(points: readonly Point[], count: number): Point[] {
  const first = points[0];
  const last = points[points.length - 1];
  if (first === undefined || last === undefined) {
    throw new RangeError('Cannot resample an empty polyline');
  }
  if (!Number.isInteger(count) || count < 2) {
    throw new RangeError('A resampled polyline needs at least two points');
  }
  const totalLength = polylineLength(points);
  if (totalLength === 0) {
    return Array.from({ length: count }, () => first);
  }
  const spacing = totalLength / (count - 1);
  const resampled: Point[] = [first];
  let travelled = 0;
  let previous = first;
  for (const current of points) {
    const segmentLength = Math.hypot(current.x - previous.x, current.y - previous.y);
    while (
      resampled.length < count - 1 &&
      travelled + segmentLength >= spacing * resampled.length
    ) {
      const fraction = (spacing * resampled.length - travelled) / segmentLength;
      resampled.push({
        x: previous.x + (current.x - previous.x) * fraction,
        y: previous.y + (current.y - previous.y) * fraction,
      });
    }
    travelled += segmentLength;
    previous = current;
  }
  // Rounding can leave the walk one point short of the end; the end itself is always exact.
  while (resampled.length < count - 1) {
    resampled.push(last);
  }
  resampled.push(last);
  return resampled;
}

/** Bounding box of a set of points; {@link EMPTY_RECT} if there are none. */
export function pointsBounds(points: readonly Point[]): Rect {
  if (points.length === 0) {
    return EMPTY_RECT;
  }
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const point of points) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/**
 * Area enclosed by a polygon given as its vertices (the closing edge is implied): positive when
 * the vertices run clockwise on screen (y down), negative when counter-clockwise.
 */
export function signedPolygonArea(polygon: readonly Point[]): number {
  let doubled = 0;
  let previous = polygon[polygon.length - 1];
  for (const point of polygon) {
    if (previous !== undefined) {
      doubled += previous.x * point.y - point.x * previous.y;
    }
    previous = point;
  }
  return doubled / 2;
}

/** The positions of a stroke's samples as points. */
export function samplePoints(samples: StrokeSamples): Point[] {
  const points: Point[] = [];
  for (let index = 0; index < samples.count; index += 1) {
    points.push({
      x: samples.positions[index * 2] ?? 0,
      y: samples.positions[index * 2 + 1] ?? 0,
    });
  }
  return points;
}
