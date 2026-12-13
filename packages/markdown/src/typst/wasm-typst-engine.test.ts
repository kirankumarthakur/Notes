import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TypstUnavailableError } from './typst-compiler';
import { buildTypstDocument, STRUT_HEIGHT_EM } from './typst-document';
import type { TypstEngine } from './typst-engine';
import { loadWasmTypstEngine } from './wasm-typst-engine';

// This runs the real compiler and renderer. They and the fonts are read from the checkout and
// handed out through `fetch`, the one thing replaced, so the engine's own loading path is used.
const REPOSITORY_ROOT = new URL('../../../../', import.meta.url);
const ASSET_ROOTS: Readonly<Record<string, URL>> = {
  'https://assets.test/compiler.wasm': new URL(
    'node_modules/@myriaddreamin/typst-ts-web-compiler/pkg/typst_ts_web_compiler_bg.wasm',
    REPOSITORY_ROOT,
  ),
  'https://assets.test/renderer.wasm': new URL(
    'node_modules/@myriaddreamin/typst-ts-renderer/pkg/typst_ts_renderer_bg.wasm',
    REPOSITORY_ROOT,
  ),
  'https://assets.test/fonts/': new URL('apps/web/public/typst-fonts/', REPOSITORY_ROOT),
};
const URLS = {
  compilerWasmUrl: 'https://assets.test/compiler.wasm',
  rendererWasmUrl: 'https://assets.test/renderer.wasm',
  fontBaseUrl: 'https://assets.test/fonts',
};
const OPTIONS = { textColor: '#1c1b19', fontSizePx: 16, preamble: '' };

interface FileSystem {
  readFile(path: URL): Promise<Uint8Array<ArrayBuffer>>;
}

const requestedUrls: string[] = [];
const originalFetch = globalThis.fetch;
let engine: TypstEngine;

async function serveFromCheckout(input: RequestInfo | URL): Promise<Response> {
  const url = String(input);
  requestedUrls.push(url);
  const fileSystemModule = 'node:fs/promises';
  const fileSystem = (await import(/* @vite-ignore */ fileSystemModule)) as FileSystem;
  for (const [prefix, root] of Object.entries(ASSET_ROOTS)) {
    if (!url.startsWith(prefix)) continue;
    try {
      const bytes = await fileSystem.readFile(new URL(url.slice(prefix.length), root));
      const type = url.endsWith('.wasm') ? 'application/wasm' : 'font/otf';
      return new Response(bytes, { headers: { 'content-type': type } });
    } catch {
      break;
    }
  }
  return new Response('not found', { status: 404 });
}

beforeAll(async () => {
  globalThis.fetch = serveFromCheckout;
  engine = await loadWasmTypstEngine(URLS);
}, 60_000);

afterAll(() => {
  engine?.destroy();
  globalThis.fetch = originalFetch;
});

describe('loadWasmTypstEngine', () => {
  it('fetches the compiler, the renderer and every font from the given URLs, and nothing else', () => {
    expect(requestedUrls).toContain(URLS.compilerWasmUrl);
    expect(requestedUrls).toContain(URLS.rendererWasmUrl);
    expect(requestedUrls).toContain('https://assets.test/fonts/NewCMMath-Regular.otf');
    expect(requestedUrls.every((url) => url.startsWith('https://assets.test/'))).toBe(true);
  });

  it('compiles a batch document to one page per fragment page, with their sizes', async () => {
    const document = buildTypstDocument(
      [
        { source: 'x', display: 'inline', isMath: true },
        { source: 'sum_(k=1)^n k', display: 'block', isMath: true },
        { source: '= Title\n\nText.', display: 'block', isMath: false },
      ],
      { ...OPTIONS, blockWidthPx: 240 },
    );
    const output = await engine.compileDocument(document.source);
    if (!output.ok) throw new Error(output.diagnostics.join('; '));

    expect(output.pages).toHaveLength(document.pageCount);
    expect(output.svg.match(/<g class="typst-page"/g)).toHaveLength(document.pageCount);
    expect(output.svg).not.toContain('<script');

    const [inline, strut, , markup] = output.pages;
    // An italic x in New Computer Modern at 16pt: its x-height, give or take overshoot.
    expect(inline?.widthPt).toBeCloseTo(9.15, 1);
    expect(inline?.heightPt).toBeCloseTo(7.25, 1);
    // The strut page is the strut plus the descent: for an x, only the overshoot below the line.
    const descentPt = (strut?.heightPt ?? 0) - STRUT_HEIGHT_EM * OPTIONS.fontSizePx;
    expect(descentPt).toBeGreaterThanOrEqual(0);
    expect(descentPt).toBeLessThan(0.5);
    expect(markup?.widthPt).toBeCloseTo(240, 3);
  });

  it('measures a descender as descent', async () => {
    const document = buildTypstDocument(
      [{ source: 'y', display: 'inline', isMath: true }],
      OPTIONS,
    );
    const output = await engine.compileDocument(document.source);
    if (!output.ok) throw new Error(output.diagnostics.join('; '));
    const descentPt = (output.pages[1]?.heightPt ?? 0) - STRUT_HEIGHT_EM * OPTIONS.fontSizePx;
    expect(descentPt).toBeCloseTo(3.28, 1);
    expect((output.pages[0]?.heightPt ?? 0) - descentPt).toBeCloseTo(7.07, 1);
  });

  it('reports invalid Typst as diagnostics that do not mention the wrapper document', async () => {
    const document = buildTypstDocument(
      [{ source: 'undefinedvariable(', display: 'inline', isMath: true }],
      OPTIONS,
    );
    const output = await engine.compileDocument(document.source);
    expect(output.ok).toBe(false);
    if (output.ok) return;
    expect(output.diagnostics.length).toBeGreaterThan(0);
    for (const diagnostic of output.diagnostics) {
      expect(diagnostic).not.toContain('inkleaf');
      expect(diagnostic).not.toContain('\n');
    }
  });

  it('gives Typst source no files, no packages and no network', async () => {
    const attempts = [
      '#read("/etc/passwd")',
      '#image("https://example.com/a.png")',
      '#import "@preview/cetz:0.3.0"',
      '#include "other.typ"',
    ];
    const before = requestedUrls.length;
    for (const source of attempts) {
      const document = buildTypstDocument([{ source, display: 'block', isMath: false }], OPTIONS);
      const output = await engine.compileDocument(document.source);
      expect(output.ok, source).toBe(false);
    }
    expect(requestedUrls).toHaveLength(before);
  });

  it('keeps working after a failed document', async () => {
    const document = buildTypstDocument(
      [{ source: 'a + b', display: 'inline', isMath: true }],
      OPTIONS,
    );
    expect((await engine.compileDocument(document.source)).ok).toBe(true);
  });

  it('rejects with TypstUnavailableError naming the file that is missing', async () => {
    const loading = loadWasmTypstEngine({ ...URLS, fontBaseUrl: 'https://assets.test/no-fonts/' });
    await expect(loading).rejects.toBeInstanceOf(TypstUnavailableError);
    await expect(loading).rejects.toThrow(/font .* \(HTTP 404\)/);
  });
});
