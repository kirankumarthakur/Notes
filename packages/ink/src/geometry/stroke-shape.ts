import type { CutInterval, Stroke, StrokeSamples } from '@inkleaf/core';
import { affineScaleFactor, isIdentityAffine, visibleIntervals } from '@inkleaf/core';
import { brushHalfWidths } from './brush';
import type { PathSink } from './path-sink';

/**
 * One piece of a stroke's shape: the convex hull of two discs. A stroke is the union of the
 * capsules between consecutive samples, wet and dry alike (ink engine design §5).
 *
 * Where a cut ends the ink, the capsule is capped flat: clipped by the line through that end's
 * centre, perpendicular to the capsule's axis. Nothing is added at a cut, only taken away.
 */
export interface Capsule {
  readonly startX: number;
  readonly startY: number;
  readonly startRadius: number;
  readonly endX: number;
  readonly endY: number;
  readonly endRadius: number;
  /** The start is a cut: flat, not round. */
  readonly isStartFlat: boolean;
  /** The end is a cut: flat, not round. */
  readonly isEndFlat: boolean;
}

/** A stroke resolved to what is painted: page-space centreline, scaled widths, what is left. */
export interface StrokeGeometry {
  /** The samples with the stroke's transform applied to their positions. */
  readonly samples: StrokeSamples;
  /** Half-width at each sample in page units: the brush's, scaled by `√|det transform|`. */
  readonly halfWidths: Float32Array;
  /** The stretches of the stroke that have not been erased, in sample-parameter space. */
  readonly visibleIntervals: readonly CutInterval[];
}

function positionX(samples: StrokeSamples, index: number): number {
  return samples.positions[index * 2] ?? 0;
}

function positionY(samples: StrokeSamples, index: number): number {
  return samples.positions[index * 2 + 1] ?? 0;
}

function radiusAt(halfWidths: Float32Array, index: number): number {
  const radius = halfWidths[index] ?? 0;
  return Number.isFinite(radius) && radius > 0 ? radius : 0;
}

/**
 * The capsule between sample `index` and the next, round at both ends: what the wet layer
 * paints when sample `index + 1` arrives, and identical to the capsule the committed stroke
 * will contain. For the last sample (or a stroke of one sample) it is that sample's disc.
 */
export function segmentCapsule(
  samples: StrokeSamples,
  halfWidths: Float32Array,
  index: number,
): Capsule {
  const lastIndex = Math.max(0, samples.count - 1);
  const startIndex = Math.min(lastIndex, Math.max(0, Math.trunc(index)));
  const endIndex = Math.min(lastIndex, startIndex + 1);
  return {
    startX: positionX(samples, startIndex),
    startY: positionY(samples, startIndex),
    startRadius: radiusAt(halfWidths, startIndex),
    endX: positionX(samples, endIndex),
    endY: positionY(samples, endIndex),
    endRadius: radiusAt(halfWidths, endIndex),
    isStartFlat: false,
    isEndFlat: false,
  };
}

/**
 * The capsules that make up the visible part of a stroke.
 *
 * @param halfWidths - one per sample, in the samples' units (see `brushHalfWidths`).
 * @param intervals - the visible stretches in sample-parameter space, as `visibleIntervals`
 * from the core returns them. A fractional end interpolates position and half-width. An
 * interval end that is not an end of the stroke is a cut and is capped flat.
 */
