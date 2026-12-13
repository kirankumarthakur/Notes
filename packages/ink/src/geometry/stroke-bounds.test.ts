import type { Affine, Point, Stroke, StrokeSamplePoint } from '@inkleaf/core';
import {
  composeAffine,
  normalizeCuts,
  PEN_BRUSH,
  rectContainsPoint,
  rotationAffine,
  scalingAffine,
  strokeSamplesFromPoints,
  translationAffine,
} from '@inkleaf/core';
import { describe, expect, it } from 'vitest';
import { createSeededRandom } from '../testing/seeded-random';
import { flattenPathCommands, RecordingPathSink } from './path-sink';
import { capsuleBounds, strokeBounds } from './stroke-bounds';
import { buildStrokePath } from './stroke-shape';

function stroke(points: readonly StrokeSamplePoint[], overrides: Partial<Stroke> = {}): Stroke {
  return {
    style: { layer: 'over-text', brush: PEN_BRUSH, color: '#000000ff', width: 4 },
    samples: strokeSamplesFromPoints(points),
    input: 'pen',
    transform: null,
    cuts: [],
    ...overrides,
  };
}

const LINE: readonly StrokeSamplePoint[] = Array.from({ length: 11 }, (_, index) => ({
  x: index * 10,
  y: 20,
}));

function outlinePoints(target: Stroke): Point[] {
  const sink = new RecordingPathSink();
  buildStrokePath(sink, target);
  return flattenPathCommands(sink.commands).flat();
}

describe('capsuleBounds', () => {
  it('contains both discs', () => {
    expect(
      capsuleBounds({
        startX: 0,
        startY: 0,
        startRadius: 2,
        endX: 10,
        endY: 5,
        endRadius: 6,
        isStartFlat: false,
        isEndFlat: true,
      }),
    ).toEqual({ x: -2, y: -2, width: 18, height: 13 });
  });
});

describe('strokeBounds', () => {
  it('expands the centreline by the largest half-width', () => {
    const halfWidths = new Float32Array(11).fill(3);
    halfWidths[4] = 5;
    expect(strokeBounds(stroke(LINE), halfWidths)).toEqual({
      x: -5,
      y: 15,
      width: 110,
      height: 10,
    });
  });

  it('computes half-widths from the brush when none are given', () => {
    const bounds = strokeBounds(stroke(LINE.map((point) => ({ ...point, pressure: 1 }))));
    // pen/1 at full pressure: 4 / 2 × 1.65.
    expect(bounds?.x).toBeCloseTo(-3.3, 5);
    expect(bounds?.height).toBeCloseTo(6.6, 5);
  });

  it('bounds a single dot', () => {
    expect(strokeBounds(stroke([{ x: 7, y: 9 }]), new Float32Array([2]))).toEqual({
      x: 5,
      y: 7,
      width: 4,
      height: 4,
    });
  });

  it('covers only what the cuts leave, with fractional ends interpolated', () => {
    const halfWidths = new Float32Array(11).fill(3);
    halfWidths[9] = 8;
    const cut = stroke(LINE, { cuts: normalizeCuts([{ from: 2.5, to: 10 }], 11) });
    expect(strokeBounds(cut, halfWidths)).toEqual({ x: -3, y: 17, width: 31, height: 6 });

    const middle = stroke(LINE, {
      cuts: normalizeCuts(
        [
          { from: 0, to: 4.25 },
          { from: 6, to: 10 },
        ],
        11,
      ),
    });
    expect(strokeBounds(middle, halfWidths)).toEqual({ x: 39.5, y: 17, width: 23.5, height: 6 });
  });

  it('is null for a stroke that is erased completely', () => {
    expect(strokeBounds(stroke(LINE, { cuts: [{ from: 0, to: 10 }] }))).toBeNull();
    expect(strokeBounds(stroke([{ x: 1, y: 1 }], { cuts: [{ from: 0, to: 0 }] }))).toBeNull();
  });

  it('applies the transform to the centreline and scales the width by √|det|', () => {
    const halfWidths = new Float32Array(11).fill(3);
    const moved = stroke(LINE, { transform: translationAffine(100, -20) });
    expect(strokeBounds(moved, halfWidths)).toEqual({ x: 97, y: -3, width: 106, height: 6 });

    const doubled = stroke(LINE, { transform: scalingAffine(2, 2) });
    expect(strokeBounds(doubled, halfWidths)).toEqual({ x: -6, y: 34, width: 212, height: 12 });

    const turned = strokeBounds(
      stroke(LINE, { transform: rotationAffine(Math.PI / 2) }),
      halfWidths,
    );
    expect(turned?.x).toBeCloseTo(-23, 9);
    expect(turned?.y).toBeCloseTo(-3, 9);
    expect(turned?.width).toBeCloseTo(6, 9);
    expect(turned?.height).toBeCloseTo(106, 9);
  });

  it('contains every point of the painted shape on random cut, transformed strokes', () => {
    const random = createSeededRandom(41);
    for (let round = 0; round < 60; round += 1) {
      const points: StrokeSamplePoint[] = [];
      let x = 0;
      let y = 0;
      for (let index = 0; index < 14; index += 1) {
        points.push({ x, y, pressure: random.next() });
        x += random.between(-25, 25);
        y += random.between(-25, 25);
      }
      const transform: Affine = composeAffine(
        translationAffine(random.between(-200, 200), random.between(-200, 200)),
        composeAffine(
          rotationAffine(random.between(0, 2 * Math.PI)),
          scalingAffine(random.between(0.3, 3), random.chance(0.3) ? random.between(0.3, 3) : 1),
        ),
      );
      const from = random.between(0, 12);
      const target = stroke(points, {
        style: { layer: 'over-text', brush: PEN_BRUSH, color: '#000000ff', width: 9 },
        transform: random.chance(0.8) ? transform : null,
        cuts: random.chance(0.7)
          ? normalizeCuts([{ from, to: from + random.between(0.1, 4) }], 14)
          : [],
      });
      const bounds = strokeBounds(target);
      if (bounds === null) {
        throw new Error('The stroke is not fully cut');
      }
      const tolerant = {
        x: bounds.x - 1e-3,
        y: bounds.y - 1e-3,
        width: bounds.width + 2e-3,
        height: bounds.height + 2e-3,
      };
      for (const point of outlinePoints(target)) {
        expect(rectContainsPoint(tolerant, point)).toBe(true);
      }
    }
  });
});
