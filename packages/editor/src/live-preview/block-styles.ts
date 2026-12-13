import type { Line, Range, Text } from '@codemirror/state';
import { Decoration } from '@codemirror/view';

/** How far, in page units, each level of list nesting moves the text in. */
export const LIST_INDENT_PX = 24;
/** How much wider a list's marker column is for each digit beyond one (`10.`, `100.`). */
export const LIST_DIGIT_PX = 10;
/** How far each level of quotation moves the text in. */
export const QUOTE_INDENT_PX = 16;

const BLANK_OR_QUOTE_MARKS = /^[\s>]*$/;
const SPACE = 0x20;
const TAB = 0x09;

/**
 * A marker at the start of a line (a quote mark, a list marker, a task box) that is drawn in a
 * box of fixed width — so the text after it starts at the same place whether the marker shows
 * its source or its rendering.
 */
export interface PrefixMark {
  readonly from: number;
  readonly to: number;
  readonly widthPx: number;
}

interface LineFormat {
  readonly line: Line;
  readonly classes: string[];
  /** Where the text of the line starts, from the left edge of the block. */
  contentIndentPx: number;
  /** Left edges of the quotation bars that run through the line. */
  readonly quoteBarsPx: number[];
  readonly prefixMarks: PrefixMark[];
  /** Inside a code block: how many leading characters are indentation of the block itself. */
  codeIndentColumns: number | null;
}

const indentSpacerCache = new Map<number, Decoration>();

function indentSpacer(widthPx: number): Decoration {
  let spacer = indentSpacerCache.get(widthPx);
  if (spacer === undefined) {
    spacer = Decoration.mark({
      class: 'il-prefix il-indent',
      attributes: { style: `width:${widthPx}px` },
    });
    indentSpacerCache.set(widthPx, spacer);
  }
  return spacer;
}

/**
 * Collects how the lines of one top-level block are laid out — classes, indentation, quotation
 * bars — while the block's syntax tree is walked, then turns it into line decorations.
 *
 * Nesting is expressed with fixed geometry instead of the source's own whitespace: every level
 * of list or quotation adds a fixed indent, the markers sit in fixed-width boxes, and the source
 * indentation in front of them is squeezed into whatever width is left. A line is then given
 * `padding-left` of its text position and a negative `text-indent` of the width of its prefix,
 * so wrapped lines align with the text and not with the marker.
 */
export class LineLayout {
  private readonly formats = new Map<number, LineFormat>();

  constructor(
    private readonly doc: Text,
    private readonly blockFrom: number,
    private readonly blockTo: number,
  ) {}

  /** Adds a class to every line that `[from, to]` touches. */
  addLineClass(from: number, to: number, className: string): void {
    this.forEachLine(from, to, (format) => format.classes.push(className));
  }

  /** Adds a class to the line containing `position`. */
  addClassAt(position: number, className: string): void {
    this.formatAt(position).classes.push(className);
  }

  /** Indents every line of a quotation, and runs a bar down its left edge. */
  enterQuote(from: number, to: number): void {
    this.forEachLine(from, to, (format) => {
      format.quoteBarsPx.push(format.contentIndentPx);
      format.contentIndentPx += QUOTE_INDENT_PX;
    });
  }

  /** Indents every line of a list item by the width of its list's marker column. */
  enterListItem(from: number, to: number, markerWidthPx: number): void {
    this.forEachLine(from, to, (format) => {
      format.contentIndentPx += markerWidthPx;
    });
  }

  /** Registers a marker; markers of one line must be added in document order. */
  addPrefixMark(mark: PrefixMark): void {
    this.formatAt(mark.from).prefixMarks.push(mark);
  }

  /** Moves the text of one line further in, for a marker wider than its level allows for. */
  widenIndentAt(position: number, extraPx: number): void {
    this.formatAt(position).contentIndentPx += extraPx;
  }

  /** Marks the lines of a code block, whose indentation beyond `columns` is part of the code. */
  setCodeIndent(from: number, to: number, columns: number): void {
    this.forEachLine(from, to, (format) => {
      format.codeIndentColumns = columns;
    });
  }

  /**
   * Makes the blank line after the block that ends at `blockEnd` a gap line, if it lies inside
   * the block this layout is for.
   */
  addGapAfter(blockEnd: number): void {
    const lastLine = this.doc.lineAt(blockEnd);
    if (lastLine.number >= this.doc.lines) return;
    const next = this.doc.line(lastLine.number + 1);
    if (next.from > this.blockTo || !isGapLine(next)) return;
    this.formatAt(next.from).classes.push(GAP_CLASS);
  }

