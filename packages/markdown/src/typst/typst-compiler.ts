/** How a Typst fragment is laid out. */
export type TypstDisplay = 'inline' | 'block';

export interface TypstFragment {
  /**
   * Typst source. For math fragments (from `$…$` or `$$…$$`) this is the math body, without
   * delimiters; for fenced ```` ```typst ```` blocks it is full Typst markup.
   */
  readonly source: string;
  readonly display: TypstDisplay;
  /** True when `source` is a math body that must be wrapped in `$ … $` before compiling. */
  readonly isMath: boolean;
}

/** Everything besides the fragment that affects its output; all of it is part of the cache key. */
export interface TypstCompileOptions {
  /**
   * CSS colour for text, in hex (`#1c1b19`) or `rgb()`/`rgba()` notation — the forms
   * `getComputedStyle` reports. Typst output cannot inherit the page's colour.
   */
  readonly textColor: string;
  /** Font size the surrounding text is set in, in CSS pixels. */
  readonly fontSizePx: number;
  /** Notebook-wide Typst source prepended to every fragment. */
  readonly preamble: string;
  /**
   * Width, in CSS pixels, that block markup fragments (fenced `typst` blocks) are laid out in,
   * so that their paragraphs wrap. Without it such a fragment is as wide as its content and
   * never wraps. Math fragments are always as wide as their content.
   */
  readonly blockWidthPx?: number;
}

/** A compiled fragment. Lengths are in em of the surrounding text so the result scales with it. */
export interface TypstRendering {
  readonly ok: true;
  /** A standalone SVG document, sized to its content. Show it with `<img>`, never inline. */
  readonly svg: string;
  readonly widthEm: number;
  readonly heightEm: number;
  /**
   * Distance from the top of the SVG down to the text baseline, or `null` if unknown. Block
   * fragments have no baseline to align and always report `null`.
   */
  readonly baselineEm: number | null;
}

export interface TypstFailure {
  readonly ok: false;
  /** The compiler's diagnostics, one message per entry. */
  readonly diagnostics: readonly string[];
}

export type TypstResult = TypstRendering | TypstFailure;

/**
 * The port to a Typst compiler. The WASM-backed adapter loads lazily on first use; tests use a
 * fake.
 */
export interface TypstCompiler {
  /**
   * Compiles fragments, returning one result per fragment in order. Never rejects for invalid
   * Typst — that is a {@link TypstFailure}. Rejects with {@link TypstUnavailableError} if the
   * compiler itself cannot load, and with `RangeError` for options that are not usable (a colour
   * it cannot read, a font size that is not positive).
   */
  compile(
    fragments: readonly TypstFragment[],
    options: TypstCompileOptions,
  ): Promise<TypstResult[]>;
}

/** The compiler could not be loaded (offline on first use, missing fonts, unsupported browser). */
export class TypstUnavailableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'TypstUnavailableError';
  }
}

/** Font files the WASM compiler needs, served by the app under its Typst font base URL. */
export const TYPST_FONT_FILES: readonly string[] = [
  'DejaVuSansMono-Bold.ttf',
  'DejaVuSansMono.ttf',
  'LibertinusSerif-Bold.otf',
  'LibertinusSerif-BoldItalic.otf',
  'LibertinusSerif-Italic.otf',
  'LibertinusSerif-Regular.otf',
  'NewCM10-Bold.otf',
  'NewCM10-Italic.otf',
  'NewCM10-Regular.otf',
  'NewCMMath-Bold.otf',
  'NewCMMath-Book.otf',
  'NewCMMath-Regular.otf',
];
