import { describe, expect, it } from 'vitest';
import { isFullyCut, normalizeCuts, visibleIntervals } from './cuts';

describe('normalizeCuts', () => {
  it('sorts, clamps and merges overlapping cuts', () => {
    const cuts = [
      { from: 6, to: 8 },
      { from: -3, to: 1 },
      { from: 0.5, to: 2 },
      { from: 7, to: 99 },
    ];
    expect(normalizeCuts(cuts, 10)).toEqual([
      { from: 0, to: 2 },
      { from: 6, to: 9 },
    ]);
  });

  it('accepts inverted intervals and drops empty or non-finite ones', () => {
    const cuts = [
      { from: 4, to: 3 },
      { from: 5, to: 5 },
      { from: Number.NaN, to: 2 },
      { from: 1, to: Number.POSITIVE_INFINITY },
    ];
    expect(normalizeCuts(cuts, 10)).toEqual([{ from: 3, to: 4 }]);
  });

  it('is the same whatever order replicas added the cuts in', () => {
    const cuts = [
      { from: 1, to: 2.5 },
      { from: 2, to: 4 },
      { from: 7, to: 7.5 },
    ];
    const reversed = [...cuts].reverse();
    expect(normalizeCuts(reversed, 10)).toEqual(normalizeCuts(cuts, 10));
  });

  it('merges cuts that leave only a floating-point sliver between them', () => {
    const cuts = [
      { from: 1, to: 2 },
      { from: 2.0000001, to: 3 },
    ];
    expect(normalizeCuts(cuts, 10)).toEqual([{ from: 1, to: 3 }]);
  });
});

describe('visibleIntervals', () => {
  it('is the whole stroke when nothing is cut', () => {
    expect(visibleIntervals(5, [])).toEqual([{ from: 0, to: 4 }]);
    expect(visibleIntervals(1, [])).toEqual([{ from: 0, to: 0 }]);
  });

  it('is the complement of the cuts', () => {
    const cuts = normalizeCuts(
      [
        { from: 1.5, to: 2.25 },
        { from: 6, to: 9 },
      ],
      10,
    );
    expect(visibleIntervals(10, cuts)).toEqual([
      { from: 0, to: 1.5 },
      { from: 2.25, to: 6 },
    ]);
  });

  it('two replicas erasing different parts leave both parts erased', () => {
    const fromFirstReplica = { from: 3, to: 4 };
    const fromSecondReplica = { from: 6, to: 7 };
    const merged = normalizeCuts([fromSecondReplica, fromFirstReplica], 11);
    expect(visibleIntervals(11, merged)).toEqual([
      { from: 0, to: 3 },
      { from: 4, to: 6 },
      { from: 7, to: 10 },
    ]);
  });
});

describe('isFullyCut', () => {
  it('is true once cuts cover the whole stroke, slivers included', () => {
    expect(isFullyCut(5, normalizeCuts([{ from: 0, to: 4 }], 5))).toBe(true);
    const nearly = normalizeCuts(
      [
        { from: 0.0000001, to: 2 },
        { from: 2, to: 3.9999999 },
      ],
      5,
    );
    expect(isFullyCut(5, nearly)).toBe(true);
    expect(isFullyCut(5, normalizeCuts([{ from: 0, to: 3 }], 5))).toBe(false);
  });

  it('a dot is erased by any cut that touches it', () => {
    expect(isFullyCut(1, normalizeCuts([{ from: 0, to: 0 }], 1))).toBe(true);
    expect(isFullyCut(1, normalizeCuts([{ from: -1, to: 2 }], 1))).toBe(true);
    expect(isFullyCut(1, [])).toBe(false);
  });
});
