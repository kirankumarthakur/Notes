import type { Point, StrokeSamples } from '@inkleaf/core';
import {
  distanceToPolyline,
  pointsBounds,
  polylineLength,
  resamplePolyline,
  samplePoints,
  signedDistanceToLine,
  signedPolygonArea,
} from '../geometry/polyline';

/** A clean shape that a hand-drawn trace was meant to be. All coordinates are page units. */
export type RecognizedShape =
  | { readonly kind: 'line'; readonly start: Point; readonly end: Point }
  | {
      readonly kind: 'arrow';
      readonly start: Point;
      /** The tip: where the head is. */
      readonly end: Point;
      /** Length of each of the two barbs of the head. */
      readonly headLength: number;
    }
  | {
      readonly kind: 'rectangle';
      readonly center: Point;
      /** Extent along the direction `angleRadians`. */
      readonly width: number;
      /** Extent across it. */
      readonly height: number;
      /** Rotation, clockwise on screen, in `(-π/4, π/4]`; exactly 0 when axis-aligned. */
      readonly angleRadians: number;
    }
  | {
      readonly kind: 'ellipse';
      readonly center: Point;
      /** Radius along the direction `angleRadians`. */
      readonly radiusX: number;
      /** Radius across it. */
      readonly radiusY: number;
      /** Rotation, clockwise on screen, in `(-π/4, π/4]`; exactly 0 when axis-aligned. */
      readonly angleRadians: number;
    }
  | { readonly kind: 'triangle'; readonly corners: readonly [Point, Point, Point] };

/** Options for {@link recognizeShape}. */
export interface ShapeRecognitionOptions {
  /**
   * The smallest shape worth snapping, in page units: the length of a line, or the larger side
   * of a closed shape's bounding box. Anything smaller is handwriting. Defaults to
   * {@link DEFAULT_MIN_SHAPE_SIZE}.
   */
  readonly minimumSize?: number;
  /**
   * How far the pen may have wandered while it was held still to ask for recognition, in page
   * units: the hold detector's radius divided by the zoom. The samples of that hold are not
   * part of the shape. Defaults to {@link DEFAULT_HOLD_RADIUS}.
   */
  readonly holdRadius?: number;
}

/** Larger than a handwritten letter at 100 % zoom, smaller than any deliberate diagram shape. */
export const DEFAULT_MIN_SHAPE_SIZE = 24;
/** The hold detector's default radius at 100 % zoom. */
export const DEFAULT_HOLD_RADIUS = 3;

/** Points a trace is resampled to before closed shapes are analysed. */
const RESAMPLE_COUNT = 64;
/** A line strays from its chord by less than this fraction of the chord's length. */
const LINE_MAX_DEVIATION = 0.04;
/** A line's path is at most this much longer than its chord: it does not double back. */
const LINE_MAX_LENGTH_RATIO = 1.2;
/** A trace is closed when its tail returns to within this fraction of its length of the start. */
const CLOSED_MAX_GAP = 0.08;
/** Only the last part of a trace is searched for the point where it closes. */
const CLOSING_TAIL_FRACTION = 0.75;

/** Turn angles are measured between chords spanning this many resampled points. */
const TURN_WINDOW = 3;
/** A turn sharper than this is a corner. A circle turns about 34° over the same window. */
const CORNER_MIN_TURN = (50 * Math.PI) / 180;
/** Two corners are at least this many resampled points apart. */
const CORNER_SEPARATION = 4;
/** Points this close to a corner are left out when a side's line is fitted. */
const CORNER_MARGIN = 2;
/** A polygon's sides are fitted from at least this many points each. */
const SIDE_MIN_POINTS = 3;
/** The trace strays from a fitted polygon by at most these fractions of its mean side. */
const POLYGON_MAX_DEVIATION = 0.06;
const POLYGON_MEAN_DEVIATION = 0.02;
/** No angle of a triangle is narrower than this. */
const TRIANGLE_MIN_ANGLE = (20 * Math.PI) / 180;
/** The angles of a rectangle are within this of a right angle. */
const RECTANGLE_ANGLE_TOLERANCE = (12 * Math.PI) / 180;
/** A rectangle or ellipse this close to upright is made exactly axis-aligned. */
const AXIS_SNAP_ANGLE = (8 * Math.PI) / 180;

