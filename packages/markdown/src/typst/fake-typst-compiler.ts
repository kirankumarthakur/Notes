import { escapeHtml } from '../html-escape';
import type {
  TypstCompileOptions,
  TypstCompiler,
  TypstFragment,
  TypstResult,
} from './typst-compiler';
import { TypstUnavailableError } from './typst-compiler';

export interface FakeTypstCompilerOptions {
  /**
   * Decides which fragments fail: return the diagnostics for one that should, or `null`. By
   * default every fragment compiles.
   */
  readonly diagnose?: (fragment: TypstFragment) => readonly string[] | null;
}

/** One recorded call to {@link FakeTypstCompiler.compile}. */
export interface FakeTypstCall {
  readonly fragments: readonly TypstFragment[];
  readonly options: TypstCompileOptions;
}

const INLINE_HEIGHT_EM = 1;
const INLINE_BASELINE_EM = 0.8;
const BLOCK_HEIGHT_EM = 2;
const CHARACTER_WIDTH_EM = 0.5;

/**
 * The in-memory {@link TypstCompiler} for tests. It typesets nothing: each fragment becomes a
 * box whose width grows with the length of its source, so output is deterministic and sizes are
 * easy to predict (`0.5em` per character; inline fragments are `1em` tall with the baseline at
 * `0.8em`, block fragments `2em` tall with none).
 */
export class FakeTypstCompiler implements TypstCompiler {
  /** Every call made so far, oldest first. */
  readonly calls: FakeTypstCall[] = [];
  /** While true, {@link compile} rejects as a compiler that cannot load would. */
  isUnavailable = false;

  constructor(private readonly options: FakeTypstCompilerOptions = {}) {}

  async compile(
    fragments: readonly TypstFragment[],
    options: TypstCompileOptions,
  ): Promise<TypstResult[]> {
    this.calls.push({ fragments: [...fragments], options });
    if (this.isUnavailable) throw new TypstUnavailableError('The fake Typst compiler is offline');
    return fragments.map((fragment) => this.compileFragment(fragment, options));
  }

  private compileFragment(fragment: TypstFragment, options: TypstCompileOptions): TypstResult {
    const diagnostics = this.options.diagnose?.(fragment) ?? null;
    if (diagnostics !== null) return { ok: false, diagnostics };

    const isInline = fragment.display === 'inline';
    const widthEm = Math.max(1, fragment.source.length) * CHARACTER_WIDTH_EM;
    const heightEm = isInline ? INLINE_HEIGHT_EM : BLOCK_HEIGHT_EM;
    const widthPx = widthEm * options.fontSizePx;
    const heightPx = heightEm * options.fontSizePx;
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${widthPx} ${heightPx}" ` +
      `width="${widthPx}" height="${heightPx}">` +
      `<rect width="${widthPx}" height="${heightPx}" fill="none" stroke="${escapeHtml(options.textColor)}"/>` +
      `<title>${escapeHtml(fragment.source)}</title></svg>`;
    return { ok: true, svg, widthEm, heightEm, baselineEm: isInline ? INLINE_BASELINE_EM : null };
  }
}
