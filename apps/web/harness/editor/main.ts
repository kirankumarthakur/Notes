import '../../src/design/fonts.css';
import '../../src/design/tokens.css';
import 'katex/dist/katex.min.css';
import './harness.css';
import { createPageDocument } from '@inkleaf/core';
import type { ElementId, MathSyntax, PageDocument } from '@inkleaf/core';
import { createMarkdownEditor } from '@inkleaf/editor';
import type { MarkdownEditor } from '@inkleaf/editor';
import { TypstCache, createWasmTypstCompiler } from '@inkleaf/markdown';
import rendererWasmUrl from '@myriaddreamin/typst-ts-renderer/pkg/typst_ts_renderer_bg.wasm?url';
import compilerWasmUrl from '@myriaddreamin/typst-ts-web-compiler/pkg/typst_ts_web_compiler_bg.wasm?url';

/**
 * A page with a few text blocks, each in its own editor, and a second replica of the page with
 * an editor on one of the same blocks. Driven by e2e/editor-harness.spec.ts through
 * `window.__editorHarness`.
 */

const PROSE = `# Field notes

A text block is **Markdown** that formats itself *as you type*: \`inline code\`, ~~struck~~ words and [links](https://example.com/inkleaf) included. Energy and mass are related by $E = mc^2$, and escaped \\$ signs stay text.

## Lists

- Pens write on top of text
- Lists nest
  - like this
  - and wrap onto a second line when an item is long enough to need the room for it
- [ ] An open task
- [x] A finished task

1. First
2. Second

> A quotation keeps its bar
> on every line.

\`\`\`js
function area(radius) {
  return Math.PI * radius ** 2;
}
\`\`\`

The Gaussian integral:

$$
\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}
$$

---

![A leaf](asset:leaf) Images come from the notebook's assets.`;

const TYPST = `### Typst

This block sets its math with Typst: $x^2 + y^2 = z^2$ sits on the baseline.

$$
sum_(k=1)^n k = (n(n+1))/2
$$`;

const LEAF_IMAGE =
  'data:image/svg+xml;charset=utf-8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="72" height="40" viewBox="0 0 72 40">' +
      '<rect width="72" height="40" rx="6" fill="#e3efe2"/>' +
      '<path d="M22 28c0-12 10-18 28-18-2 14-10 20-22 20-2 0-4-1-6-2z" fill="#4f9a5b"/></svg>',
  );

interface HarnessEvents {
  readonly openedLinks: string[];
  readonly exitRequests: string[];
  layoutChanges: number;
}

interface EditorHarness {
  readonly page: PageDocument;
  readonly replicaPage: PageDocument;
  readonly blocks: Readonly<Record<string, ElementId>>;
  readonly editors: Readonly<Record<string, MarkdownEditor>>;
  readonly events: HarnessEvents;
  /** While false, updates between the two replicas are held back, as when a device is offline. */
  setConnected(isConnected: boolean): void;
}

declare global {
  interface Window {
    __editorHarness?: EditorHarness;
  }
}

const typstCompiler = new TypstCache(
  createWasmTypstCompiler({ compilerWasmUrl, rendererWasmUrl, fontBaseUrl: '/typst-fonts/' }),
);

const events: HarnessEvents = { openedLinks: [], exitRequests: [], layoutChanges: 0 };

function mountEditor(
  page: PageDocument,
  textBlockId: ElementId,
  mathSyntax: MathSyntax,
  slot: string,
): MarkdownEditor {
  const parent = document.querySelector<HTMLElement>(`[data-block="${slot}"]`);
  if (parent === null) throw new Error(`The harness page has no slot "${slot}"`);

  const editor = createMarkdownEditor({
    parent,
    page,
    textBlockId,
    mathSyntax,
    typesetting: { latexMacros: '\\def\\RR{\\mathbb{R}}', typstPreamble: '' },
    typstCompiler,
    isReadOnly: true,
    placeholder: 'Write something…',
    resolveAssetUrl: (assetHash) => (assetHash === 'leaf' ? LEAF_IMAGE : null),
    onLayoutChange: () => {
      events.layoutChanges += 1;
    },
    // As in the app: a block is editable only while it has focus.
    onFocusChange: (hasFocus) => {
      if (!hasFocus) editor.setReadOnly(true);
    },
    onExitRequest: (reason) => {
      events.exitRequests.push(reason);
      editor.blur();
    },
    onLinkOpen: (href) => {
      events.openedLinks.push(href);
    },
  });

  // As in the app: tapping a block that is not being edited puts the caret where it was tapped.
  parent.addEventListener('click', (event) => {
    if (editor.hasFocus || event.defaultPrevented) return;
    if (event.target instanceof Element && event.target.closest('a, input, [data-href]')) return;
    editor.setReadOnly(false);
    editor.focus({ clientX: event.clientX, clientY: event.clientY });
  });
  return editor;
}

const page = createPageDocument();
const blocks = {
  prose: page.addTextBlock({ x: 56, y: 48, width: 528, mathSyntax: 'latex', markdown: PROSE }),
  scratch: page.addTextBlock({ x: 56, y: 900, width: 528, mathSyntax: 'latex' }),
  typst: page.addTextBlock({ x: 56, y: 960, width: 528, mathSyntax: 'typst', markdown: TYPST }),
};

// The second replica starts from the first one's state and then exchanges updates with it.
const replicaPage = createPageDocument(page.pageId);
replicaPage.applyUpdateBatches([[page.encodeState()]]);

let isConnected = true;
const heldBack: (() => void)[] = [];
function deliver(send: () => void): void {
  if (isConnected) send();
  else heldBack.push(send);
}
page.onLocalUpdate((update) => deliver(() => replicaPage.applyUpdateBatches([[update]])));
replicaPage.onLocalUpdate((update) => deliver(() => page.applyUpdateBatches([[update]])));

window.__editorHarness = {
  page,
  replicaPage,
  blocks,
  editors: {
    prose: mountEditor(page, blocks.prose, 'latex', 'prose'),
    scratch: mountEditor(page, blocks.scratch, 'latex', 'scratch'),
    typst: mountEditor(page, blocks.typst, 'typst', 'typst'),
    replicaScratch: mountEditor(replicaPage, blocks.scratch, 'latex', 'replica-scratch'),
  },
  events,
  setConnected(next) {
    isConnected = next;
    if (next) for (const send of heldBack.splice(0)) send();
  },
};
