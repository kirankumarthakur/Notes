import type { EditorState, Range } from '@codemirror/state';
import { Decoration } from '@codemirror/view';
import type { SyntaxNode, SyntaxNodeRef } from '@lezer/common';
import { MATH_NODE } from '../markdown-language';
import { LIST_INDENT_PX, LineLayout, QUOTE_INDENT_PX, orderedMarkerWidthPx } from './block-styles';
import { decorateImage } from './image-widgets';
import {
  HIDDEN,
  SYNTAX,
  decorateAutolink,
  decorateBareUrl,
  decorateEscape,
  decorateHeadingMarks,
  decorateLink,
  decorateStyledSpan,
} from './inline-marks';
import { decorateDisplayMathSource, decorateInlineMath, typesetBlockAt } from './math-widgets';
import { isRevealed } from './preview-state';
import type { DocumentRange, LivePreviewConfig, Typesetting } from './preview-state';
import { BulletWidget, TaskCheckboxWidget } from './task-widgets';

/** Everything the decorations of a block are derived from. */
export interface BlockDecorationInput {
  readonly state: EditorState;
  readonly config: LivePreviewConfig;
  readonly typesetting: Typesetting;
  /** The selection ranges that reveal source, or `null` when nothing is revealed. */
  readonly reveal: readonly DocumentRange[] | null;
}

const HEADING = /^(?:ATX|Setext)Heading([1-6])$/;
const TASK_BOX_WIDTH_PX = LIST_INDENT_PX;

const QUOTE_MARK_HIDDEN = prefixDecoration('il-quote-mark il-prefix-hidden', QUOTE_INDENT_PX);
const QUOTE_MARK_SHOWN = prefixDecoration('il-quote-mark il-syntax', QUOTE_INDENT_PX);
const TASK_SOURCE = prefixDecoration('il-task-source il-syntax', TASK_BOX_WIDTH_PX);
const BULLET = Decoration.replace({ widget: new BulletWidget() });
const CHECKED_BOX = Decoration.replace({ widget: new TaskCheckboxWidget(true) });
const UNCHECKED_BOX = Decoration.replace({ widget: new TaskCheckboxWidget(false) });
const FENCE_HIDDEN = Decoration.mark({ class: 'il-fence-hidden' });
const CODE_INFO = Decoration.mark({ class: 'il-code-info' });
const RULE_HIDDEN = Decoration.mark({ class: 'il-rule-hidden' });
const RAW_SOURCE = Decoration.mark({ class: 'il-raw' });
const TABLE_DELIMITER = Decoration.mark({ class: 'il-syntax' });

function prefixDecoration(className: string, widthPx: number): Decoration {
  return Decoration.mark({
    class: `il-prefix ${className}`,
    attributes: { style: `width:${widthPx}px` },
  });
}

const listMarkerCache = new Map<string, Decoration>();

function listMarkerDecoration(className: string, widthPx: number): Decoration {
  const key = `${className}/${widthPx}`;
  let decoration = listMarkerCache.get(key);
  if (decoration === undefined) {
    decoration = prefixDecoration(className, widthPx);
    listMarkerCache.set(key, decoration);
  }
  return decoration;
}

/** A marker together with the single space that separates it from the text, if there is one. */
function withFollowingSpace(state: EditorState, from: number, to: number): DocumentRange {
  return { from, to: state.sliceDoc(to, to + 1) === ' ' ? to + 1 : to };
}

/**
 * Computes the live-preview decorations of one top-level block of the document, as absolute
 * ranges in no particular order.
 *
 * Only decorations that stay within a line are produced here; the widgets that replace several
 * lines (display math, fenced Typst) come from the state field in `live-preview.ts`, because
 * CodeMirror needs those before it lays out the viewport.
 */
export function decorateBlock(input: BlockDecorationInput, block: SyntaxNode): Range<Decoration>[] {
  return new BlockDecorator(input, block).run();
}

class BlockDecorator {
  private readonly decorations: Range<Decoration>[] = [];
  private readonly layout: LineLayout;
  /** Marker column widths of the lists that enclose the node being visited. */
  private readonly listMarkerWidths: number[] = [];

