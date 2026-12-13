import type { EditorState, Range } from '@codemirror/state';
import { Decoration } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import { linkDestination } from './image-widgets';
import { isRevealed } from './preview-state';
import type { DocumentRange } from './preview-state';

/** Hides a stretch of source without putting anything in its place. */
export const HIDDEN = Decoration.replace({});
/** Syntax that is shown because the cursor is in its node: present, but quiet. */
export const SYNTAX = Decoration.mark({ class: 'il-syntax' });

const INLINE_STYLE: Readonly<Record<string, Decoration>> = {
  Emphasis: Decoration.mark({ class: 'il-emphasis' }),
  StrongEmphasis: Decoration.mark({ class: 'il-strong' }),
  Strikethrough: Decoration.mark({ class: 'il-strikethrough' }),
  InlineCode: Decoration.mark({ class: 'il-inline-code' }),
};

const INLINE_MARK_NAMES: ReadonlySet<string> = new Set([
  'EmphasisMark',
  'StrikethroughMark',
  'CodeMark',
]);

const URL_SOURCE = Decoration.mark({ class: 'il-syntax il-url' });
const EXPLICIT_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
/** The attribute that carries a link's target on the element drawn for it. */
export const LINK_TARGET_ATTRIBUTE = 'data-href';

function linkDecoration(target: string): Decoration {
  return Decoration.mark({ class: 'il-link', attributes: { [LINK_TARGET_ATTRIBUTE]: target } });
}

function showOrHide(
  isShown: boolean,
  from: number,
  to: number,
  decorations: Range<Decoration>[],
): void {
  if (from < to) decorations.push((isShown ? SYNTAX : HIDDEN).range(from, to));
}

/**
 * Decorations for emphasis, strong emphasis, strikethrough and inline code: the content is
 * styled, and the marks around it show only while the cursor is in the node.
 *
 * @returns false if `node` is not one of these.
 */
export function decorateStyledSpan(
  node: SyntaxNode,
  reveal: readonly DocumentRange[] | null,
  decorations: Range<Decoration>[],
): boolean {
  const style = INLINE_STYLE[node.name];
  if (style === undefined) return false;
  decorations.push(style.range(node.from, node.to));
  const isShown = isRevealed(reveal, node.from, node.to);
  for (let child = node.firstChild; child !== null; child = child.nextSibling) {
    if (INLINE_MARK_NAMES.has(child.name)) showOrHide(isShown, child.from, child.to, decorations);
  }
  return true;
}

/**
 * Decorations for `[text](target)`: the text becomes a link carrying its target, and the
 * brackets and target show only while the cursor is in the node. A bracket pair without a
 * target — a reference link, or just text in brackets — is left as written.
 */
export function decorateLink(
  state: EditorState,
  node: SyntaxNode,
  reveal: readonly DocumentRange[] | null,
  decorations: Range<Decoration>[],
): void {
  const url = node.getChild('URL');
  const [opening, closing] = node.getChildren('LinkMark');
  if (url === null || opening === undefined || closing === undefined) return;

  const target = linkDestination(state.sliceDoc(url.from, url.to));
  if (opening.to < closing.from) {
    decorations.push(linkDecoration(target).range(opening.to, closing.from));
  }
  if (isRevealed(reveal, node.from, node.to)) {
    decorations.push(SYNTAX.range(opening.from, opening.to));
    decorations.push(SYNTAX.range(closing.from, url.from));
    decorations.push(URL_SOURCE.range(url.from, url.to));
    if (url.to < node.to) decorations.push(SYNTAX.range(url.to, node.to));
  } else {
    decorations.push(HIDDEN.range(opening.from, opening.to));
    decorations.push(HIDDEN.range(closing.from, node.to));
  }
}

/** Decorations for `<https://…>`: a link whose angle brackets show only under the cursor. */
export function decorateAutolink(
  state: EditorState,
  node: SyntaxNode,
  reveal: readonly DocumentRange[] | null,
  decorations: Range<Decoration>[],
): void {
  const url = node.getChild('URL');
  if (url === null) return;
  decorations.push(linkDecoration(state.sliceDoc(url.from, url.to)).range(url.from, url.to));
  const isShown = isRevealed(reveal, node.from, node.to);
  showOrHide(isShown, node.from, url.from, decorations);
  showOrHide(isShown, url.to, node.to, decorations);
}

/**
 * Decorations for a bare URL in running text. Only one with an explicit scheme is a link, as in
 * the HTML export; `www.example.com` stays text.
 */
export function decorateBareUrl(
  state: EditorState,
  node: SyntaxNode,
  decorations: Range<Decoration>[],
): void {
  const target = state.sliceDoc(node.from, node.to);
  if (EXPLICIT_SCHEME.test(target)) {
    decorations.push(linkDecoration(target).range(node.from, node.to));
  }
}

/** Decorations for `\*`: the backslash shows only while the cursor is at the escape. */
export function decorateEscape(
  node: SyntaxNode,
  reveal: readonly DocumentRange[] | null,
  decorations: Range<Decoration>[],
): void {
  showOrHide(isRevealed(reveal, node.from, node.to), node.from, node.from + 1, decorations);
}

/**
 * Decorations for the `#` marks of a heading: with the space after them they show only while
 * the cursor is on the heading.
 */
export function decorateHeadingMarks(
  state: EditorState,
  heading: SyntaxNode,
  reveal: readonly DocumentRange[] | null,
  decorations: Range<Decoration>[],
): void {
  const isShown = isRevealed(reveal, heading.from, heading.to);
  for (const mark of heading.getChildren('HeaderMark')) {
    if (mark.from === heading.from) {
      const hasSpace = state.sliceDoc(mark.to, mark.to + 1) === ' ';
      showOrHide(isShown, mark.from, hasSpace ? mark.to + 1 : mark.to, decorations);
    } else {
      // A closing run of hashes; the space before it goes with it.
      const hasSpace = state.sliceDoc(mark.from - 1, mark.from) === ' ';
      showOrHide(isShown, hasSpace ? mark.from - 1 : mark.from, mark.to, decorations);
    }
  }
}
