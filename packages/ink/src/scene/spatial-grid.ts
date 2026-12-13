import type { Rect } from '@inkleaf/core';
import { rectBottom, rectRight, rectsIntersect } from '@inkleaf/core';

/** Side of one grid cell in page units. */
export const GRID_CELL_SIZE = 256;
/** An entry covering more cells than this is kept in the overflow list instead. */
export const GRID_MAX_CELLS_PER_ENTRY = 64;

export interface SpatialGridOptions {
  /** Side of one cell, in the units of the rectangles. Default {@link GRID_CELL_SIZE}. */
  readonly cellSize?: number;
  /** Default {@link GRID_MAX_CELLS_PER_ENTRY}. */
  readonly maxCellsPerEntry?: number;
}

/**
 * Cell coordinates are clamped to ±this, so that a cell has an exact numeric key however far
 * out a rectangle lies. Clamping is monotonic: rectangles that overlap still share a cell.
 */
const CELL_COORDINATE_LIMIT = 2 ** 20;
const CELL_KEY_STRIDE = 2 * CELL_COORDINATE_LIMIT + 1;

interface CellRange {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

interface GridEntry<Key> {
  readonly key: Key;
  bounds: Rect;
  /** The cells the entry is filed under, or `null` when it is in the overflow list. */
  range: CellRange | null;
  /** The last query that looked at this entry, so one query reports it once. */
  visitStamp: number;
}

function cellKey(cellX: number, cellY: number): number {
  return (cellX + CELL_COORDINATE_LIMIT) * CELL_KEY_STRIDE + (cellY + CELL_COORDINATE_LIMIT);
}

function cellCount(range: CellRange): number {
  return (range.maxX - range.minX + 1) * (range.maxY - range.minY + 1);
}

function isSameRange(first: CellRange | null, second: CellRange | null): boolean {
  if (first === null || second === null) {
    return first === second;
  }
  return (
    first.minX === second.minX &&
    first.minY === second.minY &&
    first.maxX === second.maxX &&
    first.maxY === second.maxY
  );
}

/**
 * A uniform grid over the plane that answers "what is near this rectangle?" without looking at
 * everything. Each key is filed under every cell its bounding rectangle touches; a key whose
 * rectangle spans too many cells (or is not finite) goes in a short overflow list that every
 * query checks.
 *
 * Queries compare bounding rectangles only. Callers confirm against exact geometry.
 */
export class SpatialGrid<Key> {
  private readonly cellSize: number;
  private readonly maxCellsPerEntry: number;
  private readonly entries = new Map<Key, GridEntry<Key>>();
  private readonly cells = new Map<number, GridEntry<Key>[]>();
  private readonly overflow = new Set<GridEntry<Key>>();
  private queryStamp = 0;

  /** @throws RangeError if an option is not a positive finite number. */
  constructor(options: SpatialGridOptions = {}) {
    const cellSize = options.cellSize ?? GRID_CELL_SIZE;
    const maxCellsPerEntry = options.maxCellsPerEntry ?? GRID_MAX_CELLS_PER_ENTRY;
    if (!Number.isFinite(cellSize) || cellSize <= 0) {
      throw new RangeError('The grid cell size must be a positive number');
    }
    if (!Number.isFinite(maxCellsPerEntry) || maxCellsPerEntry < 1) {
      throw new RangeError('An entry must be allowed at least one cell');
    }
    this.cellSize = cellSize;
    this.maxCellsPerEntry = maxCellsPerEntry;
  }

  /** Number of keys in the grid. */
  get size(): number {
    return this.entries.size;
  }

  /** Number of keys held in the overflow list rather than in cells. */
  get overflowSize(): number {
    return this.overflow.size;
  }

  has(key: Key): boolean {
    return this.entries.has(key);
  }

  /** The rectangle a key was last inserted with. */
  boundsOf(key: Key): Rect | undefined {
    return this.entries.get(key)?.bounds;
  }