export function* strokeCapsules(
  samples: StrokeSamples,
  halfWidths: Float32Array,
  intervals: readonly CutInterval[],
): Generator<Capsule, void, undefined> {
  if (samples.count <= 0) {
    return;
  }
  const lastParameter = samples.count - 1;
  if (lastParameter === 0) {
    if (intervals.length > 0) {
      yield segmentCapsule(samples, halfWidths, 0);
    }
    return;
  }
  for (const interval of intervals) {
    if (!Number.isFinite(interval.from) || !Number.isFinite(interval.to)) {
      continue;
    }
    const from = Math.min(lastParameter, Math.max(0, interval.from));
    const to = Math.min(lastParameter, Math.max(0, interval.to));
    if (to <= from) {
      continue;
    }
    const isStartCut = from > 0;
    const isEndCut = to < lastParameter;
    const firstSegment = Math.min(lastParameter - 1, Math.floor(from));
    const lastSegment = Math.min(lastParameter - 1, Math.ceil(to) - 1);
    for (let segment = firstSegment; segment <= lastSegment; segment += 1) {
      const startFraction = Math.max(from, segment) - segment;
      const endFraction = Math.min(to, segment + 1) - segment;
      if (endFraction <= startFraction) {
        continue;
      }
      const segmentStartX = positionX(samples, segment);
      const segmentStartY = positionY(samples, segment);
      const deltaX = positionX(samples, segment + 1) - segmentStartX;
      const deltaY = positionY(samples, segment + 1) - segmentStartY;
      const segmentStartRadius = radiusAt(halfWidths, segment);
      const deltaRadius = radiusAt(halfWidths, segment + 1) - segmentStartRadius;
      yield {
        startX: segmentStartX + deltaX * startFraction,
        startY: segmentStartY + deltaY * startFraction,
        startRadius: segmentStartRadius + deltaRadius * startFraction,
        endX: segmentStartX + deltaX * endFraction,
        endY: segmentStartY + deltaY * endFraction,
        endRadius: segmentStartRadius + deltaRadius * endFraction,
        isStartFlat: isStartCut && segment === firstSegment,
        isEndFlat: isEndCut && segment === lastSegment,
      };
    }
  }
}

/** An arc of the capsule's outline in its own frame: the axis is +x, the start disc at 0. */
interface OutlineArc {
  readonly kind: 'arc';
  readonly centerX: number;
  readonly radius: number;
  readonly startAngle: number;
  readonly endAngle: number;
}

interface OutlineLine {
  readonly kind: 'line';
  readonly fromX: number;
  readonly fromY: number;
  readonly toX: number;
  readonly toY: number;
}

type OutlinePiece = OutlineArc | OutlineLine;

const FULL_TURN = 2 * Math.PI;
/** Angle spans shorter than this are dropped when an outline is clipped. */
const MIN_ARC_SPAN = 1e-9;

/**
 * The outline of the hull of two discs, in the capsule's frame, as pieces in order of travel
 * (increasing angle). When one disc contains the other the hull is the larger disc.
 */
function hullOutline(distance: number, startRadius: number, endRadius: number): OutlinePiece[] {
  if (distance + endRadius <= startRadius) {
    return [{ kind: 'arc', centerX: 0, radius: startRadius, startAngle: 0, endAngle: FULL_TURN }];
  }
  if (distance + startRadius <= endRadius) {
    return [
      { kind: 'arc', centerX: distance, radius: endRadius, startAngle: 0, endAngle: FULL_TURN },
    ];
  }
  // The outer tangents touch both discs where the normal makes this angle with the axis.
  const tangentAngle = Math.acos((startRadius - endRadius) / distance);
  const cos = Math.cos(tangentAngle);
  const sin = Math.sin(tangentAngle);
  return [
    {
      kind: 'arc',
      centerX: 0,
      radius: startRadius,
      startAngle: tangentAngle,
      endAngle: FULL_TURN - tangentAngle,
    },
    {
      kind: 'line',
      fromX: startRadius * cos,
      fromY: -startRadius * sin,
      toX: distance + endRadius * cos,
      toY: -endRadius * sin,
    },
    {
      kind: 'arc',
      centerX: distance,
      radius: endRadius,
      startAngle: -tangentAngle,
      endAngle: tangentAngle,
    },
    {
      kind: 'line',
      fromX: distance + endRadius * cos,
      fromY: endRadius * sin,
      toX: startRadius * cos,
      toY: startRadius * sin,
    },
  ];
}

