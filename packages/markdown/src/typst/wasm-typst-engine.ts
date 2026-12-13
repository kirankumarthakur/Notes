import { TYPST_FONT_FILES, TypstUnavailableError } from './typst-compiler';
import type { TypstDocumentOutput, TypstEngine } from './typst-engine';

/** Where the app serves what the WASM Typst toolchain needs. Only its bundler can know. */
export interface WasmTypstAssetUrls {
  /** URL of `@myriaddreamin/typst-ts-web-compiler/pkg/typst_ts_web_compiler_bg.wasm`. */
  readonly compilerWasmUrl: string;
  /** URL of `@myriaddreamin/typst-ts-renderer/pkg/typst_ts_renderer_bg.wasm`. */
  readonly rendererWasmUrl: string;
  /** Base URL the files named by `TYPST_FONT_FILES` are served under, e.g. `/typst-fonts/`. */
  readonly fontBaseUrl: string;
}

const MAIN_FILE_PATH = '/main.typ';
const MAX_DIAGNOSTIC_LENGTH = 500;

/**
 * Loads the typst.ts compiler and renderer and wraps them as a {@link TypstEngine}.
 *
 * The library is imported dynamically, so neither it nor the WASM it fetches is part of the
 * bundle that imports this module. Fonts and WASM are fetched here rather than by the library so
 * that a missing file is an error with a name on it instead of a silently unusable compiler.
 *
 * The compiler gets an empty in-memory file system and a package registry that knows no
 * packages: Typst source can neither read files nor reach the network.
 *
 * @throws TypstUnavailableError if a font or WASM file cannot be fetched.
 */
export async function loadWasmTypstEngine(urls: WasmTypstAssetUrls): Promise<TypstEngine> {
  const fontBaseUrl = urls.fontBaseUrl.endsWith('/') ? urls.fontBaseUrl : `${urls.fontBaseUrl}/`;
  const [typst, compilerWasm, rendererWasm, fonts] = await Promise.all([
    import('@myriaddreamin/typst.ts'),
    fetchAsset(urls.compilerWasmUrl, 'compiler'),
    fetchAsset(urls.rendererWasmUrl, 'renderer'),
    Promise.all(
      TYPST_FONT_FILES.map(async (file) => {
        const response = await fetchAsset(`${fontBaseUrl}${file}`, `font ${file}`);
        return new Uint8Array(await response.arrayBuffer());
      }),
    ),
  ]);

  const compiler = typst.createTypstCompiler();
  await compiler.init({
    getModule: () => compilerWasm,
    beforeBuild: [
      // `assets: false` keeps the library from fetching its default fonts from a CDN.
      typst.loadFonts(fonts, { assets: false }),
      // An empty in-memory file system and a registry without packages: every read and every
      // import fails with an ordinary Typst error instead of touching disk or network.
      typst.initOptions.withAccessModel(new typst.MemoryAccessModel()),
      typst.initOptions.withPackageRegistry({ resolve: () => undefined }),
    ],
  });
  const renderer = typst.createTypstRenderer();
  await renderer.init({ getModule: () => rendererWasm, beforeBuild: [] });

  return {
    async compileDocument(source: string): Promise<TypstDocumentOutput> {
      compiler.addSource(MAIN_FILE_PATH, source);
      const compiled = await compiler.compile({
        mainFilePath: MAIN_FILE_PATH,
        diagnostics: 'full',
      });
      const artifact = compiled.result;
      if (artifact === undefined) {
        return { ok: false, diagnostics: readDiagnostics(compiled.diagnostics) };
      }
      return renderer.runWithSession(async (session) => {
        renderer.manipulateData({ renderSession: session, action: 'reset', data: artifact });
        const pages = session
          .retrievePagesInfo()
          .map((page) => ({ widthPt: page.width, heightPt: page.height }));
        // The script only serves interaction, which an SVG shown through <img> cannot have.
        const svg = await renderer.renderSvg({
          renderSession: session,
          data_selection: { body: true, defs: true, css: true, js: false },
        });
        return { ok: true, svg, pages };
      });
    },
    destroy(): void {
      // typst.ts exposes no way to free a compiler or renderer; dropping the references to
      // this engine is what lets the WASM memory be collected.
    },
  };
}

async function fetchAsset(url: string, what: string): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url);
  } catch (error) {
    throw new TypstUnavailableError(`The Typst ${what} could not be fetched from ${url}`, {
      cause: error,
    });
  }
  if (!response.ok) {
    throw new TypstUnavailableError(
      `The Typst ${what} could not be fetched from ${url} (HTTP ${response.status})`,
    );
  }
  // A single-page app's fallback route answers 200 with its HTML for a file that is not there.
  if ((response.headers.get('content-type') ?? '').startsWith('text/html')) {
    throw new TypstUnavailableError(`The Typst ${what} is not being served at ${url}`);
  }
  return response;
}

/**
 * Reduces the compiler's diagnostics to error messages fit to show. The entries come from across
 * the WASM boundary, so their shape is checked rather than assumed.
 */
function readDiagnostics(diagnostics: unknown): string[] {
  const entries = Array.isArray(diagnostics) ? diagnostics : [];
  const messages: string[] = [];
  for (const entry of entries) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { severity, message } = entry as { severity?: unknown; message?: unknown };
    // Besides errors there are warnings, and trace entries pointing into the wrapper document.
    if (severity !== 'error' || typeof message !== 'string') continue;
    messages.push(tidyMessage(message));
  }
  return messages.length > 0 ? messages : ['Typst could not compile this'];
}

function tidyMessage(message: string): string {
  // Errors raised in JavaScript callbacks arrive with a stack trace after the first line.
  const firstLine = message.split('\n', 1)[0] ?? '';
  return firstLine.length > MAX_DIAGNOSTIC_LENGTH
    ? `${firstLine.slice(0, MAX_DIAGNOSTIC_LENGTH)}…`
    : firstLine;
}
