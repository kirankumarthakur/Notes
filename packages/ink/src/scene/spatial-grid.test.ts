import type { Rect } from '@inkleaf/core';
import { rectsIntersect } from '@inkleaf/core';
import { describe, expect, it } from 'vitest';
import { createSeededRandom } from '../testing/seeded-random';
import { GRID_CELL_SIZE, SpatialGrid } from './spatial-grid';

function rect(x: number, y: number, width: number, height: number): Rect {
  return { x, y, width, height };
}

describe('SpatialGrid', () => {
  it('finds what touches the query and nothing else', () => {
    const grid = new SpatialGrid<string>();
    grid.insert('near', rect(10, 10, 20, 20));
    grid.insert('far', rect(5_000, 5_000, 20, 20));
    grid.insert('same-cell-but-apart', rect(200, 200, 10, 10));

    expect(grid.query(rect(0, 0, 50, 50))).toEqual(['near']);
    expect(grid.query(rect(4_990, 4_990, 20, 20))).toEqual(['far']);
    expect(grid.query(rect(100, 100, 5, 5))).toEqual([]);
  });

  it('counts touching edges as intersecting', () => {
    const grid = new SpatialGrid<string>();
    grid.insert('a', rect(0, 0, 10, 10));
    expect(grid.query(rect(10, 10, 5, 5))).toEqual(['a']);
  });

  it('reports a key spanning several cells once', () => {
    const grid = new SpatialGrid<string>();
    grid.insert('wide', rect(-100, -100, 3 * GRID_CELL_SIZE, 2 * GRID_CELL_SIZE));
    expect(grid.query(rect(-500, -500, 2_000, 2_000))).toEqual(['wide']);
  });

  it('keeps very large and non-finite rectangles in the overflow list and still finds them', () => {
    const grid = new SpatialGrid<string>();
    grid.insert('huge', rect(0, 0, 100 * GRID_CELL_SIZE, 100 * GRID_CELL_SIZE));
    grid.insert('unbounded', rect(0, 0, Number.POSITIVE_INFINITY, 10));
    grid.insert('small', rect(0, 0, 10, 10));
    expect(grid.overflowSize).toBe(2);
    expect(grid.query(rect(50 * GRID_CELL_SIZE, 5, 1, 1)).sort()).toEqual(['huge', 'unbounded']);
    expect(grid.query(rect(1, 1, 1, 1)).sort()).toEqual(['huge', 'small', 'unbounded']);
  });

  it('never reports a rectangle with a NaN coordinate, and survives a NaN query', () => {
    const grid = new SpatialGrid<string>();
    grid.insert('broken', rect(Number.NaN, 0, 10, 10));
    grid.insert('fine', rect(0, 0, 10, 10));
    expect(grid.query(rect(0, 0, 10, 10))).toEqual(['fine']);
    expect(grid.query(rect(Number.NaN, 0, 10, 10))).toEqual([]);
    expect(grid.remove('broken')).toBe(true);
    expect(grid.size).toBe(1);
  });

  it('replaces the rectangle of a key inserted again', () => {
    const grid = new SpatialGrid<string>();
    grid.insert('a', rect(0, 0, 10, 10));
    grid.insert('a', rect(1_000, 1_000, 10, 10));
    expect(grid.size).toBe(1);
    expect(grid.query(rect(0, 0, 20, 20))).toEqual([]);
    expect(grid.query(rect(990, 990, 20, 20))).toEqual(['a']);
    expect(grid.boundsOf('a')).toEqual(rect(1_000, 1_000, 10, 10));

    grid.insert('a', rect(1_002, 1_002, 10, 10));
    expect(grid.query(rect(1_011, 1_011, 5, 5))).toEqual(['a']);
  });

  it('moves a key between the cells and the overflow list as its size changes', () => {
    const grid = new SpatialGrid<string>();
    grid.insert('a', rect(0, 0, 10, 10));
    grid.insert('a', rect(0, 0, 100 * GRID_CELL_SIZE, 100 * GRID_CELL_SIZE));
    expect(grid.overflowSize).toBe(1);
    grid.insert('a', rect(0, 0, 10, 10));
    expect(grid.overflowSize).toBe(0);
    expect(grid.query(rect(5_000, 5_000, 10, 10))).toEqual([]);
    expect(grid.query(rect(5, 5, 1, 1))).toEqual(['a']);
  });

  it('removes keys and reports whether there was one', () => {
    const grid = new SpatialGrid<string>();
    grid.insert('a', rect(0, 0, 10, 10));
    grid.insert('b', rect(2, 2, 10, 10));
    expect(grid.remove('a')).toBe(true);
    expect(grid.remove('a')).toBe(false);
    expect(grid.has('a')).toBe(false);
    expect(grid.query(rect(0, 0, 20, 20))).toEqual(['b']);
    grid.clear();
    expect(grid.size).toBe(0);
    expect(grid.query(rect(0, 0, 20, 20))).toEqual([]);
  });

  it('handles coordinates far outside any page', () => {
    const grid = new SpatialGrid<string>();
    grid.insert('far', rect(1e12, -1e12, 10, 10));
    expect(grid.query(rect(1e12 - 5, -1e12 - 5, 10, 10))).toEqual(['far']);
    expect(grid.query(rect(0, 0, 10, 10))).toEqual([]);
  });

  it('rejects options that make no grid', () => {
    expect(() => new SpatialGrid({ cellSize: 0 })).toThrow(RangeError);
    expect(() => new SpatialGrid({ cellSize: Number.NaN })).toThrow(RangeError);
    expect(() => new SpatialGrid({ maxCellsPerEntry: 0 })).toThrow(RangeError);
  });

  it('agrees with a scan of every rectangle through random inserts, moves and removals', () => {
    const random = createSeededRandom(0x5eed01);
    const grid = new SpatialGrid<number>({ cellSize: 64, maxCellsPerEntry: 16 });
    const reference = new Map<number, Rect>();
    const randomRect = (): Rect => {
      const size = random.chance(0.1) ? random.between(200, 900) : random.between(0, 60);
      return rect(
        random.between(-1_000, 1_000),
        random.between(-1_000, 1_000),
        size,
        random.between(0, size + 1),
      );
    };
    for (let step = 0; step < 3_000; step += 1) {
      const key = random.integer(200);
      if (random.chance(0.3)) {
        expect(grid.remove(key)).toBe(reference.delete(key));
      } else {
        const bounds = randomRect();
        grid.insert(key, bounds);
        reference.set(key, bounds);
      }
      if (step % 10 === 0) {
        const query = random.chance(0.1) ? rect(-5_000, -5_000, 10_000, 10_000) : randomRect();
        const expected = [...reference]
          .filter(([, bounds]) => rectsIntersect(bounds, query))
          .map(([id]) => id)
          .sort((first, second) => first - second);
        expect(grid.query(query).sort((first, second) => first - second)).toEqual(expected);
      }
    }
    expect(grid.size).toBe(reference.size);
  });
});
