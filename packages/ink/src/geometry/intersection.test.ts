import type { Point } from '@inkleaf/core';
import { describe, expect, it } from 'vitest';
import { createSeededRandom } from '../testing/seeded-random';
import {
  distanceBetweenSegments,
  isPointInPolygon,
  segmentCircleInterval,
  segmentIntersection,
} from './intersection';

function point(x: number, y: number): Point {
  return { x, y };
}

describe('segmentIntersection', () => {
  it('finds a crossing with its position along both segments', () => {
    expect(segmentIntersection(point(0, 0), point(10, 10), point(0, 10), point(10, 0))).toEqual({
      point: { x: 5, y: 5 },
      firstFraction: 0.5,
      secondFraction: 0.5,
    });
  });

  it('counts touching at an end', () => {
    const touching = segmentIntersection(point(0, 0), point(10, 0), point(10, 0), point(10, 5));
    expect(touching).toMatchObject({ firstFraction: 1, secondFraction: 0 });
  });

  it('is null for segments that would only meet if extended', () => {
    expect(segmentIntersection(point(0, 0), point(4, 4), point(0, 10), point(10, 0))).toBeNull();
  });

  it('is null for parallel segments that are not collinear', () => {
    expect(segmentIntersection(point(0, 0), point(10, 0), point(0, 1), point(10, 1))).toBeNull();
  });

  it('handles collinear segments: overlapping, touching and apart', () => {
    expect(segmentIntersection(point(0, 0), point(10, 0), point(4, 0), point(20, 0))).toEqual({
      point: { x: 4, y: 0 },
      firstFraction: 0.4,
      secondFraction: 0,
    });
    expect(segmentIntersection(point(0, 0), point(10, 0), point(20, 0), point(10, 0))).toEqual({
      point: { x: 10, y: 0 },
      firstFraction: 1,
      secondFraction: 1,
    });
    expect(segmentIntersection(point(0, 0), point(10, 0), point(11, 0), point(20, 0))).toBeNull();
  });

  it('handles segments of no length', () => {
    expect(segmentIntersection(point(5, 0), point(5, 0), point(0, 0), point(10, 0))).toEqual({
      point: { x: 5, y: 0 },
      firstFraction: 0,
      secondFraction: 0.5,
    });
    expect(segmentIntersection(point(5, 1), point(5, 1), point(0, 0), point(10, 0))).toBeNull();
    expect(segmentIntersection(point(0, 0), point(10, 0), point(5, 0), point(5, 0))).toMatchObject({
      firstFraction: 0.5,
    });
    expect(segmentIntersection(point(1, 1), point(1, 1), point(1, 1), point(1, 1))).not.toBeNull();
  });
});

describe('distanceBetweenSegments', () => {
  it('is zero for crossing segments', () => {
    expect(distanceBetweenSegments(point(0, 0), point(10, 10), point(0, 10), point(10, 0))).toBe(0);
  });

  it('is the gap between segments that do not cross', () => {
    expect(distanceBetweenSegments(point(0, 0), point(10, 0), point(0, 3), point(10, 3))).toBe(3);
    expect(distanceBetweenSegments(point(0, 0), point(10, 0), point(13, 4), point(20, 4))).toBe(5);
    expect(distanceBetweenSegments(point(0, 0), point(10, 0), point(5, 2), point(5, 9))).toBe(2);
  });

  it('agrees with dense sampling on random segments', () => {
    const random = createSeededRandom(11);
    for (let round = 0; round < 200; round += 1) {
      const ends = Array.from({ length: 4 }, () =>
        point(random.between(-20, 20), random.between(-20, 20)),
      );
      const [firstStart, firstEnd, secondStart, secondEnd] = ends as [Point, Point, Point, Point];
      let sampled = Number.POSITIVE_INFINITY;
      const steps = 60;
      for (let first = 0; first <= steps; first += 1) {
        for (let second = 0; second <= steps; second += 1) {
          const firstFraction = first / steps;
          const secondFraction = second / steps;
          sampled = Math.min(
            sampled,
            Math.hypot(
              firstStart.x +
                (firstEnd.x - firstStart.x) * firstFraction -
                (secondStart.x + (secondEnd.x - secondStart.x) * secondFraction),
              firstStart.y +
                (firstEnd.y - firstStart.y) * firstFraction -
                (secondStart.y + (secondEnd.y - secondStart.y) * secondFraction),
            ),
          );
        }
      }
      const exact = distanceBetweenSegments(firstStart, firstEnd, secondStart, secondEnd);
      expect(exact).toBeLessThanOrEqual(sampled + 1e-9);
      expect(exact).toBeGreaterThan(sampled - 1.5);
    }
  });
});