/** The parts of an arc with `minX ≤ x ≤ maxX`, in order of travel. */
function clipArc(arc: OutlineArc, minX: number, maxX: number): OutlineArc[] {
  if (arc.radius <= 0) {
    return [];
  }
  // x = centerX + radius·cos(angle), so the band is a range of |angle| within a turn.
  const cosAtMin = (minX - arc.centerX) / arc.radius;
  const cosAtMax = (maxX - arc.centerX) / arc.radius;
  if (cosAtMin > 1 || cosAtMax < -1) {
    return [];
  }
  const widestAngle = cosAtMin <= -1 ? Math.PI : Math.acos(cosAtMin);
  const narrowestAngle = cosAtMax >= 1 ? 0 : Math.acos(cosAtMax);
  if (narrowestAngle > widestAngle) {
    return [];
  }
  const windows: { from: number; to: number }[] = [];
  for (let turn = -1; turn <= 1; turn += 1) {
    const offset = turn * FULL_TURN;
    for (const [from, to] of [
      [-widestAngle + offset, -narrowestAngle + offset],
      [narrowestAngle + offset, widestAngle + offset],
    ] as const) {
      const clippedFrom = Math.max(from, arc.startAngle);
      const clippedTo = Math.min(to, arc.endAngle);
      if (clippedTo - clippedFrom <= MIN_ARC_SPAN) {
        continue;
      }
      const previous = windows[windows.length - 1];
      if (previous !== undefined && clippedFrom - previous.to <= MIN_ARC_SPAN) {
        previous.to = clippedTo;
      } else {
        windows.push({ from: clippedFrom, to: clippedTo });
      }
    }
  }
  return windows.map((window) => ({ ...arc, startAngle: window.from, endAngle: window.to }));
}

/** The part of a line with `minX ≤ x ≤ maxX`, or `null`. */
function clipLine(line: OutlineLine, minX: number, maxX: number): OutlineLine | null {
  const deltaX = line.toX - line.fromX;
  let from = 0;
  let to = 1;
  if (deltaX === 0) {
    if (line.fromX < minX || line.fromX > maxX) {
      return null;
    }
  } else {
    const atMin = (minX - line.fromX) / deltaX;
    const atMax = (maxX - line.fromX) / deltaX;
    from = Math.max(from, Math.min(atMin, atMax));
    to = Math.min(to, Math.max(atMin, atMax));
    if (from >= to) {
      return null;
    }
  }
  const deltaY = line.toY - line.fromY;
  return {
    kind: 'line',
    fromX: line.fromX + deltaX * from,
    fromY: line.fromY + deltaY * from,
    toX: line.fromX + deltaX * to,
    toY: line.fromY + deltaY * to,
  };
}

/**
 * Adds one capsule to a path as a closed sub-path. Every capsule is wound the same way
 * (clockwise on screen), so a path of many capsules filled once with the non-zero rule paints
 * their union and overlap never darkens. A capsule with no area adds nothing.
 */
