import type { Rect } from '@inkleaf/core';
import { rectsIntersect, unionRects } from '@inkleaf/core';

/** A damage region keeps at most this many separate rectangles before merging the closest. */
export const MAX_DAMAGE_RECTS = 8;

/** What a {@link DamageRegion} held when it was taken. */
export interface Damage {
  /** True when everything must be repainted; `rects` is then empty. */
  readonly isEverything: boolean;
  /** Rectangles to repaint. No two of them intersect. */
  readonly rects: readonly Rect[];
}

function area(rect: Rect): number {
  return rect.width * rect.height;
}

function isFiniteRect(rect: Rect): boolean {
  return (
    Number.isFinite(rect.x) &&
    Number.isFinite(rect.y) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height)
  );
}

/**
 * The parts of a layer whose painting is out of date, collected between two frames.
 *
 * Rectangles that overlap are merged, so the same pixels are never repainted twice in a frame;
 * when there are too many the two that waste the least area by being joined are merged, so
 * that one stroke moved from one corner of the screen to another stays two small repaints
 * rather than becoming one of the whole screen.
 */
export class DamageRegion {
  private rects: Rect[] = [];
  private everything = false;

  constructor(private readonly maxRects: number = MAX_DAMAGE_RECTS) {
    if (!Number.isInteger(maxRects) || maxRects < 1) {
      throw new RangeError('A damage region holds at least one rectangle');
    }
  }

  get isEmpty(): boolean {
    return !this.everything && this.rects.length === 0;
  }

  get isEverything(): boolean {
    return this.everything;
  }

  /** The rectangles collected so far; empty when everything is out of date. */
  get pendingRects(): readonly Rect[] {
    return this.rects;
  }

  /** Marks a rectangle as out of date. One that is not finite marks everything. */
  add(rect: Rect): void {
    if (this.everything) {
      return;
    }
    if (!isFiniteRect(rect)) {
      this.addEverything();
      return;
    }
    let merged = rect;
    // Absorbing one rectangle can make the result reach another, so repeat until none does.
    for (let index = 0; index < this.rects.length;) {
      const existing = this.rects[index];
      if (existing !== undefined && rectsIntersect(existing, merged)) {
        merged = unionRects(existing, merged);
        this.rects.splice(index, 1);
        index = 0;
      } else {
        index += 1;
      }
    }
    this.rects.push(merged);
    while (this.rects.length > this.maxRects) {
      this.mergeCheapestPair();
    }
  }

  /** Marks everything as out of date. */
  addEverything(): void {
    this.everything = true;
    this.rects = [];
  }

  /** Returns what has been collected and starts again from nothing. */
  take(): Damage {
    const damage: Damage = { isEverything: this.everything, rects: this.rects };
    this.rects = [];
    this.everything = false;
    return damage;
  }

  clear(): void {
    this.rects = [];
    this.everything = false;
  }

  private mergeCheapestPair(): void {
    let bestFirst = 0;
    let bestSecond = 1;
    let bestWaste = Number.POSITIVE_INFINITY;
    for (let first = 0; first < this.rects.length; first += 1) {
      for (let second = first + 1; second < this.rects.length; second += 1) {
        const firstRect = this.rects[first];
        const secondRect = this.rects[second];
        if (firstRect === undefined || secondRect === undefined) {
          continue;
        }
        const waste = area(unionRects(firstRect, secondRect)) - area(firstRect) - area(secondRect);
        if (waste < bestWaste) {
          bestWaste = waste;
          bestFirst = first;
          bestSecond = second;
        }
      }
    }
    const firstRect = this.rects[bestFirst];
    const secondRect = this.rects[bestSecond];
    if (firstRect === undefined || secondRect === undefined) {
      return;
    }
    this.rects.splice(bestSecond, 1);
    this.rects.splice(bestFirst, 1);
    // The joined rectangle may now overlap others; adding it again merges those too.
    this.add(unionRects(firstRect, secondRect));
  }
}