  constructor(
    private readonly input: BlockDecorationInput,
    private readonly block: SyntaxNode,
  ) {
    this.layout = new LineLayout(input.state.doc, block.from, block.to);
  }

  run(): Range<Decoration>[] {
    this.block.cursor().iterate(
      (node) => this.enter(node),
      (node) => this.leave(node),
    );
    this.layout.finish(this.decorations);
    return this.decorations;
  }

  private enter(ref: SyntaxNodeRef): boolean {
    const { state, reveal } = this.input;
    const { name, from, to } = ref;
    switch (name) {
      case 'Blockquote':
        this.layout.enterQuote(from, to);
        return true;
      case 'BulletList':
        this.listMarkerWidths.push(LIST_INDENT_PX);
        return true;
      case 'OrderedList':
        this.listMarkerWidths.push(orderedMarkerWidthPx(longestMarkerLength(ref.node)));
        return true;
      case 'ListItem':
        this.layout.enterListItem(from, to, this.currentMarkerWidth());
        return true;
      case 'QuoteMark':
        this.addQuoteMark(from, to);
        return false;
      case 'ListMark':
        this.addListMark(ref.node);
        return false;
      case 'TaskMarker':
        this.addTaskMarker(from, to);
        return false;
      case 'FencedCode':
        this.addFencedCode(ref.node);
        return false;
      case 'CodeBlock':
        this.layout.addLineClass(from, to, 'il-code');
        this.layout.addClassAt(from, 'il-code-first');
        this.layout.addClassAt(to, 'il-code-last');
        return false;
      case 'HorizontalRule':
        this.layout.addClassAt(from, 'il-rule');
        if (!isRevealed(reveal, from, to)) this.decorations.push(RULE_HIDDEN.range(from, to));
        else this.decorations.push(SYNTAX.range(from, to));
        return false;
      case 'Table':
        this.layout.addLineClass(from, to, 'il-table');
        return true;
      case 'TableDelimiter':
        this.decorations.push(TABLE_DELIMITER.range(from, to));
        return false;
      case 'HTMLBlock':
      case 'CommentBlock':
      case 'ProcessingInstructionBlock':
      case 'LinkReference':
      case 'HTMLTag':
      case 'Comment':
      case 'ProcessingInstruction':
        this.decorations.push(RAW_SOURCE.range(from, to));
        return false;
      case 'Link':
        decorateLink(state, ref.node, reveal, this.decorations);
        return true;
      case 'Image':
        decorateImage(state, ref.node, this.input.config, reveal, this.decorations);
        return false;
      case 'Autolink':
        decorateAutolink(state, ref.node, reveal, this.decorations);
        return false;
      case 'URL':
        // The target of a link or image is drawn with its node; this is a URL on its own.
        if (ref.node.parent?.name === 'Paragraph' || ref.node.parent?.name === 'TableCell') {
          decorateBareUrl(state, ref.node, this.decorations);
        }
        return false;
      case 'Escape':
        decorateEscape(ref.node, reveal, this.decorations);
        return false;
      case MATH_NODE.inline:
        decorateInlineMath(state, ref.node, this.input.typesetting, reveal, this.decorations);
        return false;
      case MATH_NODE.display:
        this.addDisplayMath(ref.node);
        return false;
      default:
        break;
    }

    const heading = HEADING.exec(name);
    if (heading !== null) {
      this.layout.addLineClass(from, to, `il-heading il-heading-${heading[1]}`);
      if (name.startsWith('ATX')) {
        decorateHeadingMarks(state, ref.node, reveal, this.decorations);
      } else {
        for (const mark of ref.node.getChildren('HeaderMark')) {
          this.decorations.push(SYNTAX.range(mark.from, mark.to));
        }
      }
      return true;
    }
    decorateStyledSpan(ref.node, reveal, this.decorations);
    return true;
  }

  private leave(ref: SyntaxNodeRef): void {
    if (ref.name === 'BulletList' || ref.name === 'OrderedList') this.listMarkerWidths.pop();
    // The gap after the top-level block itself lies outside it, where the layout does not
    // reach; the caller adds that one.
    if (ref.type.is('Block')) this.layout.addGapAfter(ref.to);
  }

  private currentMarkerWidth(): number {
    return this.listMarkerWidths[this.listMarkerWidths.length - 1] ?? LIST_INDENT_PX;
  }

