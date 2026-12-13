/** Which typesetter interprets `$…$` and `$$…$$`. Fenced ```` ```typst ```` blocks always use Typst. */
export type MathSyntax = 'latex' | 'typst';

export interface MarkdownRenderOptions {
  readonly mathSyntax: MathSyntax;
}

export interface RenderedMarkdown {
  /**
   * Safe HTML: produced with raw HTML disabled, so it can be assigned to `innerHTML`.
   *
   * Typst fragments are emitted as placeholders —
   * `<span class="typst-pending" data-typst-source="…" data-typst-display="inline|block">` —
   * because Typst compiles asynchronously in WASM. Pass the container to
   * `hydrateTypst` after inserting the HTML.
   */
  readonly html: string;
  /** True when the HTML contains at least one Typst placeholder. */
  readonly hasTypst: boolean;
}

/** Converts Markdown source to HTML. Synchronous, pure and cheap enough to call on each edit. */
export interface MarkdownRenderer {
  render(source: string, options: MarkdownRenderOptions): RenderedMarkdown;
}

/** How a Typst fragment is laid out. */
export type TypstDisplay = 'inline' | 'block';

export interface TypstFragment {
  /**
   * Typst source. For `inline` and math-`block` fragments coming from `$…$` this is the math
   * body; for fenced blocks it is full Typst markup.
   */
  readonly source: string;
  readonly display: TypstDisplay;
  /** True when `source` is a math body that must be wrapped in `$ … $` before compiling. */
  readonly isMath: boolean;
}

/**
 * The port to a Typst compiler. The WASM-backed adapter is loaded lazily; tests use a fake.
 */
export interface TypstCompiler {
  /**
   * Compiles one fragment to a standalone SVG document string, sized to its content.
   * @throws TypstCompileError with the compiler's diagnostics when the source is invalid.
   */
  compileToSvg(fragment: TypstFragment): Promise<string>;
}

export class TypstCompileError extends Error {
  constructor(
    message: string,
    readonly diagnostics: readonly string[],
  ) {
    super(message);
    this.name = 'TypstCompileError';
  }
}