describe('segmentCircleInterval', () => {
  it('returns the stretch of the segment inside the disc', () => {
    const interval = segmentCircleInterval(point(-10, 0), point(10, 0), point(0, 0), 5);
    expect(interval?.from).toBeCloseTo(0.25, 12);
    expect(interval?.to).toBeCloseTo(0.75, 12);
  });

  it('clamps to the ends of the segment', () => {
    expect(segmentCircleInterval(point(0, 0), point(10, 0), point(0, 0), 5)).toEqual({
      from: 0,
      to: 0.5,
    });
    expect(segmentCircleInterval(point(1, 0), point(2, 0), point(0, 0), 5)).toEqual({
      from: 0,
      to: 1,
    });
  });

  it('is null when the segment misses the disc', () => {
    expect(segmentCircleInterval(point(-10, 6), point(10, 6), point(0, 0), 5)).toBeNull();
    expect(segmentCircleInterval(point(6, 0), point(10, 0), point(0, 0), 5)).toBeNull();
    expect(segmentCircleInterval(point(0, 0), point(1, 0), point(0, 0), Number.NaN)).toBeNull();
  });

  it('handles a segment of no length', () => {
    expect(segmentCircleInterval(point(1, 1), point(1, 1), point(0, 0), 2)).toEqual({
      from: 0,
      to: 1,
    });
    expect(segmentCircleInterval(point(3, 3), point(3, 3), point(0, 0), 2)).toBeNull();
  });
});

describe('isPointInPolygon', () => {
  const concave = [point(0, 0), point(10, 0), point(10, 10), point(5, 4), point(0, 10)];

  it('tells inside from outside for a concave polygon', () => {
    expect(isPointInPolygon(point(2, 2), concave)).toBe(true);
    expect(isPointInPolygon(point(8, 6), concave)).toBe(true);
    expect(isPointInPolygon(point(5, 8), concave)).toBe(false);
    expect(isPointInPolygon(point(-1, 5), concave)).toBe(false);
    expect(isPointInPolygon(point(11, 5), concave)).toBe(false);
  });

  it('does not depend on the winding direction', () => {
    const reversed = [...concave].reverse();
    expect(isPointInPolygon(point(2, 2), reversed)).toBe(true);
    expect(isPointInPolygon(point(5, 8), reversed)).toBe(false);
  });

  it('counts every region a self-crossing outline loops around', () => {
    // A pentagram: the centre is wound around twice.
    const star = Array.from({ length: 5 }, (_, index) => {
      const angleRadians = (index * 4 * Math.PI) / 5 - Math.PI / 2;
      return point(10 * Math.cos(angleRadians), 10 * Math.sin(angleRadians));
    });
    expect(isPointInPolygon(point(0, 0), star)).toBe(true);
    expect(isPointInPolygon(point(0, -8), star)).toBe(true);
    expect(isPointInPolygon(point(8, -8), star)).toBe(false);
  });

  it('is false for degenerate polygons', () => {
    expect(isPointInPolygon(point(0, 0), [])).toBe(false);
    expect(isPointInPolygon(point(0, 0), [point(0, 0)])).toBe(false);
    expect(isPointInPolygon(point(1, 1), [point(0, 0), point(5, 5)])).toBe(false);
  });
});
