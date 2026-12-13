import type { Point, StrokeSamplePoint, StrokeSamples } from '@inkleaf/core';
import { strokeSamplesFromPoints } from '@inkleaf/core';
import { PEN_NOMINAL_PRESSURE } from '../geometry/brush';
import type { RecognizedShape } from './shape-recognizer';

/** Options for {@link buildShapeSamples}. */
export interface ShapeBuildOptions {
  /**
   * The pressure given to every sample, `0…1`. Defaults to {@link PEN_NOMINAL_PRESSURE}, at
   * which a pen draws exactly its nominal width.
   */
  readonly pressure?: number;
  /**
   * The greatest distance between consecutive samples along straight edges, in page units.
   * Defaults to {@link DEFAULT_SHAPE_SAMPLE_SPACING}.
   */
  readonly spacing?: number;
}

/**
 * Close enough that erasing, hit-testing and lasso selection — all of which work sample by
 * sample — behave on a clean shape as they do on a drawn one.
 */
export const DEFAULT_SHAPE_SAMPLE_SPACING = 4;

/** Angle between each barb of an arrow head and its shaft. */
const ARROW_HEAD_ANGLE = (28 * Math.PI) / 180;
/** A barb is never longer than this fraction of the shaft. */
const ARROW_HEAD_MAX_FRACTION = 0.5;
/** An ellipse is drawn with chords that leave its true outline by at most this, in page units. */
const ELLIPSE_CHORD_TOLERANCE = 0.02;
const ELLIPSE_MIN_STEPS = 24;
const ELLIPSE_MAX_STEPS = 720;

/**
 * Appends the straight edge from the last point of `path` to `to`, subdivided so that no two
 * samples are more than `spacing` apart. `to` itself is appended exactly.
 */
function appendEdge(path: Point[], to: Point, spacing: number): void {
  const from = path[path.length - 1];
  if (from === undefined) {
    path.push(to);
    return;
  }
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  const stepCount = Math.max(1, Math.ceil(length / spacing));
  for (let step = 1; step < stepCount; step += 1) {
    const fraction = step / stepCount;
    path.push({ x: from.x + (to.x - from.x) * fraction, y: from.y + (to.y - from.y) * fraction });
  }
  path.push(to);
}

function polylinePath(vertices: readonly Point[], spacing: number): Point[] {
  const path: Point[] = [];
  for (const vertex of vertices) {
    appendEdge(path, vertex, spacing);
  }
  return path;
}

function arrowPath(start: Point, tip: Point, headLength: number, spacing: number): Point[] {
  const shaftLength = Math.hypot(tip.x - start.x, tip.y - start.y);
  if (shaftLength === 0) {
    return [start];
  }
  const barbLength = Math.min(Math.max(0, headLength), ARROW_HEAD_MAX_FRACTION * shaftLength);
  // Unit vector from the tip back along the shaft; each barb is it turned by the head angle.
  const backX = (start.x - tip.x) / shaftLength;
  const backY = (start.y - tip.y) / shaftLength;
  const cos = Math.cos(ARROW_HEAD_ANGLE);
  const sin = Math.sin(ARROW_HEAD_ANGLE);
  const firstBarb = {
    x: tip.x + barbLength * (backX * cos - backY * sin),
    y: tip.y + barbLength * (backX * sin + backY * cos),
  };
  const secondBarb = {
    x: tip.x + barbLength * (backX * cos + backY * sin),
    y: tip.y + barbLength * (backY * cos - backX * sin),
  };
  // One stroke, as it was drawn: along the shaft, out one barb, back through the tip, out the
  // other. Retracing is invisible because a stroke is filled once.
  return polylinePath([start, tip, firstBarb, tip, secondBarb], spacing);
}

function rectanglePath(
  center: Point,
  width: number,
  height: number,
  angleRadians: number,
  spacing: number,
): Point[] {
  const cos = Math.cos(angleRadians);
  const sin = Math.sin(angleRadians);
  const corner = (signX: number, signY: number): Point => ({
    x: center.x + (signX * width * cos - signY * height * sin) / 2,
    y: center.y + (signX * width * sin + signY * height * cos) / 2,
  });
  const first = corner(-1, -1);
  return polylinePath([first, corner(1, -1), corner(1, 1), corner(-1, 1), first], spacing);
}

function ellipsePath(
  center: Point,
  radiusX: number,
  radiusY: number,
  angleRadians: number,
): Point[] {
  const largerRadius = Math.max(radiusX, radiusY);
  const stepAngle =
    largerRadius > ELLIPSE_CHORD_TOLERANCE
      ? 2 * Math.acos(1 - ELLIPSE_CHORD_TOLERANCE / largerRadius)
      : Math.PI;
  const stepCount = Math.min(
    ELLIPSE_MAX_STEPS,
    Math.max(ELLIPSE_MIN_STEPS, Math.ceil((2 * Math.PI) / stepAngle)),
  );
  const cos = Math.cos(angleRadians);
  const sin = Math.sin(angleRadians);
  const path: Point[] = [];
  for (let step = 0; step < stepCount; step += 1) {
    const parameter = (2 * Math.PI * step) / stepCount;
    const localX = radiusX * Math.cos(parameter);
    const localY = radiusY * Math.sin(parameter);
    path.push({
      x: center.x + localX * cos - localY * sin,
      y: center.y + localX * sin + localY * cos,
    });
  }
  const first = path[0];
  if (first !== undefined) {
    path.push(first);
  }
  return path;
}

function shapePath(shape: RecognizedShape, spacing: number): Point[] {
  switch (shape.kind) {
    case 'line':
      return polylinePath([shape.start, shape.end], spacing);
    case 'arrow':
      return arrowPath(shape.start, shape.end, shape.headLength, spacing);
    case 'rectangle':
      return rectanglePath(shape.center, shape.width, shape.height, shape.angleRadians, spacing);
    case 'ellipse':
      return ellipsePath(shape.center, shape.radiusX, shape.radiusY, shape.angleRadians);
    case 'triangle': {
      const [first, second, third] = shape.corners;
      return polylinePath([first, second, third, first], spacing);
    }
  }
}

/**
 * The clean samples of a recognised shape, ready to replace the stroke it was recognised from.
 *
 * Every sample carries the same pressure, so the line has one width from end to end: a stroke
 * with a pressure channel is never tapered. A closed shape ends on exactly the sample it
 * starts on, so the capsule union closes without a notch. No times are recorded: the shape was
 * not drawn.
 *
 * @throws RangeError if `spacing` is not a positive number.
 */
export function buildShapeSamples(
  shape: RecognizedShape,
  options: ShapeBuildOptions = {},
): StrokeSamples {
  const spacing = options.spacing ?? DEFAULT_SHAPE_SAMPLE_SPACING;
  if (!(spacing > 0) || !Number.isFinite(spacing)) {
    throw new RangeError('spacing must be positive and finite');
  }
  const pressure = Math.min(1, Math.max(0, options.pressure ?? PEN_NOMINAL_PRESSURE));
  const points: StrokeSamplePoint[] = shapePath(shape, spacing).map((point) => ({
    x: point.x,
    y: point.y,
    pressure,
  }));
  return strokeSamplesFromPoints(points);
}
