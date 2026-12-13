import { BatchingTypstCompiler } from './batching-typst-compiler';
import type { WasmTypstAssetUrls } from './wasm-typst-engine';

/**
 * The {@link TypstCompiler} that runs Typst in the browser, in WebAssembly, through
 * `@myriaddreamin/typst.ts`.
 *
 * Nothing is fetched until the first `compile()` (or `preload()`): the library is imported
 * dynamically, then the compiler and renderer WASM and the fonts named by `TYPST_FONT_FILES` are
 * fetched from the URLs given here. A first compile takes a few hundred milliseconds, later ones
 * a few.
 *
 * Typst runs on the calling thread and its language has unbounded loops, so a fragment such as
 * `#while true {}` never returns. Wrap this compiler in a `TypstCache` so that nothing is
 * compiled twice.
 */
export class WasmTypstCompiler extends BatchingTypstCompiler {
  constructor(urls: WasmTypstAssetUrls) {
    // Imported lazily as well, so that constructing a compiler pulls in nothing.
    super(async () => (await import('./wasm-typst-engine')).loadWasmTypstEngine(urls));
  }
}

/** Creates the WASM-backed Typst compiler; see {@link WasmTypstCompiler}. */
export function createWasmTypstCompiler(urls: WasmTypstAssetUrls): WasmTypstCompiler {
  return new WasmTypstCompiler(urls);
}
