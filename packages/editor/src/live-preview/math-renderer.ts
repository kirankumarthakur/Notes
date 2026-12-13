import type { EditorView } from '@codemirror/view';
import { TypstCache, typesetLatex, typstResultToHtml } from '@inkleaf/markdown';
import type {
  TypstCompileOptions,
  TypstCompiler,
  TypstFragment,
  TypstResult,
} from '@inkleaf/markdown';

/** One thing to typeset. */
export interface MathRequest {
  /** A math body without its delimiters, or the body of a fenced `typst` block. */
  readonly source: string;
  readonly display: 'inline' | 'display';
  /** True for a fenced `typst` block: full Typst markup, not a formula. */
  readonly isMarkup: boolean;
}

/** Typesets into an element of the editor. One renderer is shared by all widgets of an editor. */
export interface MathRenderer {
  /**
   * Fills `element` with the typeset request. A renderer that works asynchronously leaves what
   * the element already shows in place until the new output is ready — or a placeholder if it
   * shows nothing — and then asks the view to measure, so the layout changes once.
   */
  render(element: HTMLElement, request: MathRequest, view: EditorView): void;
}

/** KaTeX: synchronous, and its error output is itself the rendering. */
export function createLatexRenderer(macros: string): MathRenderer {
  return {
    render(element, request) {
      // KaTeX output with `trust: false`; the typesetter escapes whatever it does not typeset.
      element.innerHTML = typesetLatex(request.source, {
        displayMode: request.display === 'display',
        macros,
      });
    },
  };
}

/**
 * Editors that are given the same compiler share one cache, so a formula compiled for one block
 * appears at once in another, and after the cursor leaves it.
 */
const SHARED_CACHES = new WeakMap<TypstCompiler, TypstCache>();

function cacheFor(compiler: TypstCompiler): TypstCache {
  if (compiler instanceof TypstCache) return compiler;
  let cache = SHARED_CACHES.get(compiler);
  if (cache === undefined) {
    cache = new TypstCache(compiler);
    SHARED_CACHES.set(compiler, cache);
  }
  return cache;
}

/** What Typst output depends on besides its source: read from the editor's computed style. */
interface TypstSurroundings {
  readonly textColor: string;
  readonly fontSizePx: number;
  readonly blockWidthPx: number;
}

function readSurroundings(view: EditorView): TypstSurroundings | null {
  if (!view.dom.isConnected) return null;
  const style = view.dom.ownerDocument.defaultView?.getComputedStyle(view.contentDOM);
  if (style === undefined) return null;
  const fontSizePx = Number.parseFloat(style.fontSize);
  if (style.color === '' || !Number.isFinite(fontSizePx) || fontSizePx <= 0) return null;
  return { textColor: style.color, fontSizePx, blockWidthPx: view.contentDOM.clientWidth };
}

interface QueuedFragment {
  readonly fragment: TypstFragment;
  readonly resolve: (result: TypstResult) => void;
  readonly reject: (reason: unknown) => void;
}

interface FragmentQueue {
  readonly options: TypstCompileOptions;
  readonly entries: QueuedFragment[];
}

/**
 * Gathers the fragments requested in one turn of the event loop into one `compile` call per set
 * of options: a block that scrolls into view with twenty formulas costs one compilation.
 */
class TypstBatcher {
  private readonly queues = new Map<string, FragmentQueue>();
  private isFlushScheduled = false;

  constructor(private readonly compiler: TypstCompiler) {}

  request(fragment: TypstFragment, options: TypstCompileOptions): Promise<TypstResult> {
    return new Promise((resolve, reject) => {
      const key = `${options.textColor}\n${options.fontSizePx}\n${options.blockWidthPx ?? ''}`;
      let queue = this.queues.get(key);
      if (queue === undefined) {
        queue = { options, entries: [] };
        this.queues.set(key, queue);
      }
      queue.entries.push({ fragment, resolve, reject });
      if (!this.isFlushScheduled) {
        this.isFlushScheduled = true;
        queueMicrotask(() => this.flush());
      }
    });
  }

