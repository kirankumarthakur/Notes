import katex from 'katex';
import { escapeHtml } from '../html-escape';
import { LruCache } from '../lru-cache';

/** Options for {@link typesetLatex}. */
export interface LatexTypesetOptions {
  /** `true` for `$$…$$` (a centred block in display style), `false` for `$…$`. */
  readonly displayMode: boolean;
  /**
   * Notebook-wide macro definitions as TeX source: `\newcommand`, `\renewcommand`, `\def` and
   * `\gdef`, one definition starting per line. Parsed once per distinct source and cached.
   */
  readonly macros?: string;
}

/** What {@link parseLatexMacros} found in a macro source. */
export interface LatexMacroReport {
  /** The control sequences the source defines, e.g. `\R`. */
  readonly names: readonly string[];
  /** KaTeX's message for each definition it could not read; empty if the source is sound. */
  readonly errors: readonly string[];
}

/**
 * User-specified sizes (`\rule{…}{…}`, `\kern…`) are capped to this many em, so a formula another
 * replica wrote cannot cover the page.
 */
const MAX_SIZE_EM = 100;
const ERROR_COLOR = '#cc0000';
const MACRO_SOURCE_CACHE_ENTRIES = 8;
const OUTPUT_CACHE_ENTRIES = 512;

const DEFINITION_START =
  /^\s*\\(?:newcommand|renewcommand|providecommand|def|gdef|edef|xdef|let|global|long)(?![A-Za-z])/;

type MacroTable = Record<string, string | object>;

interface ParsedMacros {
  readonly table: MacroTable;
  readonly errors: readonly string[];
}

const NO_MACROS: ParsedMacros = { table: {}, errors: [] };
const parsedMacrosBySource = new LruCache<string, ParsedMacros>(MACRO_SOURCE_CACHE_ENTRIES);
const outputByInput = new LruCache<string, string>(OUTPUT_CACHE_ENTRIES);

/**
 * Typesets LaTeX math to HTML with KaTeX. The result needs KaTeX's stylesheet and fonts on the
 * page it is inserted into.
 *
 * The source is untrusted: commands that could inject markup, links, styles or remote resources
 * (`\href`, `\url`, `\includegraphics`, `\htmlClass`, …) are refused, in the formula and in
 * macros alike. A formula KaTeX cannot parse comes back as its source in an error colour, with
 * the parser's message as its tooltip (`<span class="katex-error" title="…">`); an undefined
 * command is shown in the same colour inside an otherwise typeset formula. Never throws.
 */
export function typesetLatex(source: string, options: LatexTypesetOptions): string {
  const macroSource = options.macros ?? '';
  const cacheKey = `${options.displayMode ? 'display' : 'inline'}\u0000${macroSource}\u0000${source}`;
  const cached = outputByInput.get(cacheKey);
  if (cached !== undefined) return cached;

  let html: string;
  try {
    html = katex.renderToString(source, {
      displayMode: options.displayMode,
      throwOnError: false,
      errorColor: ERROR_COLOR,
      trust: false,
      strict: 'ignore',
      maxSize: MAX_SIZE_EM,
      // KaTeX writes `\gdef`s back into the table it is given; the copy keeps one formula's
      // definitions from leaking into the next.
      macros: { ...parseMacros(macroSource).table },
    });
  } catch (error) {
    // With throwOnError off KaTeX reports parse errors itself; this is anything else it throws.
    html = renderErrorHtml(source, describeError(error));
  }
  outputByInput.set(cacheKey, html);
  return html;
}

/**
 * Checks a macro source, for a settings screen to show what it defines and what it gets wrong.
 * A definition KaTeX rejects (a syntax error, or `\\newcommand` of a name that already exists, such
 * as KaTeX's own `\\R`) is skipped; the others still take effect in {@link typesetLatex}.
 */
export function parseLatexMacros(macroSource: string): LatexMacroReport {
  const parsed = parseMacros(macroSource);
  return { names: Object.keys(parsed.table), errors: parsed.errors };
}

function parseMacros(macroSource: string): ParsedMacros {
  if (macroSource.trim() === '') return NO_MACROS;
  const cached = parsedMacrosBySource.get(macroSource);
  if (cached !== undefined) return cached;

  const table: MacroTable = {};
  const errors: string[] = [];
  // Each statement is read on its own so that one bad definition costs only itself.
  for (const statement of splitMacroStatements(macroSource)) {
    try {
      // In the global group, top-level \def and \newcommand persist into `table` like \gdef.
      katex.renderToString(statement, {
        throwOnError: true,
        globalGroup: true,
        trust: false,
        strict: 'ignore',
        macros: table,
      });
    } catch (caught) {
      errors.push(describeError(caught));
    }
  }
  const parsed: ParsedMacros = { table, errors };
  parsedMacrosBySource.set(macroSource, parsed);
  return parsed;
}

/**
 * Splits a macro source into definitions: a statement starts at each line that begins with a
 * defining command, and the lines up to the next such line belong to it, so a body may wrap.
 */
function splitMacroStatements(macroSource: string): string[] {
  const statements: string[] = [];
  let current: string[] = [];
  for (const line of macroSource.split('\n')) {
    if (DEFINITION_START.test(line) && current.length > 0) {
      statements.push(current.join('\n'));
      current = [];
    }
    current.push(line);
  }
  statements.push(current.join('\n'));
  return statements.filter((statement) => statement.trim() !== '');
}

function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/^KaTeX parse error: /, '');
}

function renderErrorHtml(source: string, message: string): string {
  return `<span class="katex-error" title="${escapeHtml(message)}" style="color:${ERROR_COLOR}">${escapeHtml(source)}</span>`;
}
