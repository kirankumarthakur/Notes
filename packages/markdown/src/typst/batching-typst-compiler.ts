import type {
  TypstCompileOptions,
  TypstCompiler,
  TypstFailure,
  TypstFragment,
  TypstRendering,
  TypstResult,
} from './typst-compiler';
import { TypstUnavailableError } from './typst-compiler';
import type { TypstFragmentPages } from './typst-document';
import { buildTypstDocument, STRUT_HEIGHT_EM } from './typst-document';
import type { TypstEngine, TypstPageSize } from './typst-engine';
import { extractSvgPages } from './typst-svg-pages';

/** Slack, in points, for page sizes that went through single-precision floats. */
const MEASUREMENT_TOLERANCE_PT = 0.01;
const EM_DECIMALS = 4;

/**
 * A {@link TypstCompiler} over a {@link TypstEngine} that compiles whole documents.
 *
 * All fragments of one call are typeset as one document, a page per fragment, because a compile
 * has a fixed cost that dwarfs the cost of one more formula. If that document does not compile,
 * the fragments are compiled one by one, so that a single bad fragment fails alone.
 *
 * The engine is loaded on first use. If loading fails the call rejects with
 * {@link TypstUnavailableError} and the next call tries again. Calls run one at a time, in
 * order. Needs a DOM, to cut the pages out of the engine's SVG.
 */
export class BatchingTypstCompiler implements TypstCompiler {
  private engine: Promise<TypstEngine> | null = null;
  private lastCall: Promise<unknown> = Promise.resolve();
  private isDestroyed = false;

  constructor(private readonly loadEngine: () => Promise<TypstEngine>) {}

  /** Loads the engine ahead of the first compile, e.g. so it is cached for offline use. */
  async preload(): Promise<void> {
    await this.getEngine();
  }

  compile(
    fragments: readonly TypstFragment[],
    options: TypstCompileOptions,
  ): Promise<TypstResult[]> {
    // The engine holds one document at a time, so calls must not interleave.
    const call = this.lastCall.then(() => this.compileInTurn(fragments, options));
    this.lastCall = call.catch(() => undefined);
    return call;
  }

  /** Releases the engine. Later calls reject. */
  destroy(): void {
    this.isDestroyed = true;
    const engine = this.engine;
    this.engine = null;
    engine?.then(
      (loaded) => loaded.destroy(),
      () => undefined,
    );
  }

  private async compileInTurn(
    fragments: readonly TypstFragment[],
    options: TypstCompileOptions,
  ): Promise<TypstResult[]> {
    // Built first so that unusable options are reported even when there is nothing to compile.
    buildTypstDocument([], options);
    if (fragments.length === 0) return [];

    const engine = await this.getEngine();
    const together = await this.compileTogether(engine, fragments, options);
    if (Array.isArray(together)) return together;
    if (fragments.length === 1) return [together];

    const results: TypstResult[] = [];
    for (const fragment of fragments) {
      const alone = await this.compileTogether(engine, [fragment], options);
      results.push(Array.isArray(alone) ? (alone[0] ?? unexpectedOutput('no result')) : alone);
    }
    return results;
  }

  /** Compiles fragments as one document: a rendering for each, or why the document failed. */
  private async compileTogether(
    engine: TypstEngine,
    fragments: readonly TypstFragment[],
    options: TypstCompileOptions,
  ): Promise<TypstRendering[] | TypstFailure> {
    const document = buildTypstDocument(fragments, options);
    let output;
    try {
      output = await engine.compileDocument(document.source);
    } catch (error) {
      // A trap leaves the WASM instance in an unknown state; start over with a fresh one.
      this.discardEngine(engine);
      throw new TypstUnavailableError(`The Typst compiler failed: ${describe(error)}`, {
        cause: error,
      });
    }
    if (!output.ok) return { ok: false, diagnostics: output.diagnostics };
    if (output.pages.length !== document.pageCount) {
      return {
        ok: false,
        diagnostics: ['Page breaks and page settings are not supported in a fragment'],
      };
    }

    try {
      const renderPages = document.fragmentPages.map((pages) => pages.renderPage);
      const svgs = extractSvgPages(
        output.svg,
        renderPages.map((page) => ({ page, ...pageSize(output.pages, page) })),
      );
      return document.fragmentPages.map((pages, index) =>
        toRendering(svgs[index] ?? '', pages, output.pages, options.fontSizePx),
      );
    } catch (error) {
      return unexpectedOutput(describe(error));
    }
  }

  private getEngine(): Promise<TypstEngine> {
    if (this.isDestroyed) {
      return Promise.reject(new TypstUnavailableError('The Typst compiler was destroyed'));
    }
    if (this.engine === null) {
      const loading: Promise<TypstEngine> = this.loadEngine().catch((error: unknown) => {
        // Forget the failure so that the next call retries, e.g. once the device is online.
        if (this.engine === loading) this.engine = null;
        if (error instanceof TypstUnavailableError) throw error;
        throw new TypstUnavailableError(`Typst could not be loaded: ${describe(error)}`, {
          cause: error,
        });
      });
      this.engine = loading;
    }
    return this.engine;
  }

  private discardEngine(engine: TypstEngine): void {
    this.engine = null;
    engine.destroy();
  }
}

function toRendering(
  svg: string,
  pages: TypstFragmentPages,
  sizes: readonly TypstPageSize[],
  fontSizePx: number,
): TypstRendering {
  // The document sets one point per CSS pixel, so points divided by the font size are em.
  const size = pageSize(sizes, pages.renderPage);
  const baselinePt =
    pages.strutPage === null
      ? null
      : measureBaseline(size.heightPt, pageSize(sizes, pages.strutPage).heightPt, fontSizePx);
  return {
    ok: true,
    svg,
    widthEm: roundEm(size.widthPt / fontSizePx),
    heightEm: roundEm(size.heightPt / fontSizePx),
    baselineEm: baselinePt === null ? null : roundEm(baselinePt / fontSizePx),
  };
}

/**
 * Derives the baseline of an inline fragment from its strut page. On that page the fragment
 * shares a line with a zero-width box of known height standing on the baseline, taller than the
 * fragment: the line then rises exactly the strut's height above the baseline, and whatever the
 * page is taller than the strut is the fragment's descent.
 */
function measureBaseline(
  heightPt: number,
  strutPageHeightPt: number,
  fontSizePx: number,
): number | null {
  const strutHeightPt = STRUT_HEIGHT_EM * fontSizePx;
  // A fragment as tall as the strut may rise above it, and then the strut measures nothing.
  if (heightPt >= strutHeightPt - MEASUREMENT_TOLERANCE_PT) return null;
  const descentPt = strutPageHeightPt - strutHeightPt;
  const baselinePt = heightPt - descentPt;
  const isPlausible =
    descentPt >= -MEASUREMENT_TOLERANCE_PT && baselinePt >= -MEASUREMENT_TOLERANCE_PT;
  if (!isPlausible) return null;
  return Math.min(heightPt, Math.max(0, baselinePt));
}

function pageSize(sizes: readonly TypstPageSize[], page: number): TypstPageSize {
  const size = sizes[page];
  if (size === undefined) throw new Error(`The Typst engine reported no size for page ${page}`);
  return size;
}

function roundEm(value: number): number {
  const scale = 10 ** EM_DECIMALS;
  return Math.round(value * scale) / scale;
}

function unexpectedOutput(detail: string): TypstFailure {
  return { ok: false, diagnostics: [`The Typst output could not be read: ${detail}`] };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