  private flush(): void {
    this.isFlushScheduled = false;
    const queues = [...this.queues.values()];
    this.queues.clear();
    for (const { options, entries } of queues) {
      this.compiler
        .compile(
          entries.map((entry) => entry.fragment),
          options,
        )
        .then(
          (results) => {
            entries.forEach((entry, index) => {
              const result = results[index];
              if (result === undefined) entry.reject(new Error('Typst returned too few results'));
              else entry.resolve(result);
            });
          },
          (reason: unknown) => {
            for (const entry of entries) entry.reject(reason);
          },
        );
    }
  }
}

const PENDING_CLASS = 'il-math-state-pending';
const UNAVAILABLE_CLASS = 'il-math-state-unavailable';

function showSource(element: HTMLElement, source: string, stateClass: string): void {
  element.textContent = source;
  element.classList.add(stateClass);
}

function showResult(element: HTMLElement, result: TypstResult, request: MathRequest): void {
  element.classList.remove(PENDING_CLASS, UNAVAILABLE_CLASS);
  // Built by `typstResultToHtml`, which escapes the source and the diagnostics it quotes; the
  // SVG is only referenced from an <img>.
  element.innerHTML = typstResultToHtml(result, {
    display: request.display === 'display' ? 'block' : 'inline',
    source: request.source,
  });
}

/**
 * Typst: asynchronous. A fragment already in the cache is shown at once; otherwise the element
 * keeps its previous rendering (while a formula is being edited) or shows the source dimmed,
 * and changes once when the compiler answers.
 */
export function createTypstRenderer(compiler: TypstCompiler, preamble: string): MathRenderer {
  const cache = cacheFor(compiler);
  const batcher = new TypstBatcher(cache);
  const surroundingsByView = new WeakMap<EditorView, TypstSurroundings>();
  /** The latest request per element; an answer to an earlier one is dropped. */
  const latestRequest = new WeakMap<HTMLElement, MathRequest>();

  function compileInto(
    element: HTMLElement,
    request: MathRequest,
    view: EditorView,
    surroundings: TypstSurroundings,
  ): void {
    const fragment: TypstFragment = {
      source: request.source,
      display: request.display === 'display' ? 'block' : 'inline',
      isMath: !request.isMarkup,
    };
    const options: TypstCompileOptions = {
      textColor: surroundings.textColor,
      fontSizePx: surroundings.fontSizePx,
      preamble,
      ...(request.isMarkup && surroundings.blockWidthPx > 0
        ? { blockWidthPx: surroundings.blockWidthPx }
        : {}),
    };
    const cached = cache.peek(fragment, options);
    if (cached !== undefined) {
      showResult(element, cached, request);
      return;
    }
    batcher.request(fragment, options).then(
      (result) => {
        if (latestRequest.get(element) !== request) return;
        showResult(element, result, request);
        view.requestMeasure();
      },
      (reason: unknown) => {
        if (latestRequest.get(element) !== request) return;
        showSource(element, request.source, UNAVAILABLE_CLASS);
        element.classList.remove(PENDING_CLASS);
        element.title = reason instanceof Error ? reason.message : 'Typst is unavailable';
        view.requestMeasure();
      },
    );
  }

  return {
    render(element, request, view) {
      latestRequest.set(element, request);
      if (!element.hasChildNodes()) showSource(element, request.source, PENDING_CLASS);

      const start = (surroundings: TypstSurroundings): void => {
        surroundingsByView.set(view, surroundings);
        compileInto(element, request, view, surroundings);
      };
      const known = surroundingsByView.get(view) ?? readSurroundings(view);
      if (known !== null) {
        start(known);
        return;
      }
      // A view draws its first widgets before it is put in the document, when it has no colour
      // or font size to compile for. It is mounted by the end of the current task, so a
      // microtask is early enough for a cached formula to be in place before the first paint.
      queueMicrotask(() => {
        if (latestRequest.get(element) !== request) return;
        const surroundings = surroundingsByView.get(view) ?? readSurroundings(view);
        if (surroundings !== null) {
          start(surroundings);
          view.requestMeasure();
          return;
        }
        // Mounted in a detached parent: wait for the view's next measure instead.
        view.requestMeasure({
          read: () => readSurroundings(view),
          write: (measured) => {
            if (measured === null || latestRequest.get(element) !== request) return;
            start(measured);
            view.requestMeasure();
          },
        });
      });
    },
  };
}
