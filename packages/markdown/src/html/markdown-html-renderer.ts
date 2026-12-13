import MarkdownIt from 'markdown-it';
import type { Token } from 'markdown-it';
import { escapeHtml } from '../html-escape';
import { typesetLatex } from '../math/latex-typesetter';
import { scanMathSpans } from '../math/math-scanner';
import type { MathSyntax } from '../math/math-span';
import type {
  TypstCompileOptions,
  TypstCompiler,
  TypstDisplay,
  TypstFragment,
} from '../typst/typst-compiler';
import { typstResultToHtml } from '../typst/typst-html';
import { highlightCode, loadHighlightLanguages, resolveHighlightLanguage } from './highlight';
import { createLinkRule } from './link-rule';
import { classifyLinkTarget } from './link-target';
import { protectMath } from './math-placeholders';
import { MATH_DISPLAY, MATH_INLINE, restoreMath } from './math-rule';
import type { ImageUnavailableReason, RenderState } from './render-state';
import { asRenderState, createRenderState } from './render-state';
import { markTaskLists } from './task-list-rule';

/** Notebook-level inputs to {@link createMarkdownHtmlRenderer}. */
export interface MarkdownHtmlRendererOptions {
  /**
   * Turns the hash of an `asset:<sha256>` reference into a URL the output can load it from, or
   * `null` if the asset is unavailable. May be asynchronous; called once per distinct asset.
   */
  readonly resolveAssetUrl: (assetHash: string) => string | null | Promise<string | null>;
  /**
   * Turns the page id of an `inkleaf:page/<pageId>` link into the `href` to emit, or `null` if
   * there is no such page (the link is then rendered as plain text).
   */
  readonly resolvePageLink: (pageId: string) => string | null;
  /** Whether `http(s)` images may be loaded. If not they are rendered as their description. */
  readonly allowRemoteImages: boolean;
  /** KaTeX macro definitions, as TeX source. */
  readonly latexMacros?: string;
  /**
   * The Typst compiler and the options to compile with. Without it, Typst math and fenced
   * `typst` blocks are shown as their source.
   */
  readonly typst?: {
    readonly compiler: TypstCompiler;
    readonly options: TypstCompileOptions;
  };
}

/** What varies from one text block to the next. */
export interface MarkdownBlockOptions {
  /** Which typesetter interprets the block's `$…$` and `$$…$$`. */
  readonly mathSyntax: MathSyntax;
}

/** Renders the Markdown of text blocks to HTML, for export and print. */
export interface MarkdownHtmlRenderer {
  /**
   * Renders one text block. The result is a string of HTML that is safe to insert into a page
   * whatever the Markdown contains; it needs KaTeX's stylesheet, and styles of the host's
   * choosing for the classes named in {@link createMarkdownHtmlRenderer}.
   *
   * Rejects only if `resolveAssetUrl` does.
   */
  render(source: string, block: MarkdownBlockOptions): Promise<string>;
}

const TYPST_FENCE_LANGUAGES = new Set(['typst', 'typ']);

const IMAGE_UNAVAILABLE_TITLES: Readonly<Record<ImageUnavailableReason, string>> = {
  remote: 'Remote image not loaded',
  missing: 'Image not available',
  invalid: 'Image address not supported',
};

/**
 * Creates a Markdown → HTML renderer: CommonMark with tables, strikethrough, task lists, bare
 * `http(s)` URLs as links, math, and highlighted code.
 *
 * - **Math** is found by {@link scanMathSpans} — the same rules the editor uses — before Markdown
 *   is parsed, so Markdown syntax inside a formula is left alone. LaTeX goes through
 *   {@link typesetLatex}; Typst (the block's `$…$` when its syntax is `typst`, and every fenced
 *   `typst` block) is compiled in one batch before rendering and shown as `<img>`.
 * - **A line break in the source is a line break in the output**, as in the editor, where a text
 *   block shows its lines as typed.
 * - **Untrusted input.** Raw HTML is not interpreted. Link destinations are allow-listed (see
 *   {@link classifyLinkTarget}); a link that may not be followed becomes
 *   `<span class="broken-link">`. Images come from assets, embedded raster data or, if allowed,
 *   the web; any other is rendered as `<span class="image-unavailable" data-reason="…">` holding
 *   its description. Compiler diagnostics and all other text are escaped.
 *
 * Classes the output uses besides KaTeX's and highlight.js's: `page-link`, `broken-link`,
 * `image-unavailable`, `task-list-item`, `task-list-item-checkbox`, `contains-task-list`,
 * `typst-image`, `typst-display`, `typst-block`, `typst-error`, `math-source`.
 */