export function addCapsuleToPath(sink: PathSink, capsule: Capsule): void {
  const startRadius = Math.max(0, capsule.startRadius);
  const endRadius = Math.max(0, capsule.endRadius);
  if (startRadius === 0 && endRadius === 0) {
    return;
  }
  const deltaX = capsule.endX - capsule.startX;
  const deltaY = capsule.endY - capsule.startY;
  const distance = Math.hypot(deltaX, deltaY);
  if (distance === 0) {
    // No axis, so nothing to cap against: the hull is the larger disc.
    const radius = Math.max(startRadius, endRadius);
    sink.moveTo(capsule.startX + radius, capsule.startY);
    sink.arc(capsule.startX, capsule.startY, radius, 0, FULL_TURN);
    sink.closePath();
    return;
  }

  let pieces = hullOutline(distance, startRadius, endRadius);
  if (capsule.isStartFlat || capsule.isEndFlat) {
    const minX = capsule.isStartFlat ? 0 : Number.NEGATIVE_INFINITY;
    const maxX = capsule.isEndFlat ? distance : Number.POSITIVE_INFINITY;
    // The hull is convex, so joining what survives with straight lines, in order, is the
    // clipped hull: the joins run along the clip lines and are the flat caps.
    pieces = pieces.flatMap((piece): OutlinePiece[] => {
      if (piece.kind === 'arc') {
        return clipArc(piece, minX, maxX);
      }
      const clipped = clipLine(piece, minX, maxX);
      return clipped === null ? [] : [clipped];
    });
  }

  const axisAngle = Math.atan2(deltaY, deltaX);
  const cos = deltaX / distance;
  const sin = deltaY / distance;
  const pageX = (x: number, y: number): number => capsule.startX + x * cos - y * sin;
  const pageY = (x: number, y: number): number => capsule.startY + x * sin + y * cos;

  let isOpen = false;
  for (const piece of pieces) {
    if (piece.kind === 'arc') {
      if (!isOpen) {
        const startX = piece.centerX + piece.radius * Math.cos(piece.startAngle);
        const startY = piece.radius * Math.sin(piece.startAngle);
        sink.moveTo(pageX(startX, startY), pageY(startX, startY));
      }
      sink.arc(
        pageX(piece.centerX, 0),
        pageY(piece.centerX, 0),
        piece.radius,
        piece.startAngle + axisAngle,
        piece.endAngle + axisAngle,
      );
    } else {
      if (isOpen) {
        sink.lineTo(pageX(piece.fromX, piece.fromY), pageY(piece.fromX, piece.fromY));
      } else {
        sink.moveTo(pageX(piece.fromX, piece.fromY), pageY(piece.fromX, piece.fromY));
      }
      sink.lineTo(pageX(piece.toX, piece.toY), pageY(piece.toX, piece.toY));
    }
    isOpen = true;
  }
  if (isOpen) {
    sink.closePath();
  }
}

/** Adds capsules to a path, each as its own sub-path. Fill the result once, non-zero. */
export function addCapsulesToPath(sink: PathSink, capsules: Iterable<Capsule>): void {
  for (const capsule of capsules) {
    addCapsuleToPath(sink, capsule);
  }
}

/**
 * Resolves a stroke to what is painted on the page: its centreline after the transform, its
 * half-widths scaled by `√|det transform|`, and the stretches its cuts leave visible.
 *
 * @param halfWidths - the brush's half-widths for this stroke, if the caller has them cached;
 * computed from the stroke's brush otherwise.
 */
export function strokeGeometry(stroke: Stroke, halfWidths?: Float32Array): StrokeGeometry {
  const brushWidths =
    halfWidths ??
    brushHalfWidths(stroke.style.brush, stroke.samples, stroke.style.width, stroke.input);
  const visible = visibleIntervals(stroke.samples.count, stroke.cuts);
  const transform = stroke.transform;
  if (transform === null || isIdentityAffine(transform)) {
    return { samples: stroke.samples, halfWidths: brushWidths, visibleIntervals: visible };
  }
  const [a, b, c, d, e, f] = transform;
  const source = stroke.samples.positions;
  const positions = new Float32Array(source.length);
  for (let index = 0; index < stroke.samples.count; index += 1) {
    const x = source[index * 2] ?? 0;
    const y = source[index * 2 + 1] ?? 0;
    positions[index * 2] = a * x + c * y + e;
    positions[index * 2 + 1] = b * x + d * y + f;
  }
  const scale = affineScaleFactor(transform);
  return {
    samples: { ...stroke.samples, positions },
    halfWidths: brushWidths.map((halfWidth) => halfWidth * scale),
    visibleIntervals: visible,
  };
}

/**
 * Builds the filled shape of a committed stroke in page space: one sub-path per capsule, all
 * wound alike. Fill it once with the non-zero rule.
 *
 * @param halfWidths - cached brush half-widths, as for {@link strokeGeometry}.
 */
export function buildStrokePath(sink: PathSink, stroke: Stroke, halfWidths?: Float32Array): void {
  const geometry = strokeGeometry(stroke, halfWidths);
  addCapsulesToPath(
    sink,
    strokeCapsules(geometry.samples, geometry.halfWidths, geometry.visibleIntervals),
  );
}
