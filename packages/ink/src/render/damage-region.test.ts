import type { Rect } from '@inkleaf/core';
import { rectContainsRect, rectsIntersect } from '@inkleaf/core';
import { describe, expect, it } from 'vitest';
import { createSeededRandom } from '../testing/seeded-random';
import { DamageRegion, MAX_DAMAGE_RECTS } from './damage-region';

function rect(x: number, y: number, width: number, height: number): Rect {
  return { x, y, width, height };
}

describe('DamageRegion', () => {
  it('starts empty and is empty again once taken', () => {
    const region = new DamageRegion();
    expect(region.isEmpty).toBe(true);
    region.add(rect(0, 0, 10, 10));
    expect(region.isEmpty).toBe(false);
    expect(region.pendingRects).toEqual([rect(0, 0, 10, 10)]);
    expect(region.take()).toEqual({ isEverything: false, rects: [rect(0, 0, 10, 10)] });
    expect(region.isEmpty).toBe(true);
    expect(region.take()).toEqual({ isEverything: false, rects: [] });
  });

  it('keeps rectangles that are apart separate', () => {
    const region = new DamageRegion();
    region.add(rect(0, 0, 10, 10));
    region.add(rect(500, 500, 10, 10));
    expect(region.take().rects).toEqual([rect(0, 0, 10, 10), rect(500, 500, 10, 10)]);
  });

  it('merges rectangles that overlap, including chains an addition connects', () => {
    const region = new DamageRegion();
    region.add(rect(0, 0, 10, 10));
    region.add(rect(30, 0, 10, 10));
    region.add(rect(5, 5, 30, 2));
    expect(region.take().rects).toEqual([rect(0, 0, 40, 10)]);
  });

  it('joins the pair that wastes least when there are too many', () => {
    const region = new DamageRegion(2);
    region.add(rect(0, 0, 10, 10));
    region.add(rect(20, 0, 10, 10));
    region.add(rect(1_000, 1_000, 10, 10));
    expect(region.take().rects).toEqual([rect(1_000, 1_000, 10, 10), rect(0, 0, 30, 10)]);
  });

  it('turns into everything on request or on a rectangle that is not finite', () => {
    const region = new DamageRegion();
    region.add(rect(0, 0, 10, 10));
    region.add(rect(0, 0, Number.POSITIVE_INFINITY, 10));
    expect(region.isEverything).toBe(true);
    region.add(rect(50, 50, 10, 10));
    expect(region.take()).toEqual({ isEverything: true, rects: [] });
    expect(region.isEverything).toBe(false);

    region.addEverything();
    region.clear();
    expect(region.isEmpty).toBe(true);
  });

  it('rejects a capacity that holds nothing', () => {
    expect(() => new DamageRegion(0)).toThrow(RangeError);
  });

  it('always covers what was added, with few rectangles that do not overlap', () => {
    const random = createSeededRandom(0xda3a6e);
    for (let round = 0; round < 50; round += 1) {
      const region = new DamageRegion();
      const added: Rect[] = [];
      const count = 1 + random.integer(40);
      for (let index = 0; index < count; index += 1) {
        const next = rect(
          random.between(-500, 500),
          random.between(-500, 500),
          random.between(0, 120),
          random.between(0, 120),
        );
        added.push(next);
        region.add(next);
      }
      const { rects } = region.take();
      expect(rects.length).toBeLessThanOrEqual(MAX_DAMAGE_RECTS);
      for (const original of added) {
        expect(rects.some((merged) => rectContainsRect(merged, original))).toBe(true);
      }
      rects.forEach((first, index) => {
        for (const second of rects.slice(index + 1)) {
          expect(rectsIntersect(first, second)).toBe(false);
        }
      });
    }
  });
});