/** The trace strays from a fitted ellipse by at most these fractions of its radius. */
const ELLIPSE_MAX_DEVIATION = 0.12;
const ELLIPSE_MEAN_DEVIATION = 0.04;
/** An ellipse flatter than this is not an ellipse anyone meant. */
const ELLIPSE_MIN_ASPECT = 0.2;
/** A flat ellipse turns sharply enough at its two tips for them to register as corners. */
const ELLIPSE_MAX_CORNERS = 2;
/** Radii this close to each other have no meaningful orientation. */
const CIRCLE_ASPECT_TOLERANCE = 0.08;
/** A closed trace goes once round its middle, to within this, … */
const LOOP_WINDING_TOLERANCE = 0.6;
/** …and no more than this fraction of its steps go backwards. */
const LOOP_MAX_BACKWARD_STEPS = 0.1;

/**
 * The trace is at the arrow's tip while its distance from the start is at least this fraction of
 * the farthest it gets.
 */
const TIP_NEARNESS = 0.97;
/** An arrow head, relative to the length of the shaft. */
const HEAD_MIN_PATH = 0.15;
const HEAD_MAX_PATH = 1.6;
const BARB_MIN_LENGTH = 0.08;
const BARB_MAX_LENGTH = 0.5;
/** The two barbs are within this ratio of each other in length. */
const BARB_MAX_LENGTH_RATIO = 2.5;
/** How far past the tip, along the shaft's direction, the head may stray. */
const HEAD_MAX_OVERSHOOT = 0.06;
/** A barb leans back from the tip at an angle to the shaft within these bounds. */
const BARB_MIN_ANGLE = (12 * Math.PI) / 180;
const BARB_MAX_ANGLE = (70 * Math.PI) / 180;

function distance(first: Point, second: Point): number {
  return Math.hypot(first.x - second.x, first.y - second.y);
}

function pointAt(points: readonly Point[], index: number): Point {
  const point = points[index];
  if (point === undefined) {
    throw new RangeError(`No point at index ${index}`);
  }
  return point;
}

/** A point of a closed loop by index, wrapping around. */
function loopPoint(points: readonly Point[], index: number): Point {
  const count = points.length;
  return pointAt(points, ((index % count) + count) % count);
}

function wrapAngle(angleRadians: number): number {
  let wrapped = angleRadians;
  while (wrapped > Math.PI) {
    wrapped -= 2 * Math.PI;
  }
  while (wrapped <= -Math.PI) {
    wrapped += 2 * Math.PI;
  }
  return wrapped;
}

/**
 * Removes the knot of samples a pen leaves while it is held still at the end of a stroke —
 * which is how recognition is asked for. The knot is everything after the trace last entered
 * the circle of `holdRadius` around its final point; the final point itself is kept.
 */
function trimHold(points: readonly Point[], holdRadius: number): Point[] {
  const last = pointAt(points, points.length - 1);
  let knotStart = points.length - 1;
  while (knotStart > 0 && distance(pointAt(points, knotStart - 1), last) <= holdRadius) {
    knotStart -= 1;
  }
  return [...points.slice(0, knotStart), last];
}

/**
 * Drops points closer than `minDistance` to the last one kept, so that tremor finer than the
 * shape does not count as path. The final point is always kept.
 */
function thinPoints(points: readonly Point[], minDistance: number): Point[] {
  const kept: Point[] = [];
  for (const point of points) {
    const previous = kept[kept.length - 1];
    if (previous === undefined || distance(point, previous) >= minDistance) {
      kept.push(point);
    }
  }
  const last = pointAt(points, points.length - 1);
  if (kept[kept.length - 1] !== last) {
    if (kept.length > 1) {
      kept.pop();
    }
    kept.push(last);
  }
  return kept;
}

function maxDeviationFromLine(points: readonly Point[], start: Point, end: Point): number {
  let deviation = 0;
  for (const point of points) {
    deviation = Math.max(deviation, Math.abs(signedDistanceToLine(point, start, end)));
  }
  return deviation;
}

/** True when `points` run from their first to their last without straying or doubling back. */
function isStraight(points: readonly Point[]): boolean {
  const start = pointAt(points, 0);
  const end = pointAt(points, points.length - 1);
  const chord = distance(start, end);
  if (chord === 0) {
    return false;
  }
  const resampled = resamplePolyline(points, RESAMPLE_COUNT);
  return (
    maxDeviationFromLine(points, start, end) <= LINE_MAX_DEVIATION * chord &&
    polylineLength(resampled) <= LINE_MAX_LENGTH_RATIO * chord
  );
}

