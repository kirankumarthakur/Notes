import type { CutInterval } from './stroke';

/**
 * Interval algebra for erased parts of strokes (format specification §4.5).
 *
 * A stroke with `sampleCount` samples spans the parameter range `[0, sampleCount - 1]`. Cuts are
 * intervals of that range; the visible ink is the range minus their union. A single-sample
 * stroke (a dot) spans the degenerate range `[0, 0]` and is erased by any cut that touches it.
 */

/**
 * Visible stretches shorter than this (in sample-parameter units) are treated as erased, so that
 * floating-point slivers left between adjoining cuts never keep a stroke alive.
 */
export const MIN_VISIBLE_SPAN = 1e-3;

function isValidInterval(interval: CutInterval): boolean {
  return Number.isFinite(interval.from) && Number.isFinite(interval.to);
}

/**
 * Brings cuts from the document — written by any replica, in any order, possibly overlapping,
 * inverted or out of range — into canonical form: clamped to the stroke, sorted, and merged so
 * that no two intervals overlap or leave a sliver between them. Invalid intervals are dropped.
 */
export function normalizeCuts(cuts: Iterable<CutInterval>, sampleCount: number): CutInterval[] {
  const lastParameter = Math.max(0, sampleCount - 1);
  const clamped: CutInterval[] = [];
  for (const cut of cuts) {
    if (!isValidInterval(cut)) {
      continue;
    }
    const from = Math.min(lastParameter, Math.max(0, Math.min(cut.from, cut.to)));
    const to = Math.min(lastParameter, Math.max(0, Math.max(cut.from, cut.to)));
    const isDot = lastParameter === 0;
    if (
      to > from ||
      (isDot && Math.max(cut.from, cut.to) >= 0 && Math.min(cut.from, cut.to) <= 0)
    ) {
      clamped.push({ from, to });
    }
  }
  clamped.sort((first, second) => first.from - second.from || first.to - second.to);

  const merged: CutInterval[] = [];
  for (const cut of clamped) {
    const previous = merged[merged.length - 1];
    if (previous !== undefined && cut.from <= previous.to + MIN_VISIBLE_SPAN) {
      if (cut.to > previous.to) {
        merged[merged.length - 1] = { from: previous.from, to: cut.to };
      }
    } else {
      merged.push(cut);
    }
  }
  // Swallow slivers at either end of the stroke.
  const first = merged[0];
  if (first !== undefined && first.from <= MIN_VISIBLE_SPAN) {
    merged[0] = { from: 0, to: first.to };
  }
  const last = merged[merged.length - 1];
  if (last !== undefined && last.to >= lastParameter - MIN_VISIBLE_SPAN) {
    merged[merged.length - 1] = { from: last.from, to: lastParameter };
  }
  return merged;
}

/**
 * The stretches of a stroke that remain visible, given cuts already in canonical form (see
 * {@link normalizeCuts}). With no cuts this is the whole stroke, `[{ from: 0, to: count - 1 }]`.
 */
export function visibleIntervals(
  sampleCount: number,
  normalizedCuts: readonly CutInterval[],
): CutInterval[] {
  const lastParameter = Math.max(0, sampleCount - 1);
  if (sampleCount <= 0) {
    return [];
  }
  if (normalizedCuts.length === 0) {
    return [{ from: 0, to: lastParameter }];
  }
  if (lastParameter === 0) {
    return [];
  }
  const visible: CutInterval[] = [];
  let cursor = 0;
  for (const cut of normalizedCuts) {
    if (cut.from - cursor > MIN_VISIBLE_SPAN) {
      visible.push({ from: cursor, to: cut.from });
    }
    cursor = Math.max(cursor, cut.to);
  }
  if (lastParameter - cursor > MIN_VISIBLE_SPAN) {
    visible.push({ from: cursor, to: lastParameter });
  }
  return visible;
}

/** True when nothing of the stroke remains visible. */
export function isFullyCut(sampleCount: number, normalizedCuts: readonly CutInterval[]): boolean {
  return visibleIntervals(sampleCount, normalizedCuts).length === 0;
}
