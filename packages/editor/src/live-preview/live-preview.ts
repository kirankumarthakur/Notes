import { syntaxTree } from '@codemirror/language';
import { StateField } from '@codemirror/state';
import type { EditorState, Extension, Range, Transaction } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin } from '@codemirror/view';
import type { DecorationSet, ViewUpdate } from '@codemirror/view';
import type { SyntaxNode, Tree } from '@lezer/common';
import { isEditorFocused } from '../editor-focus';
import type { TypesettingOptions } from '../markdown-editor';
import { MATH_NODE } from '../markdown-language';
import { decorateBlock } from './block-decorations';
import type { BlockDecorationInput } from './block-decorations';
import { GAP_CLASS, isGapLine } from './block-styles';
import { LINK_TARGET_ATTRIBUTE } from './inline-marks';
import { decorateTypesetBlock, typesetBlockAt } from './math-widgets';
import {
  livePreviewConfig,
  livePreviewState,
  revealKey,
  revealingRanges,
  typesettingField,
} from './preview-state';
import type { DocumentRange, LivePreviewConfig, Typesetting } from './preview-state';

const GAP_LINE = Decoration.line({ class: GAP_CLASS });

function decorationInput(state: EditorState): BlockDecorationInput {
  return {
    state,
    config: state.facet(livePreviewConfig),
    typesetting: state.field(typesettingField),
    reveal: revealingRanges(state),
  };
}

interface CachedBlock {
  /** Identifies what was revealed inside the block when it was decorated. */
  readonly revealKey: string;
  /** Where the block started when `decorations` were computed. */
  from: number;
  decorations: Range<Decoration>[];
}

/**
 * Remembers the decorations of each top-level block by the identity of its syntax tree.
 *
 * The incremental parser hands back the same tree object for a block whose text did not change,
 * so a keystroke re-decorates the block it lands in and reuses every other one — moved along if
 * text was inserted before it. Nothing here needs invalidating by hand: a block that changed has
 * a new tree, and whatever else decorations depend on is part of the key or of this cache's
 * lifetime.
 */
export class BlockDecorationCache {
  private blocks = new WeakMap<Tree, CachedBlock>();
  private typesetting: Typesetting | null = null;

  decorationsOf(input: BlockDecorationInput, block: SyntaxNode): readonly Range<Decoration>[] {
    if (input.typesetting !== this.typesetting) {
      this.typesetting = input.typesetting;
      this.blocks = new WeakMap();
    }
    const tree = block.tree;
    if (tree === null) return decorateBlock(input, block);

    const key = revealKey(input.reveal, block.from, block.to);
    const cached = this.blocks.get(tree);
    if (cached === undefined || cached.revealKey !== key) {
      const decorations = decorateBlock(input, block);
      this.blocks.set(tree, { revealKey: key, from: block.from, decorations });
      return decorations;
    }
    if (cached.from !== block.from) {
      const shift = block.from - cached.from;
      cached.decorations = cached.decorations.map((range) =>
        range.value.range(range.from + shift, range.to + shift),
      );
      cached.from = block.from;
    }
    return cached.decorations;
  }
}

/** Calls `visit` once for each top-level block that touches one of `ranges`. */
function forEachTopLevelBlock(
  state: EditorState,
  ranges: readonly DocumentRange[],
  visit: (block: SyntaxNode) => void,
): void {
  const tree = syntaxTree(state);
  let visitedTo = -1;
  for (const range of ranges) {
    tree.iterate({
      from: range.from,
      to: range.to,
      enter(node) {
        if (node.type.isTop) return true;
        if (node.from >= visitedTo) {
          visitedTo = Math.max(node.to, node.from + 1);
          visit(node.node);
        }
        return false;
      },
    });
  }
}

/**
 * The decorations that stay within a line — hidden marks, styles, line classes and inline
 * widgets — for the blocks that touch `ranges`. Unsorted.
 */
export function inlineDecorations(
  state: EditorState,
  ranges: readonly DocumentRange[],
  cache: BlockDecorationCache = new BlockDecorationCache(),
): Range<Decoration>[] {
  const input = decorationInput(state);
  const decorations: Range<Decoration>[] = [];
  forEachTopLevelBlock(state, ranges, (block) => {
    for (const range of cache.decorationsOf(input, block)) decorations.push(range);
    // The blank line after a block is not part of it, so it cannot be cached with it.
    const lastLine = state.doc.lineAt(block.to);
    if (lastLine.number < state.doc.lines) {
      const next = state.doc.line(lastLine.number + 1);
      if (isGapLine(next)) decorations.push(GAP_LINE.range(next.from));
    }
  });
  return decorations;
}

/** Whether a block's tree holds a node that may be typeset as a block; a property of the tree. */
const TYPESET_CANDIDATES = new WeakMap<Tree, boolean>();

