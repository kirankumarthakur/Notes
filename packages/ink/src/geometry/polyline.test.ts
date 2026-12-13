import { strokeSamplesFromPoints } from '@inkleaf/core';
import { describe, expect, it } from 'vitest';
import {
  distanceToPolyline,
  distanceToSegment,
  pointsBounds,
  polylineLength,
  projectOntoSegment,
  resamplePolyline,
  samplePoints,
  signedDistanceToLine,
  signedPolygonArea,
} from './polyline';

const SQUARE = [
  { x: 0, y: 0 },
  { x: 10, y: 0 },
  { x: 10, y: 10 },
  { x: 0, y: 10 },
];

describe('projectOntoSegment', () => {
  const start = { x: 0, y: 0 };
  const end = { x: 10, y: 0 };

  it('projects onto the interior', () => {
    expect(projectOntoSegment({ x: 4, y: 3 }, start, end)).toEqual({
      point: { x: 4, y: 0 },
      fraction: 0.4,
      distance: 3,
    });
  });

  it('clamps to the ends', () => {
    expect(projectOntoSegment({ x: -3, y: 4 }, start, end)).toMatchObject({
      fraction: 0,
      distance: 5,
    });
    expect(projectOntoSegment({ x: 13, y: 4 }, start, end)).toMatchObject({
      fraction: 1,
      distance: 5,
    });
  });

  it('treats a zero-length segment as a point', () => {
    expect(distanceToSegment({ x: 3, y: 4 }, start, start)).toBe(5);
  });
});

describe('signedDistanceToLine', () => {
  it('is positive on the right of the direction of travel (y down), also past the ends', () => {
    expect(signedDistanceToLine({ x: 50, y: 2 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(2);
    expect(signedDistanceToLine({ x: -5, y: -2 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(-2);
  });
});

describe('polylineLength and distanceToPolyline', () => {
  it('sums segment lengths', () => {
    expect(polylineLength(SQUARE)).toBe(30);
    expect(polylineLength([{ x: 1, y: 1 }])).toBe(0);
    expect(polylineLength([])).toBe(0);
  });

  it('finds the nearest point of any segment', () => {
    expect(distanceToPolyline({ x: 12, y: 5 }, SQUARE)).toBe(2);
    expect(distanceToPolyline({ x: 3, y: 4 }, [{ x: 0, y: 0 }])).toBe(5);
    expect(distanceToPolyline({ x: 0, y: 0 }, [])).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('resamplePolyline', () => {
  it('spaces points evenly by arc length and keeps both ends', () => {
    const resampled = resamplePolyline(SQUARE, 7);
    expect(resampled).toHaveLength(7);
    expect(resampled[0]).toEqual({ x: 0, y: 0 });
    expect(resampled[6]).toEqual({ x: 0, y: 10 });
    expect(resampled[1]).toEqual({ x: 5, y: 0 });
    expect(resampled[3]).toEqual({ x: 10, y: 5 });
    for (let index = 1; index < resampled.length; index += 1) {
      expect(polylineLength(resampled.slice(index - 1, index + 1))).toBeCloseTo(5, 9);
    }
  });

  it('is unaffected by how unevenly the input is sampled', () => {
    const uneven = [
      { x: 0, y: 0 },
      { x: 0.1, y: 0 },
      { x: 0.2, y: 0 },
      { x: 9, y: 0 },
      { x: 9, y: 0 },
      { x: 10, y: 0 },
    ];
    expect(resamplePolyline(uneven, 5).map((point) => point.x)).toEqual([0, 2.5, 5, 7.5, 10]);
  });

  it('handles a polyline with no length', () => {
    expect(resamplePolyline([{ x: 2, y: 3 }], 3)).toEqual([
      { x: 2, y: 3 },
      { x: 2, y: 3 },
      { x: 2, y: 3 },
    ]);
  });

  it('rejects an empty polyline and a count below two', () => {
    expect(() => resamplePolyline([], 4)).toThrow(RangeError);
    expect(() => resamplePolyline(SQUARE, 1)).toThrow(RangeError);
  });
});

describe('pointsBounds and signedPolygonArea', () => {
  it('bounds points', () => {
    expect(pointsBounds(SQUARE)).toEqual({ x: 0, y: 0, width: 10, height: 10 });
    expect(pointsBounds([])).toEqual({ x: 0, y: 0, width: 0, height: 0 });
  });

  it('signs area by winding', () => {
    expect(signedPolygonArea(SQUARE)).toBe(100);
    expect(signedPolygonArea([...SQUARE].reverse())).toBe(-100);
    expect(signedPolygonArea([{ x: 0, y: 0 }])).toBe(0);
  });
});

describe('samplePoints', () => {
  it('reads the positions of a stroke', () => {
    const samples = strokeSamplesFromPoints([
      { x: 1, y: 2 },
      { x: 3, y: 4 },
    ]);
    expect(samplePoints(samples)).toEqual([
      { x: 1, y: 2 },
      { x: 3, y: 4 },
    ]);
  });
});