export function createMarkdownHtmlRenderer(
  options: MarkdownHtmlRendererOptions,
): MarkdownHtmlRenderer {
  const markdown = createParser(options);

  return {
    async render(source, block) {
      const state = createRenderState(protectMath(source, scanMathSpans(source)), block.mathSyntax);
      const tokens = markdown.parse(state.math.text, state);
      await Promise.all([
        resolveAssets(state, options),
        compileTypst(tokens, state, options),
        loadHighlightLanguages(fenceLanguages(tokens)),
      ]);
      return markdown.renderer.render(tokens, markdown.options, state);
    },
  };
}

function createParser(options: MarkdownHtmlRendererOptions): MarkdownIt {
  const markdown = new MarkdownIt({ html: false, breaks: true, linkify: true, typographer: false });
  // Only text that spells out its scheme is linked; `example.com` in a sentence stays text.
  markdown.linkify.set({ fuzzyLink: false, fuzzyEmail: false, fuzzyIP: false });
  // markdown-it drops a destination that fails this; the link rule then finds it empty.
  markdown.validateLink = (url) => classifyLinkTarget(url).kind !== 'forbidden';

  // After markdown-it's own core rules, so that text tokens are final when math is put back.
  markdown.core.ruler.push('inkleaf_math', restoreMath);
  markdown.core.ruler.push('inkleaf_task_lists', markTaskLists);
  markdown.core.ruler.push('inkleaf_links', createLinkRule(options));

  const renderMath = (tokens: Token[], index: number, _: unknown, env: unknown): string =>
    renderMathToken(tokens[index], asRenderState(env), options);
  markdown.renderer.rules[MATH_INLINE] = renderMath;
  markdown.renderer.rules[MATH_DISPLAY] = renderMath;
  markdown.renderer.rules.fence = (tokens, index, _, env) =>
    renderFence(tokens[index], asRenderState(env));
  markdown.renderer.rules.image = (tokens, index, renderOptions, env, renderer) => {
    const token = tokens[index];
    if (token === undefined) return '';
    const description = renderer.renderInlineAsText(token.children ?? [], renderOptions, env);
    return renderImage(token, description, asRenderState(env));
  };
  return markdown;
}

async function resolveAssets(
  state: RenderState,
  options: MarkdownHtmlRendererOptions,
): Promise<void> {
  const urlByHash = new Map<string, Promise<string | null>>();
  await Promise.all(
    state.assetReferences.map(async (reference) => {
      let url = urlByHash.get(reference.assetHash);
      if (url === undefined) {
        url = Promise.resolve(options.resolveAssetUrl(reference.assetHash));
        urlByHash.set(reference.assetHash, url);
      }
      reference.resolve(await url);
    }),
  );
}

/** Compiles every Typst fragment of the block in one batch and files the results by token. */
async function compileTypst(
  tokens: readonly Token[],
  state: RenderState,
  options: MarkdownHtmlRendererOptions,
): Promise<void> {
  const owners: Token[] = [];
  const fragments: TypstFragment[] = [];
  const visit = (token: Token): void => {
    if (token.type === 'fence' && isTypstFence(token)) {
      owners.push(token);
      fragments.push({ source: token.content, display: 'block', isMath: false });
    } else if (isMathToken(token) && state.mathSyntax === 'typst') {
      owners.push(token);
      fragments.push({ source: token.content, display: typstDisplay(token), isMath: true });
    }
    token.children?.forEach(visit);
  };
  tokens.forEach(visit);
  if (fragments.length === 0) return;

  if (options.typst === undefined) {
    state.typstUnavailableReason = 'Typst is not available';
    return;
  }
  try {
    const results = await options.typst.compiler.compile(fragments, options.typst.options);
    owners.forEach((owner, index) => {
      const result = results[index];
      if (result !== undefined) state.typstResults.set(owner, result);
    });
  } catch (error) {
    // The rest of the block is still worth rendering; its Typst is shown as source.
    state.typstUnavailableReason = error instanceof Error ? error.message : String(error);
  }
}