function recognizeLine(points: readonly Point[], minimumSize: number): RecognizedShape | null {
  const start = pointAt(points, 0);
  const end = pointAt(points, points.length - 1);
  if (distance(start, end) < minimumSize || !isStraight(points)) {
    return null;
  }
  return { kind: 'line', start, end };
}

/**
 * An arrow is a straight shaft followed, without lifting, by a short head: back along one
 * barb, and across or back through the tip to the other.
 */
function recognizeArrow(points: readonly Point[], minimumSize: number): RecognizedShape | null {
  const start = pointAt(points, 0);
  // The barbs lean back, so nothing is farther from the start than the tip. A head drawn back
  // through the tip passes it twice, and tremor decides which pass is the farther: the tip is
  // the farthest point of the first visit, which ends once the trace has clearly turned back.
  let farthest = 0;
  for (const point of points) {
    farthest = Math.max(farthest, distance(point, start));
  }
  let tipIndex = 0;
  let shaftLength = 0;
  for (let index = 0; index < points.length; index += 1) {
    const fromStart = distance(pointAt(points, index), start);
    if (fromStart > shaftLength) {
      shaftLength = fromStart;
      tipIndex = index;
    } else if (shaftLength >= TIP_NEARNESS * farthest && fromStart < TIP_NEARNESS * farthest) {
      break;
    }
  }
  const shaft = points.slice(0, tipIndex + 1);
  const head = points.slice(tipIndex);
  if (shaftLength < minimumSize || shaft.length < 2 || head.length < 3 || !isStraight(shaft)) {
    return null;
  }
  const headPath = polylineLength(head);
  if (headPath < HEAD_MIN_PATH * shaftLength || headPath > HEAD_MAX_PATH * shaftLength) {
    return null;
  }

  const tip = pointAt(points, tipIndex);
  const alongX = (tip.x - start.x) / shaftLength;
  const alongY = (tip.y - start.y) / shaftLength;
  // The barb end on each side of the shaft is the head point farthest out on that side.
  let leftBarb: Point | null = null;
  let rightBarb: Point | null = null;
  let leftReach = 0;
  let rightReach = 0;
  for (const point of head) {
    const along = (point.x - tip.x) * alongX + (point.y - tip.y) * alongY;
    const across = (point.y - tip.y) * alongX - (point.x - tip.x) * alongY;
    if (
      along > HEAD_MAX_OVERSHOOT * shaftLength ||
      distance(point, tip) > BARB_MAX_LENGTH * shaftLength
    ) {
      return null;
    }
    if (across < leftReach) {
      leftReach = across;
      leftBarb = point;
    }
    if (across > rightReach) {
      rightReach = across;
      rightBarb = point;
    }
  }
  if (leftBarb === null || rightBarb === null) {
    return null;
  }
  const barbLengths: number[] = [];
  for (const barb of [leftBarb, rightBarb]) {
    const length = distance(barb, tip);
    const backward = -((barb.x - tip.x) * alongX + (barb.y - tip.y) * alongY);
    const sideways = Math.abs((barb.y - tip.y) * alongX - (barb.x - tip.x) * alongY);
    const lean = Math.atan2(sideways, backward);
    if (length < BARB_MIN_LENGTH * shaftLength || lean < BARB_MIN_ANGLE || lean > BARB_MAX_ANGLE) {
      return null;
    }
    barbLengths.push(length);
  }
  const shorter = Math.min(...barbLengths);
  const longer = Math.max(...barbLengths);
  if (longer > BARB_MAX_LENGTH_RATIO * shorter) {
    return null;
  }
  // The trace ends at the tip of a barb, not somewhere in the middle of the head.
  const last = pointAt(points, points.length - 1);
  if (Math.min(distance(last, leftBarb), distance(last, rightBarb)) > 0.5 * shorter) {
    return null;
  }
  return { kind: 'arrow', start, end: tip, headLength: (shorter + longer) / 2 };
}

/**
 * If the trace comes back to its start, the part of it that forms the loop (any overshoot past
 * the start trimmed off); otherwise `null`.
 */