  /** Files `key` under `bounds`, replacing wherever it was before. */
  insert(key: Key, bounds: Rect): void {
    const range = this.rangeForEntry(bounds);
    const existing = this.entries.get(key);
    if (existing !== undefined) {
      if (isSameRange(existing.range, range)) {
        // A small move or a restyle: the entry stays in the cells it is already in.
        existing.bounds = bounds;
        return;
      }
      this.unfile(existing);
      existing.bounds = bounds;
      existing.range = range;
      this.file(existing);
      return;
    }
    const entry: GridEntry<Key> = { key, bounds, range, visitStamp: 0 };
    this.entries.set(key, entry);
    this.file(entry);
  }

  /** Removes a key. Returns false if it was not in the grid. */
  remove(key: Key): boolean {
    const entry = this.entries.get(key);
    if (entry === undefined) {
      return false;
    }
    this.unfile(entry);
    this.entries.delete(key);
    return true;
  }

  clear(): void {
    this.entries.clear();
    this.cells.clear();
    this.overflow.clear();
  }

  /**
   * Every key whose rectangle shares at least one point with `rect` (touching edges count),
   * each once, in no particular order.
   */
  query(rect: Rect): Key[] {
    const found: Key[] = [];
    this.queryStamp += 1;
    const stamp = this.queryStamp;
    const visit = (entry: GridEntry<Key>): void => {
      if (entry.visitStamp !== stamp) {
        entry.visitStamp = stamp;
        if (rectsIntersect(entry.bounds, rect)) {
          found.push(entry.key);
        }
      }
    };

    this.overflow.forEach(visit);
    const range = this.cellRange(rect);
    // A query wider than the occupied part of the grid is cheaper as a scan of what is there.
    if (range === null || !(cellCount(range) <= this.cells.size)) {
      for (const entry of this.entries.values()) {
        visit(entry);
      }
      return found;
    }
    for (let cellX = range.minX; cellX <= range.maxX; cellX += 1) {
      for (let cellY = range.minY; cellY <= range.maxY; cellY += 1) {
        const bucket = this.cells.get(cellKey(cellX, cellY));
        if (bucket !== undefined) {
          bucket.forEach(visit);
        }
      }
    }
    return found;
  }

  private cellCoordinate(value: number): number {
    return Math.min(
      CELL_COORDINATE_LIMIT,
      Math.max(-CELL_COORDINATE_LIMIT, Math.floor(value / this.cellSize)),
    );
  }

  /** The cells a rectangle touches, or `null` if it has a coordinate that is not a number. */
  private cellRange(rect: Rect): CellRange | null {
    const range: CellRange = {
      minX: this.cellCoordinate(rect.x),
      minY: this.cellCoordinate(rect.y),
      maxX: this.cellCoordinate(rectRight(rect)),
      maxY: this.cellCoordinate(rectBottom(rect)),
    };
    return Number.isNaN(cellCount(range)) ? null : range;
  }

  private rangeForEntry(bounds: Rect): CellRange | null {
    const range = this.cellRange(bounds);
    return range !== null && cellCount(range) <= this.maxCellsPerEntry ? range : null;
  }

  private file(entry: GridEntry<Key>): void {
    const range = entry.range;
    if (range === null) {
      this.overflow.add(entry);
      return;
    }
    for (let cellX = range.minX; cellX <= range.maxX; cellX += 1) {
      for (let cellY = range.minY; cellY <= range.maxY; cellY += 1) {
        const key = cellKey(cellX, cellY);
        const bucket = this.cells.get(key);
        if (bucket === undefined) {
          this.cells.set(key, [entry]);
        } else {
          bucket.push(entry);
        }
      }
    }
  }

  private unfile(entry: GridEntry<Key>): void {
    const range = entry.range;
    if (range === null) {
      this.overflow.delete(entry);
      return;
    }
    for (let cellX = range.minX; cellX <= range.maxX; cellX += 1) {
      for (let cellY = range.minY; cellY <= range.maxY; cellY += 1) {
        const key = cellKey(cellX, cellY);
        const bucket = this.cells.get(key);
        if (bucket === undefined) {
          continue;
        }
        const index = bucket.indexOf(entry);
        if (index >= 0) {
          // Order within a bucket means nothing, so the hole is filled from the end.
          const last = bucket.pop();
          if (last !== undefined && last !== entry) {
            bucket[index] = last;
          }
        }
        if (bucket.length === 0) {
          this.cells.delete(key);
        }
      }
    }
  }
}
