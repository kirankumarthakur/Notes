import type { EditorState, Range } from '@codemirror/state';
import { Decoration, WidgetType } from '@codemirror/view';
import type { EditorView } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import { MATH_NODE } from '../markdown-language';
import type { MathRenderer, MathRequest } from './math-renderer';
import { isRevealed } from './preview-state';
import type { DocumentRange, Typesetting } from './preview-state';

/** Whether a widget stands in for its source, or sits beside source that is being edited. */
export type MathWidgetRole = 'rendering' | 'preview';

/** Typeset math, or a typeset fenced `typst` block. */
export class MathWidget extends WidgetType {
  constructor(
    readonly request: MathRequest,
    readonly role: MathWidgetRole,
    readonly renderer: MathRenderer,
  ) {
    super();
  }

  override eq(other: MathWidget): boolean {
    return (
      other.renderer === this.renderer &&
      other.role === this.role &&
      other.request.source === this.request.source &&
      other.request.display === this.request.display &&
      other.request.isMarkup === this.request.isMarkup
    );
  }

  override toDOM(view: EditorView): HTMLElement {
    const element = view.dom.ownerDocument.createElement('span');
    element.className = this.className();
    this.renderer.render(element, this.request, view);
    return element;
  }

  /**
   * Re-renders in place while the formula is edited, so an asynchronous renderer can keep the
   * previous output on screen until the next is ready.
   */
  override updateDOM(dom: HTMLElement, view: EditorView): boolean {
    if (dom.className.split(' ')[0] !== 'il-math') return false;
    const stateClasses = [...dom.classList].filter((name) => name.startsWith('il-math-state-'));
    dom.className = [this.className(), ...stateClasses].join(' ');
    this.renderer.render(dom, this.request, view);
    return true;
  }

  /** Clicks reach the editor, which puts the cursor at the formula and so reveals its source. */
  override ignoreEvent(): boolean {
    return false;
  }

  private className(): string {
    const kind = this.request.isMarkup ? 'il-math-markup' : `il-math-${this.request.display}`;
    return `il-math ${kind} il-math-${this.role}`;
  }
}

const MATH_SOURCE = Decoration.mark({ class: 'il-math-source' });

function mathBody(state: EditorState, node: SyntaxNode): string | null {
  const opening = node.firstChild;
  const closing = node.lastChild;
  if (opening === null || closing === null || opening.to > closing.from) return null;
  return state.sliceDoc(opening.to, closing.from);
}

/**
 * Decorations for `$…$`: the widget alone, or — while the cursor is in the formula — its source
 * with a live preview after it. Without a renderer the source stays as it is.
 */
export function decorateInlineMath(
  state: EditorState,
  node: SyntaxNode,
  typesetting: Typesetting,
  reveal: readonly DocumentRange[] | null,
  decorations: Range<Decoration>[],
): void {
  const renderer = typesetting.mathRenderer;
  const source = mathBody(state, node);
  if (renderer === null || source === null) {
    decorations.push(MATH_SOURCE.range(node.from, node.to));
    return;
  }
  const request: MathRequest = { source, display: 'inline', isMarkup: false };
  if (isRevealed(reveal, node.from, node.to)) {
    decorations.push(MATH_SOURCE.range(node.from, node.to));
    decorations.push(
      Decoration.widget({ widget: new MathWidget(request, 'preview', renderer), side: 1 }).range(
        node.to,
      ),
    );
  } else {
    decorations.push(
      Decoration.replace({ widget: new MathWidget(request, 'rendering', renderer) }).range(
        node.from,
        node.to,
      ),
    );
  }
}

/** A node that is typeset as a block of its own: display math, or a fenced `typst` block. */
export interface TypesetBlock {
  readonly from: number;
  readonly to: number;
  readonly request: MathRequest;
  readonly renderer: MathRenderer;
}

const TYPST_INFO = /^typst\s*$/i;

/**
 * What `node` is typeset as, or `null` if it is shown as plain source: it is not such a node, or
 * no renderer is available for it.
 */
export function typesetBlockAt(
  state: EditorState,
  node: SyntaxNode,
  typesetting: Typesetting,
): TypesetBlock | null {
  if (node.name === MATH_NODE.display) {
    const source = mathBody(state, node);
    if (typesetting.mathRenderer === null || source === null) return null;
    return {
      from: node.from,
      to: node.to,
      request: { source, display: 'display', isMarkup: false },
      renderer: typesetting.mathRenderer,
    };
  }
  if (node.name === 'FencedCode' && typesetting.typstMarkupRenderer !== null) {
    const info = node.getChild('CodeInfo');
    if (info === null || !TYPST_INFO.test(state.sliceDoc(info.from, info.to))) return null;
    const closing = node.lastChild;
    // An unclosed fence is still being written; it has no body to typeset yet.
    if (closing === null || closing.name !== 'CodeMark' || closing.from <= info.to) return null;
    const source = state.sliceDoc(info.to, closing.from).trim();
    if (source === '') return null;
    return {
      from: node.from,
      to: node.to,
      request: { source, display: 'display', isMarkup: true },
      renderer: typesetting.typstMarkupRenderer,
    };
  }
  return null;
}

/**
 * Decorations for a typeset block: the widget in place of the source, which may span lines, or —
 * while the cursor is inside — the source with a live preview after its last line.
 */
export function decorateTypesetBlock(
  block: TypesetBlock,
  reveal: readonly DocumentRange[] | null,
  decorations: Range<Decoration>[],
): void {
  if (isRevealed(reveal, block.from, block.to)) {
    decorations.push(
      Decoration.widget({
        widget: new MathWidget(block.request, 'preview', block.renderer),
        side: 1,
      }).range(block.to),
    );
  } else {
    decorations.push(
      Decoration.replace({
        widget: new MathWidget(block.request, 'rendering', block.renderer),
      }).range(block.from, block.to),
    );
  }
}

/** Styles the source of display math that is shown as source. */
export function decorateDisplayMathSource(
  node: SyntaxNode,
  decorations: Range<Decoration>[],
): void {
  decorations.push(MATH_SOURCE.range(node.from, node.to));
}
