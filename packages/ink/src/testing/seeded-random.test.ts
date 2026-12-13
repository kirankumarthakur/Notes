import { describe, expect, it } from 'vitest';
import { createSeededRandom } from './seeded-random';

describe('createSeededRandom', () => {
  it('repeats the same sequence for the same seed and differs for another', () => {
    const first = createSeededRandom(7);
    const second = createSeededRandom(7);
    const other = createSeededRandom(8);
    const sequence = Array.from({ length: 20 }, () => first.next());
    expect(Array.from({ length: 20 }, () => second.next())).toEqual(sequence);
    expect(Array.from({ length: 20 }, () => other.next())).not.toEqual(sequence);
  });

  it('keeps every kind of draw inside its range', () => {
    const random = createSeededRandom(1);
    for (let round = 0; round < 1000; round += 1) {
      const unit = random.next();
      expect(unit).toBeGreaterThanOrEqual(0);
      expect(unit).toBeLessThan(1);
      const integer = random.integer(6);
      expect(Number.isInteger(integer) && integer >= 0 && integer < 6).toBe(true);
      const between = random.between(-3, 5);
      expect(between >= -3 && between < 5).toBe(true);
      expect(Number.isFinite(random.gaussian(2))).toBe(true);
    }
    expect(random.chance(0)).toBe(false);
    expect(random.chance(1)).toBe(true);
  });

  it('draws Gaussian numbers with about the requested spread', () => {
    const random = createSeededRandom(2);
    const draws = Array.from({ length: 20000 }, () => random.gaussian(3));
    const mean = draws.reduce((sum, draw) => sum + draw, 0) / draws.length;
    const variance = draws.reduce((sum, draw) => sum + (draw - mean) ** 2, 0) / draws.length;
    expect(Math.abs(mean)).toBeLessThan(0.1);
    expect(Math.sqrt(variance)).toBeGreaterThan(2.9);
    expect(Math.sqrt(variance)).toBeLessThan(3.1);
  });
});