function closedLoop(points: readonly Point[], length: number): Point[] | null {
  const start = pointAt(points, 0);
  let travelled = 0;
  let closingIndex = -1;
  let closingGap = Number.POSITIVE_INFINITY;
  for (let index = 1; index < points.length; index += 1) {
    travelled += distance(pointAt(points, index), pointAt(points, index - 1));
    const gap = distance(pointAt(points, index), start);
    if (travelled >= CLOSING_TAIL_FRACTION * length && gap < closingGap) {
      closingGap = gap;
      closingIndex = index;
    }
  }
  if (closingIndex < 0 || closingGap > CLOSED_MAX_GAP * length) {
    return null;
  }
  return points.slice(0, closingIndex + 1);
}

/** True when the loop goes once round its centroid without turning back on itself. */
function isSimpleLoop(loop: readonly Point[], center: Point): boolean {
  let total = 0;
  let forward = 0;
  let backward = 0;
  let previousAngle = Math.atan2(
    loopPoint(loop, -1).y - center.y,
    loopPoint(loop, -1).x - center.x,
  );
  for (const point of loop) {
    const angle = Math.atan2(point.y - center.y, point.x - center.x);
    const step = wrapAngle(angle - previousAngle);
    total += step;
    if (step >= 0) {
      forward += 1;
    } else {
      backward += 1;
    }
    previousAngle = angle;
  }
  const against = total >= 0 ? backward : forward;
  return (
    Math.abs(Math.abs(total) - 2 * Math.PI) <= LOOP_WINDING_TOLERANCE &&
    against <= LOOP_MAX_BACKWARD_STEPS * loop.length
  );
}

function centroidOf(points: readonly Point[]): Point {
  let sumX = 0;
  let sumY = 0;
  for (const point of points) {
    sumX += point.x;
    sumY += point.y;
  }
  return { x: sumX / points.length, y: sumY / points.length };
}

/** The signed turn of the loop at each point, between the chords before and after it. */
function turnAngles(loop: readonly Point[]): number[] {
  return loop.map((point, index) => {
    const before = loopPoint(loop, index - TURN_WINDOW);
    const after = loopPoint(loop, index + TURN_WINDOW);
    const inX = point.x - before.x;
    const inY = point.y - before.y;
    const outX = after.x - point.x;
    const outY = after.y - point.y;
    return Math.atan2(inX * outY - inY * outX, inX * outX + inY * outY);
  });
}

/** Indices of the loop's corners: the local peaks of the turn angle, in order. */
function findCorners(turns: readonly number[]): number[] {
  const count = turns.length;
  const corners: number[] = [];
  turns.forEach((turn, index) => {
    const sharpness = Math.abs(turn);
    if (sharpness < CORNER_MIN_TURN) {
      return;
    }
    for (let offset = 1; offset <= CORNER_SEPARATION; offset += 1) {
      const earlier = Math.abs(turns[(index - offset + count) % count] ?? 0);
      const later = Math.abs(turns[(index + offset) % count] ?? 0);
      // Of two equally sharp neighbours the earlier one is the corner.
      if (earlier >= sharpness || later > sharpness) {
        return;
      }
    }
    corners.push(index);
  });
  return corners;
}

interface FittedLine {
  readonly point: Point;
  readonly directionX: number;
  readonly directionY: number;
}

/** The line through the points' centroid along their direction of greatest spread. */
function fitLine(points: readonly Point[]): FittedLine {
  const center = centroidOf(points);
  let spreadXX = 0;
  let spreadXY = 0;
  let spreadYY = 0;
  for (const point of points) {
    const offsetX = point.x - center.x;
    const offsetY = point.y - center.y;
    spreadXX += offsetX * offsetX;
    spreadXY += offsetX * offsetY;
    spreadYY += offsetY * offsetY;
  }
  const angle = 0.5 * Math.atan2(2 * spreadXY, spreadXX - spreadYY);
  return { point: center, directionX: Math.cos(angle), directionY: Math.sin(angle) };
}

function intersectLines(first: FittedLine, second: FittedLine): Point | null {
  const denominator = first.directionX * second.directionY - first.directionY * second.directionX;
  // Sides that meet at less than about 6° do not make a corner.
  if (Math.abs(denominator) < 0.1) {
    return null;
  }
  const offsetX = second.point.x - first.point.x;
  const offsetY = second.point.y - first.point.y;
  const along = (offsetX * second.directionY - offsetY * second.directionX) / denominator;
  return {
    x: first.point.x + first.directionX * along,
    y: first.point.y + first.directionY * along,
  };
}

