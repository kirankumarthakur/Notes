import type { Stroke } from '@inkleaf/core';

/** What handwriting should be converted to. */
export type RecognitionTarget = 'text' | 'latex' | 'typst';

/**
 * The port to a handwriting recogniser. No engine is bundled; a platform API or a model can be
 * plugged in behind this without touching the tools.
 */
export interface InkRecognizer {
  /** Targets this recogniser can produce. */
  readonly targets: readonly RecognitionTarget[];

  /**
   * Converts strokes, given in the order they were written, to source text for `target`.
   * Resolves with `null` when nothing was recognised.
   */
  recognize(strokes: readonly Stroke[], target: RecognitionTarget): Promise<string | null>;
}