  private addQuoteMark(from: number, to: number): void {
    const mark = withFollowingSpace(this.input.state, from, to);
    const decoration = isRevealed(this.input.reveal, from, to)
      ? QUOTE_MARK_SHOWN
      : QUOTE_MARK_HIDDEN;
    this.decorations.push(decoration.range(mark.from, mark.to));
    this.layout.addPrefixMark({ ...mark, widthPx: QUOTE_INDENT_PX });
  }

  private addListMark(node: SyntaxNode): void {
    const { state, reveal } = this.input;
    const mark = withFollowingSpace(state, node.from, node.to);
    const widthPx = this.currentMarkerWidth();
    const isShown = isRevealed(reveal, node.from, node.to);
    const isOrdered = node.parent?.parent?.name === 'OrderedList';
    const isTask = node.nextSibling?.name === 'Task';

    if (isTask && !isShown) {
      // The checkbox stands where the bullet would; the marker itself takes no room.
      this.decorations.push(HIDDEN.range(mark.from, mark.to));
      this.layout.addPrefixMark({ ...mark, widthPx: 0 });
      return;
    }
    if (isTask) this.layout.widenIndentAt(node.from, widthPx);
    if (isOrdered || isShown) {
      const className = isOrdered ? 'il-list-number' : 'il-list-mark il-syntax';
      this.decorations.push(listMarkerDecoration(className, widthPx).range(mark.from, mark.to));
    } else {
      this.decorations.push(BULLET.range(mark.from, mark.to));
    }
    this.layout.addPrefixMark({ ...mark, widthPx });
  }

  private addTaskMarker(from: number, to: number): void {
    const { state, reveal } = this.input;
    const mark = withFollowingSpace(state, from, to);
    if (isRevealed(reveal, from, to)) {
      this.decorations.push(TASK_SOURCE.range(mark.from, mark.to));
    } else {
      const isChecked = state.sliceDoc(from + 1, from + 2) !== ' ';
      this.decorations.push((isChecked ? CHECKED_BOX : UNCHECKED_BOX).range(mark.from, mark.to));
    }
    this.layout.addPrefixMark({ ...mark, widthPx: TASK_BOX_WIDTH_PX });
    if (state.sliceDoc(from + 1, from + 2) !== ' ') {
      this.layout.addClassAt(from, 'il-task-done');
    }
  }

  private addFencedCode(node: SyntaxNode): void {
    const { state, reveal, typesetting } = this.input;
    const isShown = isRevealed(reveal, node.from, node.to);
    // Typeset in place of its source; the widget comes from the block-widget field.
    if (!isShown && typesetBlockAt(state, node, typesetting) !== null) return;

    this.layout.addLineClass(node.from, node.to, 'il-code');
    this.layout.addClassAt(node.from, 'il-code-first');
    this.layout.addClassAt(node.to, 'il-code-last');
    this.layout.setCodeIndent(node.from, node.to, node.from - state.doc.lineAt(node.from).from);
    for (let child = node.firstChild; child !== null; child = child.nextSibling) {
      if (child.name === 'CodeMark') {
        this.decorations.push((isShown ? SYNTAX : FENCE_HIDDEN).range(child.from, child.to));
      } else if (child.name === 'CodeInfo') {
        this.decorations.push((isShown ? SYNTAX : CODE_INFO).range(child.from, child.to));
      } else if (child.name === 'QuoteMark') {
        this.addQuoteMark(child.from, child.to);
      }
    }
  }

  private addDisplayMath(node: SyntaxNode): void {
    const { state, reveal, typesetting } = this.input;
    const isTypeset = typesetBlockAt(state, node, typesetting) !== null;
    if (!isTypeset || isRevealed(reveal, node.from, node.to)) {
      decorateDisplayMathSource(node, this.decorations);
    }
  }
}

function longestMarkerLength(list: SyntaxNode): number {
  let longest = 0;
  for (let item = list.firstChild; item !== null; item = item.nextSibling) {
    const mark = item.firstChild;
    if (mark !== null && mark.name === 'ListMark') longest = Math.max(longest, mark.to - mark.from);
  }
  return longest;
}