function isCloseToOutline(
  loop: readonly Point[],
  vertices: readonly Point[],
  meanSide: number,
): boolean {
  const outline = [...vertices, pointAt(vertices, 0)];
  let total = 0;
  for (const point of loop) {
    const deviation = distanceToPolyline(point, outline);
    if (deviation > POLYGON_MAX_DEVIATION * meanSide) {
      return false;
    }
    total += deviation;
  }
  return total / loop.length <= POLYGON_MEAN_DEVIATION * meanSide;
}

/** The interior angle of a polygon at `vertex`, between its two neighbours. */
function interiorAngle(previous: Point, vertex: Point, next: Point): number {
  const firstX = previous.x - vertex.x;
  const firstY = previous.y - vertex.y;
  const secondX = next.x - vertex.x;
  const secondY = next.y - vertex.y;
  return Math.abs(
    Math.atan2(firstX * secondY - firstY * secondX, firstX * secondX + firstY * secondY),
  );
}

/**
 * The polygon whose corners are at the given loop indices: each side is a line fitted to the
 * trace between two corners and each vertex is where two sides meet, so a rounded or
 * overshot corner does not pull the vertex in. `null` if the trace is not that polygon.
 */
function fitPolygon(loop: readonly Point[], corners: readonly number[]): Point[] | null {
  const count = loop.length;
  const sides: FittedLine[] = [];
  for (let side = 0; side < corners.length; side += 1) {
    const from = corners[side] ?? 0;
    const to = corners[(side + 1) % corners.length] ?? 0;
    const span = (to - from + count) % count;
    const sidePoints: Point[] = [];
    for (let offset = CORNER_MARGIN; offset <= span - CORNER_MARGIN; offset += 1) {
      sidePoints.push(loopPoint(loop, from + offset));
    }
    if (sidePoints.length < SIDE_MIN_POINTS) {
      return null;
    }
    sides.push(fitLine(sidePoints));
  }
  const vertices: Point[] = [];
  for (let index = 0; index < sides.length; index += 1) {
    // Vertex `index` is at corner `index`: where the side arriving meets the side leaving.
    const arriving = sides[(index - 1 + sides.length) % sides.length];
    const leaving = sides[index];
    if (arriving === undefined || leaving === undefined) {
      return null;
    }
    const vertex = intersectLines(arriving, leaving);
    if (vertex === null) {
      return null;
    }
    vertices.push(vertex);
  }
  const perimeter = polylineLength([...vertices, pointAt(vertices, 0)]);
  const meanSide = perimeter / vertices.length;
  // A vertex far from the corner it was fitted for means the sides do not belong together.
  for (let index = 0; index < vertices.length; index += 1) {
    const corner = loopPoint(loop, corners[index] ?? 0);
    if (distance(pointAt(vertices, index), corner) > 0.25 * meanSide) {
      return null;
    }
  }
  return isCloseToOutline(loop, vertices, meanSide) ? vertices : null;
}

/** Brings an angle that is only meaningful modulo a quarter turn into `(-π/4, π/4]`. */
function quarterTurnAngle(angleRadians: number): number {
  const quarter = Math.PI / 2;
  let angle = angleRadians - quarter * Math.round(angleRadians / quarter);
  if (angle <= -Math.PI / 4) {
    angle += quarter;
  }
  return angle;
}

function recognizeTriangle(vertices: readonly Point[]): RecognizedShape | null {
  const [first, second, third] = vertices;
  if (first === undefined || second === undefined || third === undefined) {
    return null;
  }
  const angles = [
    interiorAngle(third, first, second),
    interiorAngle(first, second, third),
    interiorAngle(second, third, first),
  ];
  if (Math.min(...angles) < TRIANGLE_MIN_ANGLE) {
    return null;
  }
  return { kind: 'triangle', corners: [first, second, third] };
}

function rectangleCorners(
  center: Point,
  width: number,
  height: number,
  angleRadians: number,
): Point[] {
  const cos = Math.cos(angleRadians);
  const sin = Math.sin(angleRadians);
  return [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([signX = 0, signY = 0]) => ({
    x: center.x + (signX * width * cos - signY * height * sin) / 2,
    y: center.y + (signX * width * sin + signY * height * cos) / 2,
  }));
}

