import type { CutInterval, Point, Stroke, StrokeSamples } from '@inkleaf/core';
import {
  affineScaleFactor,
  applyAffine,
  invertAffine,
  isSimilarityAffine,
  normalizeCuts,
  visibleIntervals,
} from '@inkleaf/core';
import { brushHalfWidths } from './brush';
import { distanceToPolyline } from './polyline';
import { strokeGeometry } from './stroke-shape';

/** A stretch of one stroke segment, as fractions of it. */
interface Span {
  from: number;
  to: number;
}

function clipToUnit(from: number, to: number): Span | null {
  const clippedFrom = Math.max(0, from);
  const clippedTo = Math.min(1, to);
  return clippedFrom <= clippedTo ? { from: clippedFrom, to: clippedTo } : null;
}

/**
 * Where on `[0, 1]` the polynomial `quadratic·t² + 2·halfLinear·t + constant` is not positive,
 * as up to two spans.
 */
function quadraticNotPositive(quadratic: number, halfLinear: number, constant: number): Span[] {
  if (quadratic === 0) {
    if (halfLinear === 0) {
      return constant <= 0 ? [{ from: 0, to: 1 }] : [];
    }
    const root = -constant / (2 * halfLinear);
    const span = halfLinear > 0 ? clipToUnit(Number.NEGATIVE_INFINITY, root) : clipToUnit(root, 1);
    return span === null ? [] : [span];
  }
  const discriminant = halfLinear * halfLinear - quadratic * constant;
  if (discriminant < 0) {
    return quadratic > 0 ? [] : [{ from: 0, to: 1 }];
  }
  const root = Math.sqrt(discriminant);
  const firstRoot = (-halfLinear - root) / quadratic;
  const secondRoot = (-halfLinear + root) / quadratic;
  const smaller = Math.min(firstRoot, secondRoot);
  const larger = Math.max(firstRoot, secondRoot);
  const spans =
    quadratic > 0
      ? [clipToUnit(smaller, larger)]
      : // The parabola opens downwards: not positive outside its roots.
        [
          clipToUnit(Number.NEGATIVE_INFINITY, smaller),
          clipToUnit(larger, Number.POSITIVE_INFINITY),
        ];
  return spans.filter((span): span is Span => span !== null);
}

/**
 * Narrows `span` to where `offset + slope·t ≤ 0`. Returns false if nothing is left.
 */
function narrowToNotPositive(span: Span, offset: number, slope: number): boolean {
  if (slope === 0) {
    return offset <= 0;
  }
  const root = -offset / slope;
  if (slope > 0) {
    span.to = Math.min(span.to, root);
  } else {
    span.from = Math.max(span.from, root);
  }
  return span.from <= span.to;
}

/**
 * The parts of one stroke segment whose brush disc reaches the eraser: every `t` in `[0, 1]`
 * with `distance(centre(t), eraser segment) ≤ eraserRadius + halfWidth(t)`, where centre and
 * half-width run linearly from the segment's start to its end.
 *
 * A point is within reach of a segment when it is within reach of either end, or beside the
 * segment and within reach of its line; each of the three is a quadratic or linear condition
 * in `t`, solved exactly.
 */
function segmentEraseSpans(
  startX: number,
  startY: number,
  startRadius: number,
  endX: number,
  endY: number,
  endRadius: number,
  eraserStart: Point,
  eraserEnd: Point,
  eraserRadius: number,
): Span[] {
  const deltaX = endX - startX;
  const deltaY = endY - startY;
  const deltaReach = endRadius - startRadius;
  const startReach = eraserRadius + startRadius;
  const quadratic = deltaX * deltaX + deltaY * deltaY - deltaReach * deltaReach;

  const spans: Span[] = [];
  const eraserDeltaX = eraserEnd.x - eraserStart.x;
  const eraserDeltaY = eraserEnd.y - eraserStart.y;
  const eraserLength = Math.hypot(eraserDeltaX, eraserDeltaY);
  for (const end of eraserLength === 0 ? [eraserStart] : [eraserStart, eraserEnd]) {
    const offsetX = startX - end.x;
    const offsetY = startY - end.y;
    spans.push(
      ...quadraticNotPositive(
        quadratic,
        offsetX * deltaX + offsetY * deltaY - startReach * deltaReach,
        offsetX * offsetX + offsetY * offsetY - startReach * startReach,
      ),
    );
  }
  if (eraserLength > 0) {
    const alongX = eraserDeltaX / eraserLength;
    const alongY = eraserDeltaY / eraserLength;
    const offsetX = startX - eraserStart.x;
    const offsetY = startY - eraserStart.y;
    // Position along the eraser segment, and signed distance from its line, both linear in t.
    const along = offsetX * alongX + offsetY * alongY;
    const alongSlope = deltaX * alongX + deltaY * alongY;
    const across = offsetY * alongX - offsetX * alongY;
    const acrossSlope = deltaY * alongX - deltaX * alongY;
    const span: Span = { from: 0, to: 1 };
    if (
      narrowToNotPositive(span, -along, -alongSlope) &&
      narrowToNotPositive(span, along - eraserLength, alongSlope) &&
      narrowToNotPositive(span, across - startReach, acrossSlope - deltaReach) &&
      narrowToNotPositive(span, -across - startReach, -acrossSlope - deltaReach)
    ) {
      spans.push(span);
    }
  }
  return spans;
}

function radiusAt(halfWidths: Float32Array, index: number): number {
  const radius = halfWidths[index] ?? 0;
  return Number.isFinite(radius) && radius > 0 ? radius : 0;
}

