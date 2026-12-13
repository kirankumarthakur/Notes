/**
 * `@inkleaf/markdown` — typesetting. The math scanner and the typesetters are shared by the
 * live-preview editor and the HTML export, so a formula is found and looks the same in both.
 */

export * from './math/math-span';
export { matchMathSpan, scanMathSpans } from './math/math-scanner';
export { parseLatexMacros, typesetLatex } from './math/latex-typesetter';
export type { LatexMacroReport, LatexTypesetOptions } from './math/latex-typesetter';

export * from './typst/typst-compiler';
export { TypstCache } from './typst/typst-cache';
export type { TypstCacheOptions } from './typst/typst-cache';
export { createWasmTypstCompiler, WasmTypstCompiler } from './typst/wasm-typst-compiler';
export type { WasmTypstAssetUrls } from './typst/wasm-typst-engine';
export { BatchingTypstCompiler } from './typst/batching-typst-compiler';
export type { TypstDocumentOutput, TypstEngine, TypstPageSize } from './typst/typst-engine';
export { FakeTypstCompiler } from './typst/fake-typst-compiler';
export type { FakeTypstCall, FakeTypstCompilerOptions } from './typst/fake-typst-compiler';
export { typstResultToHtml, typstSvgDataUrl } from './typst/typst-html';
export type { TypstHtmlContext } from './typst/typst-html';

export { createMarkdownHtmlRenderer } from './html/markdown-html-renderer';
export type {
  MarkdownBlockOptions,
  MarkdownHtmlRenderer,
  MarkdownHtmlRendererOptions,
} from './html/markdown-html-renderer';
export { classifyLinkTarget } from './html/link-target';
export type { LinkTarget } from './html/link-target';
export {
  HIGHLIGHT_LANGUAGES,
  highlightCode,
  loadHighlightLanguages,
  resolveHighlightLanguage,
} from './html/highlight';