function recognizeRectangle(
  loop: readonly Point[],
  vertices: readonly Point[],
): RecognizedShape | null {
  for (let index = 0; index < 4; index += 1) {
    const angle = interiorAngle(
      loopPoint(vertices, index - 1),
      loopPoint(vertices, index),
      loopPoint(vertices, index + 1),
    );
    if (Math.abs(angle - Math.PI / 2) > RECTANGLE_ANGLE_TOLERANCE) {
      return null;
    }
  }
  // The orientation all four sides agree on best: directions are averaged modulo a quarter
  // turn, weighted by length, by averaging unit vectors at four times the angle.
  let sumCos = 0;
  let sumSin = 0;
  for (let index = 0; index < 4; index += 1) {
    const from = loopPoint(vertices, index);
    const to = loopPoint(vertices, index + 1);
    const length = distance(from, to);
    const direction = Math.atan2(to.y - from.y, to.x - from.x);
    sumCos += length * Math.cos(4 * direction);
    sumSin += length * Math.sin(4 * direction);
  }
  const fittedAngle = quarterTurnAngle(Math.atan2(sumSin, sumCos) / 4);
  const cos = Math.cos(fittedAngle);
  const sin = Math.sin(fittedAngle);
  // Each side lies along one of the two axes; opposite sides are averaged.
  let width = 0;
  let height = 0;
  for (let index = 0; index < 4; index += 1) {
    const from = loopPoint(vertices, index);
    const to = loopPoint(vertices, index + 1);
    const along = Math.abs((to.x - from.x) * cos + (to.y - from.y) * sin);
    const across = Math.abs((to.y - from.y) * cos - (to.x - from.x) * sin);
    if (along >= across) {
      width += along / 2;
    } else {
      height += across / 2;
    }
  }
  if (width === 0 || height === 0) {
    return null;
  }
  const center = centroidOf(vertices);
  const squared = rectangleCorners(center, width, height, fittedAngle);
  if (!isCloseToOutline(loop, squared, (width + height) / 2)) {
    return null;
  }
  const angleRadians = Math.abs(fittedAngle) <= AXIS_SNAP_ANGLE ? 0 : fittedAngle;
  return { kind: 'rectangle', center, width, height, angleRadians };
}

interface EllipseFit {
  readonly radiusX: number;
  readonly radiusY: number;
}

/**
 * The radii, along and across `angleRadians`, of the ellipse about `center` that best fits the
 * loop in the least-squares sense, or `null` if the loop is not an ellipse about that centre.
 */
function fitEllipseRadii(
  loop: readonly Point[],
  center: Point,
  angleRadians: number,
): EllipseFit | null {
  const cos = Math.cos(angleRadians);
  const sin = Math.sin(angleRadians);
  const local = loop.map((point) => ({
    x: (point.x - center.x) * cos + (point.y - center.y) * sin,
    y: (point.y - center.y) * cos - (point.x - center.x) * sin,
  }));
  // Minimise Σ (p·x² + q·y² − 1)² for p = 1/radiusX², q = 1/radiusY².
  let sumX4 = 0;
  let sumX2Y2 = 0;
  let sumY4 = 0;
  let sumX2 = 0;
  let sumY2 = 0;
  for (const point of local) {
    const squareX = point.x * point.x;
    const squareY = point.y * point.y;
    sumX4 += squareX * squareX;
    sumX2Y2 += squareX * squareY;
    sumY4 += squareY * squareY;
    sumX2 += squareX;
    sumY2 += squareY;
  }
  const determinant = sumX4 * sumY4 - sumX2Y2 * sumX2Y2;
  if (determinant <= 0) {
    return null;
  }
  const inverseSquareX = (sumX2 * sumY4 - sumY2 * sumX2Y2) / determinant;
  const inverseSquareY = (sumY2 * sumX4 - sumX2 * sumX2Y2) / determinant;
  if (!(inverseSquareX > 0) || !(inverseSquareY > 0)) {
    return null;
  }
  const radiusX = 1 / Math.sqrt(inverseSquareX);
  const radiusY = 1 / Math.sqrt(inverseSquareY);

  let total = 0;
  for (const point of local) {
    const deviation = Math.abs(Math.hypot(point.x / radiusX, point.y / radiusY) - 1);
    if (deviation > ELLIPSE_MAX_DEVIATION) {
      return null;
    }
    total += deviation;
  }
  return total / local.length <= ELLIPSE_MEAN_DEVIATION ? { radiusX, radiusY } : null;
}