/**
 * The stretches of a trace that an eraser removes, in sample-parameter space, with the trace,
 * its half-widths, the eraser path and the eraser radius all in one coordinate space.
 *
 * A parameter is erased when the brush disc there touches the eraser — the disc of
 * `eraserRadius` swept along `eraserPath`. Since every part of what is left visible lies inside
 * the brush disc of a parameter that was kept, no ink remains anywhere the eraser passed; and
 * ink further from the eraser than twice the stroke's widest half-width is never affected.
 *
 * The result is unsorted and may overlap; pass it through `normalizeCuts`. A path of one point
 * is a tap. A trace of one sample is erased whole, as `[0, 0]`, if the eraser touches its dot.
 */
export function eraseSampleIntervals(
  samples: StrokeSamples,
  halfWidths: Float32Array,
  eraserPath: readonly Point[],
  eraserRadius: number,
): CutInterval[] {
  const firstPoint = eraserPath[0];
  if (firstPoint === undefined || samples.count <= 0 || !(eraserRadius >= 0)) {
    return [];
  }
  const positions = samples.positions;
  if (samples.count === 1) {
    const dot = { x: positions[0] ?? 0, y: positions[1] ?? 0 };
    const reach = eraserRadius + radiusAt(halfWidths, 0);
    return distanceToPolyline(dot, eraserPath) <= reach ? [{ from: 0, to: 0 }] : [];
  }

  let eraserMinX = Number.POSITIVE_INFINITY;
  let eraserMinY = Number.POSITIVE_INFINITY;
  let eraserMaxX = Number.NEGATIVE_INFINITY;
  let eraserMaxY = Number.NEGATIVE_INFINITY;
  for (const point of eraserPath) {
    eraserMinX = Math.min(eraserMinX, point.x);
    eraserMinY = Math.min(eraserMinY, point.y);
    eraserMaxX = Math.max(eraserMaxX, point.x);
    eraserMaxY = Math.max(eraserMaxY, point.y);
  }

  const cuts: CutInterval[] = [];
  for (let segment = 0; segment < samples.count - 1; segment += 1) {
    const startX = positions[segment * 2] ?? 0;
    const startY = positions[segment * 2 + 1] ?? 0;
    const endX = positions[segment * 2 + 2] ?? startX;
    const endY = positions[segment * 2 + 3] ?? startY;
    const startRadius = radiusAt(halfWidths, segment);
    const endRadius = radiusAt(halfWidths, segment + 1);
    // Most segments of most strokes are nowhere near the eraser.
    const reach = eraserRadius + Math.max(startRadius, endRadius);
    if (
      Math.max(startX, endX) + reach < eraserMinX ||
      Math.min(startX, endX) - reach > eraserMaxX ||
      Math.max(startY, endY) + reach < eraserMinY ||
      Math.min(startY, endY) - reach > eraserMaxY
    ) {
      continue;
    }
    let eraserStart = firstPoint;
    for (let index = eraserPath.length === 1 ? 0 : 1; index < eraserPath.length; index += 1) {
      const eraserEnd = eraserPath[index] ?? eraserStart;
      for (const span of segmentEraseSpans(
        startX,
        startY,
        startRadius,
        endX,
        endY,
        endRadius,
        eraserStart,
        eraserEnd,
        eraserRadius,
      )) {
        cuts.push({ from: segment + span.from, to: segment + span.to });
      }
      eraserStart = eraserEnd;
    }
  }
  return cuts;
}

/**
 * The cuts that erasing along `eraserPath` (page space) with a round eraser of `eraserRadius`
 * adds to a stroke: canonical intervals in the stroke's sample-parameter space, covering only
 * ink that is still visible. Empty when the eraser misses what is left of the stroke.
 *
 * Nothing is rewritten: the caller stores the intervals as cuts on the stroke.
 *
 * @param halfWidths - the brush's half-widths for this stroke, if the caller has them cached.
 */
export function eraseIntervals(
  stroke: Stroke,
  eraserPath: readonly Point[],
  eraserRadius: number,
  halfWidths?: Float32Array,
): CutInterval[] {
  const sampleCount = stroke.samples.count;
  const visible = visibleIntervals(sampleCount, stroke.cuts);
  if (visible.length === 0 || eraserPath.length === 0) {
    return [];
  }
  const transform = stroke.transform;
  let erased: CutInterval[];
  if (transform === null) {
    const brushWidths =
      halfWidths ??
      brushHalfWidths(stroke.style.brush, stroke.samples, stroke.style.width, stroke.input);
    erased = eraseSampleIntervals(stroke.samples, brushWidths, eraserPath, eraserRadius);
  } else if (isSimilarityAffine(transform)) {
    // A similarity keeps discs round, so the test can run in the stroke's own space: bring the
    // eraser to the stroke instead of transforming every sample.
    const inverse = invertAffine(transform);
    const brushWidths =
      halfWidths ??
      brushHalfWidths(stroke.style.brush, stroke.samples, stroke.style.width, stroke.input);
    erased = eraseSampleIntervals(
      stroke.samples,
      brushWidths,
      eraserPath.map((point) => applyAffine(inverse, point)),
      eraserRadius / affineScaleFactor(transform),
    );
  } else {
    const geometry = strokeGeometry(stroke, halfWidths);
    erased = eraseSampleIntervals(geometry.samples, geometry.halfWidths, eraserPath, eraserRadius);
  }

  const cuts: CutInterval[] = [];
  for (const cut of normalizeCuts(erased, sampleCount)) {
    for (const interval of visible) {
      const from = Math.max(cut.from, interval.from);
      const to = Math.min(cut.to, interval.to);
      if (to > from || (sampleCount === 1 && to === from)) {
        cuts.push({ from, to });
      }
    }
  }
  return cuts;
}
