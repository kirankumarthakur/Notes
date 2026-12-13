import { commonmarkLanguage, markdown } from '@codemirror/lang-markdown';
import type { LanguageSupport } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { matchMathSpan, scanMathSpans } from '@inkleaf/markdown';
import {
  Autolink,
  Strikethrough,
  Table,
  TaskList,
  parser as commonmarkParser,
} from '@lezer/markdown';
import type {
  BlockContext,
  BlockParser,
  Element,
  InlineContext,
  InlineParser,
  Line,
  MarkdownConfig,
  MarkdownExtension,
  MarkdownParser,
} from '@lezer/markdown';

/** Names of the syntax nodes this module adds to the Markdown tree. */
export const MATH_NODE = {
  /** `$…$`. */
  inline: 'InlineMath',
  /** `$$…$$`, on one line or across several. */
  display: 'DisplayMath',
  /** An opening or closing delimiter; the math body lies between the two marks of a node. */
  mark: 'MathMark',
} as const;

const DOLLAR = 0x24;
const BACKTICK = 0x60;
const BACKSLASH = 0x5c;
const DISPLAY_DELIMITER = '$$';
/** A line that opens a fenced code block, as `@inkleaf/markdown`'s scanner recognises one. */
const FENCE_OPENING = /^(?:`{3,}[^`]*|~{3,}.*)$/;

/**
 * `$…$` and `$$…$$` inside inline content. Which dollars are math is decided by
 * `matchMathSpan`, the same function the HTML export scans with, so the editor and an export
 * never disagree about a formula. Escapes and code spans are consumed by the parsers that run
 * before this one, which is the scanner's "first construct to open wins".
 */
const mathInlineParser: InlineParser = {
  name: 'Math',
  before: 'Emphasis',
  parse(context, next, position) {
    if (next !== DOLLAR) return -1;
    const span = matchMathSpan(context.text, position - context.offset);
    if (span === null) {
      // Like the scanner, step over both dollars of a `$$` that opens nothing, so the second is
      // not tried as an opener on its own.
      return context.char(position + 1) === DOLLAR ? position + 2 : -1;
    }
    const from = context.offset + span.from;
    const to = context.offset + span.to;
    const name = span.display === 'display' ? MATH_NODE.display : MATH_NODE.inline;
    return context.addElement(
      context.elt(name, from, to, [
        context.elt(MATH_NODE.mark, from, context.offset + span.bodyFrom),
        context.elt(MATH_NODE.mark, context.offset + span.bodyTo, to),
      ]),
    );
  },
};

/**
 * Code spans by the scanner's rule: a run of backticks pairs with the next run of exactly the
 * same length, and a run with no partner is literal. This replaces the stock parser, which
 * refuses a run that directly follows an escaped backtick and would then see math where the
 * scanner and the export see code.
 */
const codeSpanInlineParser: InlineParser = {
  name: 'CodeSpan',
  before: 'InlineCode',
  parse(context, next, position) {
    if (next !== BACKTICK) return -1;
    const runLength = backtickRunLength(context, position);
    const bodyFrom = position + runLength;
    let offset = bodyFrom;
    while (offset < context.end) {
      if (context.char(offset) !== BACKTICK) {
        offset += 1;
        continue;
      }
      const closingLength = backtickRunLength(context, offset);
      if (closingLength === runLength) {
        const to = offset + closingLength;
        return context.addElement(
          context.elt('InlineCode', position, to, [
            context.elt('CodeMark', position, bodyFrom),
            context.elt('CodeMark', offset, to),
          ]),
        );
      }
      offset += closingLength;
    }
    return bodyFrom;
  },
};

function backtickRunLength(context: InlineContext, from: number): number {
  let offset = from;
  while (offset < context.end && context.char(offset) === BACKTICK) offset += 1;
  return offset - from;
}

function startsWithDisplayDelimiter(line: Line): boolean {
  return line.next === DOLLAR && line.text.charCodeAt(line.pos + 1) === DOLLAR;
}

/** True if a `$$` at the end of `content` would close display math rather than open it. */
function hasOpenDisplayMath(content: string): boolean {
  const probe = `${content}\n${DISPLAY_DELIMITER}`;
  const spans = scanMathSpans(probe);
  const last = spans[spans.length - 1];
  return last !== undefined && last.display === 'display' && last.to === probe.length;
}

/**
 * True if `content` holds a backtick run with no partner yet. A later line may still close it
 * into a code span, so what follows cannot be judged to be outside code.
 */
function hasUnpairedBacktickRun(content: string): boolean {
  let offset = 0;
  while (offset < content.length) {
    const code = content.charCodeAt(offset);
    if (code === BACKSLASH) {
      offset += 2;
    } else if (code === BACKTICK) {
      const runLength = stringBacktickRunLength(content, offset);
      const closingEnd = matchingBacktickRunEnd(content, offset + runLength, runLength);
      if (closingEnd < 0) return true;
      offset = closingEnd;
    } else {
      offset += 1;
    }
  }
  return false;
}