  /** Emits the line decorations and the spacers that replace source indentation. */
  finish(decorations: Range<Decoration>[]): void {
    for (const format of this.formats.values()) {
      const prefixWidthPx = this.layOutPrefix(format, decorations);
      const style = lineStyle(format, prefixWidthPx);
      if (format.classes.length === 0 && style === '') continue;
      decorations.push(
        Decoration.line({
          ...(format.classes.length > 0 ? { class: format.classes.join(' ') } : {}),
          ...(style === '' ? {} : { attributes: { style } }),
        }).range(format.line.from),
      );
    }
  }

  /**
   * Walks the line's prefix — runs of whitespace and the markers between them — and returns its
   * total width. The first run of whitespace takes up whatever the markers leave of the indent.
   */
  private layOutPrefix(format: LineFormat, decorations: Range<Decoration>[]): number {
    const { line, prefixMarks } = format;
    let prefixWidthPx = 0;
    for (const mark of prefixMarks) prefixWidthPx += mark.widthPx;
    if (format.contentIndentPx === 0) return prefixWidthPx;

    let spareWidthPx = Math.max(0, format.contentIndentPx - prefixWidthPx);
    const whitespaceLimit =
      format.codeIndentColumns === null ? line.to : line.from + format.codeIndentColumns;
    let position = line.from;
    let markIndex = 0;
    for (;;) {
      const whitespaceEnd = this.skipWhitespace(position, Math.min(line.to, whitespaceLimit));
      const mark = prefixMarks[markIndex];
      const isBeforeMark = mark !== undefined && mark.from === whitespaceEnd;
      // Whitespace that leads to a marker, or to the text of a continuation line, is prefix;
      // whitespace after the last marker belongs to the text.
      if (whitespaceEnd > position && (isBeforeMark || prefixMarks.length === 0)) {
        decorations.push(indentSpacer(spareWidthPx).range(position, whitespaceEnd));
        prefixWidthPx += spareWidthPx;
        spareWidthPx = 0;
      }
      if (!isBeforeMark) return prefixWidthPx;
      position = mark.to;
      markIndex += 1;
    }
  }

  private skipWhitespace(from: number, limit: number): number {
    if (from >= limit) return from;
    const text = this.doc.sliceString(from, limit);
    let offset = 0;
    while (offset < text.length) {
      const code = text.charCodeAt(offset);
      if (code !== SPACE && code !== TAB) break;
      offset += 1;
    }
    return from + offset;
  }

  private forEachLine(from: number, to: number, visit: (format: LineFormat) => void): void {
    const start = Math.max(from, this.blockFrom);
    const end = Math.min(to, this.blockTo);
    let line = this.doc.lineAt(start);
    for (;;) {
      visit(this.formatOf(line));
      if (line.to >= end || line.number >= this.doc.lines) return;
      line = this.doc.line(line.number + 1);
    }
  }

  private formatAt(position: number): LineFormat {
    return this.formatOf(this.doc.lineAt(position));
  }

  private formatOf(line: Line): LineFormat {
    let format = this.formats.get(line.from);
    if (format === undefined) {
      format = {
        line,
        classes: [],
        contentIndentPx: 0,
        quoteBarsPx: [],
        prefixMarks: [],
        codeIndentColumns: null,
      };
      this.formats.set(line.from, format);
    }
    return format;
  }
}

/** The class of a blank line that separates two blocks: it is only as tall as the block gap. */
export const GAP_CLASS = 'il-gap';

/** A line that holds nothing but whitespace and quote marks. */
export function isGapLine(line: Line): boolean {
  return BLANK_OR_QUOTE_MARKS.test(line.text);
}

const QUOTE_BAR = 'linear-gradient(var(--il-quote-bar-color),var(--il-quote-bar-color))';

function lineStyle(format: LineFormat, prefixWidthPx: number): string {
  let style = '';
  if (format.contentIndentPx > 0 || prefixWidthPx > 0) {
    style += `padding-left:${format.contentIndentPx}px;text-indent:-${prefixWidthPx}px;`;
  }
  if (format.quoteBarsPx.length > 0) {
    const images = format.quoteBarsPx.map(() => QUOTE_BAR).join(',');
    const positions = format.quoteBarsPx.map((left) => `${left}px 0`).join(',');
    style +=
      `background-image:${images};background-position:${positions};` +
      'background-size:var(--il-quote-bar-width) 100%;background-repeat:no-repeat;';
  }
  return style;
}

/** The width of the marker column of an ordered list whose longest marker is `markerLength`. */
export function orderedMarkerWidthPx(markerLength: number): number {
  return LIST_INDENT_PX + LIST_DIGIT_PX * Math.max(0, markerLength - 2);
}