function recognizeEllipse(loop: readonly Point[], center: Point): RecognizedShape | null {
  let spreadXX = 0;
  let spreadXY = 0;
  let spreadYY = 0;
  for (const point of loop) {
    const offsetX = point.x - center.x;
    const offsetY = point.y - center.y;
    spreadXX += offsetX * offsetX;
    spreadXY += offsetX * offsetY;
    spreadYY += offsetY * offsetY;
  }
  const principalAngle = quarterTurnAngle(0.5 * Math.atan2(2 * spreadXY, spreadXX - spreadYY));
  const fitted = fitEllipseRadii(loop, center, principalAngle);
  if (fitted === null) {
    return null;
  }
  const smaller = Math.min(fitted.radiusX, fitted.radiusY);
  const larger = Math.max(fitted.radiusX, fitted.radiusY);
  if (smaller < ELLIPSE_MIN_ASPECT * larger) {
    return null;
  }
  const isRound = larger - smaller <= CIRCLE_ASPECT_TOLERANCE * larger;
  if (!isRound && Math.abs(principalAngle) > AXIS_SNAP_ANGLE) {
    return {
      kind: 'ellipse',
      center,
      radiusX: fitted.radiusX,
      radiusY: fitted.radiusY,
      angleRadians: principalAngle,
    };
  }
  // Too round to have an orientation: measure the radii along the page's axes instead. An
  // ellipse that is merely close to upright keeps its radii and loses its tilt.
  const upright = isRound ? (fitEllipseRadii(loop, center, 0) ?? fitted) : fitted;
  return {
    kind: 'ellipse',
    center,
    radiusX: upright.radiusX,
    radiusY: upright.radiusY,
    angleRadians: 0,
  };
}

function recognizeClosedShape(loopPoints: readonly Point[]): RecognizedShape | null {
  // Resample round the whole loop, closing segment included; the repeated first point is dropped.
  const loop = resamplePolyline([...loopPoints, pointAt(loopPoints, 0)], RESAMPLE_COUNT + 1).slice(
    0,
    RESAMPLE_COUNT,
  );
  const center = centroidOf(loop);
  if (!isSimpleLoop(loop, center)) {
    return null;
  }
  const turns = turnAngles(loop);
  const corners = findCorners(turns);
  const direction = Math.sign(signedPolygonArea(loop));
  const isConvex = corners.every((corner) => Math.sign(turns[corner] ?? 0) === direction);
  if (isConvex && (corners.length === 3 || corners.length === 4)) {
    const vertices = fitPolygon(loop, corners);
    if (vertices !== null) {
      // A trace that is this polygon is not an ellipse, whatever becomes of the polygon.
      return corners.length === 3
        ? recognizeTriangle(vertices)
        : recognizeRectangle(loop, vertices);
    }
  }
  // An ellipse has no corners beyond, at most, its two tips; a trace with more is some other
  // polygon, and rounding that off would be a wrong snap.
  return corners.length <= ELLIPSE_MAX_CORNERS ? recognizeEllipse(loop, center) : null;
}

/**
 * Recognises the shape a hand-drawn trace was meant to be: a line, an arrow, a rectangle, an
 * ellipse or a triangle. Pure; only the positions of the samples are used.
 *
 * It is deliberately conservative. A trace that is not clearly one of the shapes — handwriting,
 * a scribble, an open curve, anything small — yields `null`, because replacing what someone
 * drew with the wrong shape is worse than leaving it alone.
 */
export function recognizeShape(
  samples: StrokeSamples,
  options: ShapeRecognitionOptions = {},
): RecognizedShape | null {
  const minimumSize = options.minimumSize ?? DEFAULT_MIN_SHAPE_SIZE;
  const raw = samplePoints(samples).filter(
    (point) => Number.isFinite(point.x) && Number.isFinite(point.y),
  );
  const rawBounds = pointsBounds(raw);
  if (raw.length < 2 || Math.max(rawBounds.width, rawBounds.height) < minimumSize) {
    return null;
  }
  const diagonal = Math.hypot(rawBounds.width, rawBounds.height);
  const holdRadius = Math.max(0, options.holdRadius ?? DEFAULT_HOLD_RADIUS);
  const points = thinPoints(trimHold(raw, holdRadius), 0.01 * diagonal);
  if (points.length < 2) {
    return null;
  }
  const length = polylineLength(points);

  const loop = closedLoop(points, length);
  if (loop === null) {
    return recognizeLine(points, minimumSize) ?? recognizeArrow(points, minimumSize);
  }
  if (loop.length < 3) {
    return null;
  }
  return recognizeClosedShape(loop);
}