function stringBacktickRunLength(content: string, from: number): number {
  let offset = from;
  while (offset < content.length && content.charCodeAt(offset) === BACKTICK) offset += 1;
  return offset - from;
}

/** The offset just past the next run of exactly `runLength` backticks, or -1. */
function matchingBacktickRunEnd(content: string, from: number, runLength: number): number {
  let offset = from;
  while (offset < content.length) {
    if (content.charCodeAt(offset) !== BACKTICK) {
      offset += 1;
      continue;
    }
    const closingLength = stringBacktickRunLength(content, offset);
    offset += closingLength;
    if (closingLength === runLength) return offset;
  }
  return -1;
}

function isBlank(line: Line): boolean {
  return line.pos >= line.text.length;
}

function displayMathElement(context: BlockContext, from: number, length: number): Element {
  return context.elt(MATH_NODE.display, from, from + length, [
    context.elt(MATH_NODE.mark, from, from + DISPLAY_DELIMITER.length),
    context.elt(MATH_NODE.mark, from + length - DISPLAY_DELIMITER.length, from + length),
  ]);
}

/**
 * Display math that starts a line and runs over several.
 *
 * Markdown's block structure knows nothing of math, so a body line such as `- y` or `# z` would
 * end the paragraph and split the formula. The scanner does treat such a span as math, and the
 * export renders it; this parser claims the lines up to the closing `$$` so the editor agrees.
 * A `$$` that the scanner would not accept as an opener is left to ordinary paragraph parsing.
 */
const displayMathBlockParser: BlockParser = {
  name: 'DisplayMathBlock',
  before: 'FencedCode',
  endLeaf: (_context, line, leaf) =>
    startsWithDisplayDelimiter(line) &&
    !hasOpenDisplayMath(leaf.content) &&
    !hasUnpairedBacktickRun(leaf.content),
  parse(context, line) {
    if (!startsWithDisplayDelimiter(line)) return false;
    let text = line.text.slice(line.pos);
    // Math that closes on its first line, or a `$$` that opens nothing, is inline content.
    if (text.includes(DISPLAY_DELIMITER, DISPLAY_DELIMITER.length)) return false;

    const from = context.lineStart + line.pos;
    const baseIndent = line.baseIndent;
    for (;;) {
      const hasLine = context.nextLine();
      // A blank line, the end of the enclosing list item or quote, or a code fence ends the
      // paragraph without closing the math: the dollars are then literal text.
      if (
        !hasLine ||
        isBlank(line) ||
        line.baseIndent < baseIndent ||
        FENCE_OPENING.test(line.text.slice(line.pos))
      ) {
        break;
      }
      if (!line.text.includes(DISPLAY_DELIMITER)) {
        text += `\n${line.text}`;
        continue;
      }
      const span = matchMathSpan(`${text}\n${line.text}`, 0);
      // The body so far is empty, so this `$$` cannot close it; it may open math of its own.
      if (span === null) break;

      const lineEnd = text.length + 1 + line.text.length;
      const trailing = line.text.slice(line.text.length - (lineEnd - span.to));
      const children = [displayMathElement(context, from, span.to)];
      let to = from + span.to;
      if (trailing.trim() !== '') {
        children.push(...context.parser.parseInline(trailing, to));
        to = from + lineEnd;
      }
      context.addElement(context.elt('Paragraph', from, to, children));
      context.nextLine();
      return true;
    }
    context.addElement(
      context.elt('Paragraph', from, from + text.length, context.parser.parseInline(text, from)),
    );
    return true;
  },
};

/** The math extension on its own, for a parser built without CodeMirror. */
export const mathMarkdownExtension: MarkdownConfig = {
  defineNodes: [{ name: MATH_NODE.inline }, { name: MATH_NODE.display }, { name: MATH_NODE.mark }],
  parseInline: [codeSpanInlineParser, mathInlineParser],
  parseBlock: [displayMathBlockParser],
};

/**
 * What Inkleaf's Markdown adds to CommonMark: tables, task lists, strikethrough, bare links and
 * math. Raw HTML stays in the grammar (it is shown as text), as it does in the export.
 */
export const INKLEAF_MARKDOWN_EXTENSIONS: MarkdownExtension = [
  Table,
  TaskList,
  Strikethrough,
  Autolink,
  mathMarkdownExtension,
];

/**
 * A parser for a text block's Markdown with no editor attached: the same grammar the editor's
 * language uses, for tools and tests.
 */
export const markdownParser: MarkdownParser = commonmarkParser.configure(
  INKLEAF_MARKDOWN_EXTENSIONS,
);

/**
 * The CodeMirror language for a text block. Fenced code is highlighted by the grammar its info
 * string names, loaded on first use.
 */
export function markdownLanguage(): LanguageSupport {
  return markdown({
    base: commonmarkLanguage,
    extensions: INKLEAF_MARKDOWN_EXTENSIONS,
    codeLanguages: languages,
    addKeymap: false,
    completeHTMLTags: false,
  });
}