function fenceLanguages(tokens: readonly Token[]): string[] {
  const languages: string[] = [];
  for (const token of tokens) {
    const language = token.type === 'fence' ? resolveHighlightLanguage(fenceInfo(token)) : null;
    if (language !== null) languages.push(language);
  }
  return languages;
}

function renderMathToken(
  token: Token | undefined,
  state: RenderState,
  options: MarkdownHtmlRendererOptions,
): string {
  if (token === undefined) return '';
  const isDisplay = token.type === MATH_DISPLAY;
  if (state.mathSyntax === 'latex') {
    return typesetLatex(token.content, {
      displayMode: isDisplay,
      ...(options.latexMacros === undefined ? {} : { macros: options.latexMacros }),
    });
  }
  const result = state.typstResults.get(token);
  const source = `${token.markup}${token.content}${token.markup}`;
  if (result === undefined) {
    const reason = state.typstUnavailableReason ?? 'Typst is not available';
    return `<code class="math-source" title="${escapeHtml(reason)}">${escapeHtml(source)}</code>`;
  }
  return typstResultToHtml(result, { display: typstDisplay(token), source: token.content });
}

function renderFence(token: Token | undefined, state: RenderState): string {
  if (token === undefined) return '';
  const typstResult = state.typstResults.get(token);
  if (typstResult !== undefined) {
    const typeset = typstResultToHtml(typstResult, {
      display: 'block',
      source: token.content.trimEnd(),
    });
    // A failed block keeps its source in view, under the diagnostics.
    const source = typstResult.ok ? '' : `<pre><code>${escapeHtml(token.content)}</code></pre>`;
    return `<div class="typst-block">${typeset}${source}</div>\n`;
  }

  // The class is one of a fixed set of names, never text from the info string.
  const language = resolveHighlightLanguage(fenceInfo(token));
  const highlighted = language === null ? null : highlightCode(token.content, language);
  const classAttribute = language === null ? '' : ` class="hljs language-${language}"`;
  return `<pre><code${classAttribute}>${highlighted ?? escapeHtml(token.content)}</code></pre>\n`;
}

function renderImage(token: Token, description: string, state: RenderState): string {
  const reason = state.unavailableImages.get(token);
  if (reason !== undefined) {
    return (
      `<span class="image-unavailable" data-reason="${reason}" ` +
      `title="${escapeHtml(IMAGE_UNAVAILABLE_TITLES[reason])}">${escapeHtml(description)}</span>`
    );
  }
  const attributes = [`src="${escapeHtml(token.attrGet('src') ?? '')}"`];
  attributes.push(`alt="${escapeHtml(description)}"`);
  for (const name of ['title', 'referrerpolicy']) {
    const value = token.attrGet(name);
    if (value !== null) attributes.push(`${name}="${escapeHtml(value)}"`);
  }
  return `<img ${attributes.join(' ')}>`;
}

function isMathToken(token: Token): boolean {
  return token.type === MATH_INLINE || token.type === MATH_DISPLAY;
}

function typstDisplay(token: Token): TypstDisplay {
  return token.type === MATH_DISPLAY ? 'block' : 'inline';
}

function isTypstFence(token: Token): boolean {
  const language = (fenceInfo(token).split(/\s+/, 1)[0] ?? '').toLowerCase();
  return TYPST_FENCE_LANGUAGES.has(language);
}

function fenceInfo(token: Token): string {
  return token.info.trim();
}
