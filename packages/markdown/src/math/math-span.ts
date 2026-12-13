/** Which typesetter interprets `$…$` and `$$…$$`. */
export type MathSyntax = 'latex' | 'typst';

/**
 * A stretch of math found in Markdown source. Offsets are UTF-16 code-unit indices into the
 * source string, so they can be used directly as editor positions.
 */
export interface MathSpan {
  /** `inline` for `$…$`, `display` for `$$…$$`. */
  readonly display: 'inline' | 'display';
  /** Offset of the opening delimiter. */
  readonly from: number;
  /** Offset just past the closing delimiter. */
  readonly to: number;
  /** Offsets of the math body, between the delimiters. */
  readonly bodyFrom: number;
  readonly bodyTo: number;
}