function mayHoldTypesetBlock(block: SyntaxNode): boolean {
  const tree = block.tree;
  const known = tree === null ? undefined : TYPESET_CANDIDATES.get(tree);
  if (known !== undefined) return known;
  let isFound = false;
  block.cursor().iterate((node) => {
    if (node.name === MATH_NODE.display || node.name === 'FencedCode') isFound = true;
    return !isFound;
  });
  if (tree !== null) TYPESET_CANDIDATES.set(tree, isFound);
  return isFound;
}

/**
 * The decorations for display math and fenced Typst: a widget in place of source that may span
 * lines, or a preview under source that is being edited. Sorted.
 *
 * These are computed for the whole document, not the viewport: they decide how tall the
 * document is, so CodeMirror takes them only from the state. Blocks without such a node are
 * skipped by a lookup, and a widget is typeset only when it is drawn.
 */
export function typesetBlockDecorations(state: EditorState): DecorationSet {
  const typesetting = state.field(typesettingField);
  const reveal = revealingRanges(state);
  const decorations: Range<Decoration>[] = [];
  forEachTopLevelBlock(state, [{ from: 0, to: state.doc.length }], (block) => {
    if (!mayHoldTypesetBlock(block)) return;
    block.cursor().iterate((node) => {
      if (node.name !== MATH_NODE.display && node.name !== 'FencedCode') return true;
      const typesetBlock = typesetBlockAt(state, node.node, typesetting);
      if (typesetBlock !== null) decorateTypesetBlock(typesetBlock, reveal, decorations);
      return false;
    });
  });
  return Decoration.set(decorations, true);
}

function affectsDecorations(transaction: Transaction): boolean {
  const before = transaction.startState;
  const after = transaction.state;
  return (
    transaction.docChanged ||
    syntaxTree(before) !== syntaxTree(after) ||
    before.field(typesettingField) !== after.field(typesettingField) ||
    isEditorFocused(before) !== isEditorFocused(after) ||
    before.readOnly !== after.readOnly ||
    (transaction.selection !== undefined && revealingRanges(after) !== null)
  );
}

const typesetBlockField = StateField.define<DecorationSet>({
  create: typesetBlockDecorations,
  update: (decorations, transaction) =>
    affectsDecorations(transaction) ? typesetBlockDecorations(transaction.state) : decorations,
  provide: (field) => EditorView.decorations.from(field),
});

const inlineDecorationPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    private readonly cache = new BlockDecorationCache();

    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }

    update(update: ViewUpdate): void {
      if (update.viewportChanged || update.transactions.some(affectsDecorations)) {
        this.decorations = this.build(update.view);
      }
    }

    private build(view: EditorView): DecorationSet {
      return Decoration.set(inlineDecorations(view.state, view.visibleRanges, this.cache), true);
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

function linkTargetAt(event: MouseEvent, view: EditorView): string | null {
  if (!(event.target instanceof Element)) return null;
  const link = event.target.closest(`[${LINK_TARGET_ATTRIBUTE}]`);
  if (link === null || !view.contentDOM.contains(link)) return null;
  // While the text is being edited a plain click places the caret; the modifier follows.
  if (!view.state.readOnly && !event.metaKey && !event.ctrlKey) return null;
  return link.getAttribute(LINK_TARGET_ATTRIBUTE);
}

const linkActivation = EditorView.domEventHandlers({
  mousedown(event, view) {
    // Keeps a modified click from adding a second cursor before `click` opens the link.
    return event.button === 0 && linkTargetAt(event, view) !== null;
  },
  click(event, view) {
    if (event.button !== 0) return false;
    const target = linkTargetAt(event, view);
    if (target === null) return false;
    event.preventDefault();
    view.state.facet(livePreviewConfig).onLinkOpen(target);
    return true;
  },
});

/**
 * The live preview: Markdown shown formatted in place, with the source of whatever the cursor
 * touches revealed. Read-only or unfocused, everything is shown formatted.
 */
export function livePreview(config: LivePreviewConfig, typesetting: TypesettingOptions): Extension {
  return [
    livePreviewState(config, typesetting),
    typesetBlockField,
    inlineDecorationPlugin,
    linkActivation,
  ];
}

/**
 * Every live-preview decoration for the blocks that touch `ranges` (by default the whole
 * document), as the editor would draw them. For tests and tools that have a state and no view.
 */
export function livePreviewDecorations(
  state: EditorState,
  ranges: readonly DocumentRange[] = [{ from: 0, to: state.doc.length }],
): DecorationSet {
  const blockWidgets: Range<Decoration>[] = [];
  const cursor = typesetBlockDecorations(state).iter();
  for (; cursor.value !== null; cursor.next()) {
    blockWidgets.push(cursor.value.range(cursor.from, cursor.to));
  }
  return Decoration.set([...inlineDecorations(state, ranges), ...blockWidgets], true);
}
