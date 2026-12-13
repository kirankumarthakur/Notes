import { indentLess, indentMore } from '@codemirror/commands';
import {
  deleteMarkupBackward,
  insertNewlineContinueMarkupCommand,
} from '@codemirror/lang-markdown';
import { syntaxTree } from '@codemirror/language';
import { EditorSelection } from '@codemirror/state';
import type { ChangeSpec, EditorState, StateCommand, Transaction } from '@codemirror/state';
import type { KeyBinding } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';

/** An inline style that is written by wrapping text in a marker. */
interface WrapStyle {
  readonly nodeName: string;
  readonly markName: string;
  readonly marker: string;
}

const BOLD: WrapStyle = { nodeName: 'StrongEmphasis', markName: 'EmphasisMark', marker: '**' };
const ITALIC: WrapStyle = { nodeName: 'Emphasis', markName: 'EmphasisMark', marker: '*' };
const CODE: WrapStyle = { nodeName: 'InlineCode', markName: 'CodeMark', marker: '`' };
const STRIKETHROUGH: WrapStyle = {
  nodeName: 'Strikethrough',
  markName: 'StrikethroughMark',
  marker: '~~',
};

/** The innermost node named `name` that covers `[from, to]`. */
function enclosingNode(
  state: EditorState,
  from: number,
  to: number,
  name: string,
): SyntaxNode | null {
  const tree = syntaxTree(state);
  for (const side of [1, -1] as const) {
    let node: SyntaxNode | null = tree.resolveInner(from, side);
    for (; node !== null; node = node.parent) {
      if (node.name === name && node.from <= from && node.to >= to) return node;
    }
  }
  return null;
}

/**
 * Toggles a wrapping style on each selection range: inside text that already has the style, the
 * marks around it are removed; otherwise the selection is wrapped — or, with nothing selected,
 * an empty pair is typed with the cursor between its halves.
 */
function toggleWrap(style: WrapStyle): StateCommand {
  return ({ state, dispatch }) => {
    if (state.readOnly) return false;
    const transaction = state.changeByRange((range) => {
      const styled = enclosingNode(state, range.from, range.to, style.nodeName);
      const opening = styled?.firstChild ?? null;
      const closing = styled?.lastChild ?? null;
      if (
        opening !== null &&
        closing !== null &&
        opening.name === style.markName &&
        closing.name === style.markName &&
        opening.to <= closing.from
      ) {
        const changes = state.changes([
          { from: opening.from, to: opening.to },
          { from: closing.from, to: closing.to },
        ]);
        return { changes, range: range.map(changes) };
      }
      const { marker } = style;
      if (
        range.empty &&
        state.sliceDoc(range.from - marker.length, range.from) === marker &&
        state.sliceDoc(range.from, range.from + marker.length) === marker
      ) {
        // An empty pair, just typed by this command: toggling again takes it back.
        const changes = state.changes({
          from: range.from - marker.length,
          to: range.from + marker.length,
        });
        return { changes, range: range.map(changes) };
      }
      const changes = state.changes([
        { from: range.from, insert: marker },
        { from: range.to, insert: marker },
      ]);
      return {
        changes,
        range: EditorSelection.range(range.anchor + marker.length, range.head + marker.length),
      };
    });
    dispatch(state.update(transaction, { scrollIntoView: true, userEvent: 'input.format' }));
    return true;
  };
}

/** Toggles `**strong**` on the selection. */
export const toggleBold: StateCommand = toggleWrap(BOLD);
/** Toggles `*emphasis*` on the selection. */
export const toggleItalic: StateCommand = toggleWrap(ITALIC);
/** Toggles `` `code` `` on the selection. */
export const toggleInlineCode: StateCommand = toggleWrap(CODE);
/** Toggles `~~strikethrough~~` on the selection. */
export const toggleStrikethrough: StateCommand = toggleWrap(STRIKETHROUGH);

const EXPLICIT_SCHEME = /^[a-z][a-z0-9+.-]*:\S+$/i;

/**
 * Turns the selection into a link: selected text becomes the link text with the cursor where
 * the target goes; a selected URL becomes the target with the cursor where the text goes.
 */
export const insertLink: StateCommand = ({ state, dispatch }) => {
  if (state.readOnly) return false;
  const transaction = state.changeByRange((range) => {
    const selected = state.sliceDoc(range.from, range.to);
    const isTarget = EXPLICIT_SCHEME.test(selected);
    const insert = isTarget ? `[](${selected})` : `[${selected}]()`;
    const cursor = isTarget ? range.from + 1 : range.from + insert.length - 1;
    return {
      changes: { from: range.from, to: range.to, insert },
      range: EditorSelection.cursor(cursor),
    };
  });
  dispatch(state.update(transaction, { scrollIntoView: true, userEvent: 'input.format' }));
  return true;
};

const HEADING_PREFIX = /^( {0,3})(#{1,6})(?:[ \t]+|$)/;

/**
 * Makes every selected line a heading of `level`, or a plain line again if it already is one of
 * that level. Level 0 removes any heading.
 *
 * @throws RangeError unless `level` is an integer from 0 to 6.
 */
export function toggleHeading(level: number): StateCommand {
  if (!Number.isInteger(level) || level < 0 || level > 6) {
    throw new RangeError(`A heading level is an integer from 0 to 6, not ${level}`);
  }
  return ({ state, dispatch }) => {
    if (state.readOnly) return false;
    const changes: ChangeSpec[] = [];
    let lastLineNumber = 0;
    for (const range of state.selection.ranges) {
      const lastLine = state.doc.lineAt(range.to);
      let line = state.doc.lineAt(range.from);
      for (;;) {
        if (line.number > lastLineNumber) {
          lastLineNumber = line.number;
          const existing = HEADING_PREFIX.exec(line.text);
          const existingLevel = existing?.[2]?.length ?? 0;
          const prefixLength = existing === null ? 0 : existing[0].length;
          const insert = level === 0 || existingLevel === level ? '' : `${'#'.repeat(level)} `;
          changes.push({ from: line.from, to: line.from + prefixLength, insert });
        }
        if (line.number >= lastLine.number) break;
        line = state.doc.line(line.number + 1);
      }
    }
    const changeSet = state.changes(changes);
    dispatch(
      state.update({
        changes: changeSet,
        selection: state.selection.map(changeSet, 1),
        scrollIntoView: true,
        userEvent: 'input.format',
      }),
    );
    return true;
  };
}

function ancestorNamed(node: SyntaxNode | null, ...names: string[]): SyntaxNode | null {
  for (let current = node; current !== null; current = current.parent) {
    if (names.includes(current.name)) return current;
  }
  return null;
}

/** The list item the position is in, judged from the start of its line's text. */
function listItemAt(state: EditorState, position: number): SyntaxNode | null {
  const line = state.doc.lineAt(position);
  const textStart = line.from + (/^\s*/.exec(line.text)?.[0].length ?? 0);
  return ancestorNamed(syntaxTree(state).resolveInner(textStart, 1), 'ListItem');
}

/** How far the text of a list item is indented from the start of its marker. */
function contentOffset(state: EditorState, item: SyntaxNode): number {
  const mark = item.getChild('ListMark');
  if (mark === null) return 2;
  const spaces = /^[ \t]*/.exec(state.sliceDoc(mark.to, state.doc.lineAt(mark.to).to));
  // A marker followed by more than four spaces starts an indented code block, not deeper text.
  const gap = Math.min(Math.max(spaces?.[0].length ?? 1, 1), 4);
  return mark.to - mark.from + gap;
}

function forEachLineOf(
  state: EditorState,
  items: readonly SyntaxNode[],
  visit: (lineFrom: number, text: string) => void,
): void {
  let lastLineNumber = 0;
  for (const item of items) {
    const lastLine = state.doc.lineAt(item.to);
    let line = state.doc.lineAt(item.from);
    for (;;) {
      if (line.number > lastLineNumber) {
        lastLineNumber = line.number;
        visit(line.from, line.text);
      }
      if (line.number >= lastLine.number) break;
      line = state.doc.line(line.number + 1);
    }
  }
}

function selectedListItems(state: EditorState): SyntaxNode[] {
  const items: SyntaxNode[] = [];
  for (const range of state.selection.ranges) {
    const item = listItemAt(state, range.head);
    if (item !== null && !items.some((known) => known.from === item.from)) items.push(item);
  }
  return items.sort((first, second) => first.from - second.from);
}

function dispatchIndentation(
  state: EditorState,
  dispatch: (transaction: Transaction) => void,
  changes: ChangeSpec[],
): void {
  if (changes.length === 0) return;
  const changeSet = state.changes(changes);
  dispatch(
    state.update({
      changes: changeSet,
      selection: state.selection.map(changeSet, 1),
      scrollIntoView: true,
      userEvent: 'input.indent',
    }),
  );
}

/**
 * Nests the list item under the cursor into the item before it, by indenting all of its lines
 * to that item's text. The first item of a list has nothing to nest into and stays.
 *
 * @returns false when the cursor is not in a list item.
 */
export const indentListItem: StateCommand = ({ state, dispatch }) => {
  if (state.readOnly) return false;
  const items = selectedListItems(state);
  if (items.length === 0) return false;
  const changes: ChangeSpec[] = [];
  for (const item of items) {
    const previous = item.prevSibling;
    if (previous === null || previous.name !== 'ListItem') continue;
    const insert = ' '.repeat(contentOffset(state, previous));
    forEachLineOf(state, [item], (lineFrom, text) => {
      if (text.trim() !== '') changes.push({ from: lineFrom, insert });
    });
  }
  dispatchIndentation(state, dispatch, changes);
  return true;
};

/**
 * Lifts the list item under the cursor out of the item it is nested in, by removing that item's
 * indentation from all of its lines. A top-level item stays.
 *
 * @returns false when the cursor is not in a list item.
 */
export const outdentListItem: StateCommand = ({ state, dispatch }) => {
  if (state.readOnly) return false;
  const items = selectedListItems(state);
  if (items.length === 0) return false;
  const changes: ChangeSpec[] = [];
  for (const item of items) {
    const parentItem = ancestorNamed(item.parent, 'ListItem');
    if (parentItem === null) continue;
    const width = contentOffset(state, parentItem);
    forEachLineOf(state, [item], (lineFrom, text) => {
      const indentation = /^ */.exec(text)?.[0].length ?? 0;
      const removed = Math.min(indentation, width);
      if (removed > 0) changes.push({ from: lineFrom, to: lineFrom + removed });
    });
  }
  dispatchIndentation(state, dispatch, changes);
  return true;
};

function isInCode(state: EditorState): boolean {
  const { head } = state.selection.main;
  const node = syntaxTree(state).resolveInner(head, -1);
  return ancestorNamed(node, 'FencedCode', 'CodeBlock') !== null;
}

/**
 * Tab: nests a list item, indents code, and otherwise does nothing — but is still handled, so
 * that focus does not leave the text block for whatever control comes next on the page.
 */
export const handleTab: StateCommand = (target) => {
  if (target.state.readOnly) return false;
  if (isInCode(target.state)) return indentMore(target);
  indentListItem(target);
  return true;
};

/** Shift-Tab: the reverse of {@link handleTab}. */
export const handleShiftTab: StateCommand = (target) => {
  if (target.state.readOnly) return false;
  if (isInCode(target.state)) return indentLess(target);
  outdentListItem(target);
  return true;
};

const continueListOrQuote = insertNewlineContinueMarkupCommand({ nonTightLists: false });
/** A top-level line that holds a list or quote marker and nothing after it. */
const EMPTY_MARKER_LINE = /^(?:>|[-+*]|\d{1,9}[.)])(?:[ \t]+\[[ xX]\])?[ \t]*$/;

/**
 * Enter on an empty top-level list item or quoted line: the marker goes, and a blank line is
 * left before the cursor. Without the blank line, what is typed next would by Markdown's rules
 * still belong to the list or quotation above.
 */
const leaveListOrQuote: StateCommand = ({ state, dispatch }) => {
  const { main } = state.selection;
  if (state.readOnly || state.selection.ranges.length > 1 || !main.empty) return false;
  const line = state.doc.lineAt(main.head);
  if (!EMPTY_MARKER_LINE.test(line.text)) return false;
  const container = ancestorNamed(
    syntaxTree(state).resolveInner(line.from, 1),
    'ListItem',
    'Blockquote',
  );
  if (container === null) return false;
  const isAfterText = line.number > 1 && state.doc.line(line.number - 1).text.trim() !== '';
  const insert = isAfterText ? state.lineBreak : '';
  dispatch(
    state.update({
      changes: { from: line.from, to: line.to, insert },
      selection: EditorSelection.cursor(line.from + insert.length),
      scrollIntoView: true,
      userEvent: 'input',
    }),
  );
  return true;
};

/**
 * Enter: continues the list or quotation of the current line, or ends it on an empty item. An
 * empty item always ends its list; it never turns a tight list into a loose one first.
 */
export const continueMarkup: StateCommand = (target) =>
  leaveListOrQuote(target) || continueListOrQuote(target);
/** Backspace at the start of a list item or quoted line: removes its marker. */
export const deleteMarkup: StateCommand = deleteMarkupBackward;

/** Why the user asked to leave the editor. */
export type ExitReason = 'escape' | 'empty-backspace';

/**
 * The editor's own key bindings: formatting, lists, and the two ways out of a block. Escape
 * always asks to leave; Backspace asks only when there is nothing left to delete.
 */
export function markdownKeymap(onExitRequest: (reason: ExitReason) => void): KeyBinding[] {
  const headings: KeyBinding[] = [0, 1, 2, 3, 4, 5, 6].map((level) => ({
    key: `Mod-Alt-${level}`,
    run: toggleHeading(level),
  }));
  return [
    {
      key: 'Escape',
      run: () => {
        onExitRequest('escape');
        return true;
      },
    },
    {
      key: 'Backspace',
      run: ({ state }) => {
        if (state.readOnly || state.doc.length > 0) return false;
        onExitRequest('empty-backspace');
        return true;
      },
    },
    { key: 'Enter', run: continueMarkup },
    { key: 'Backspace', run: deleteMarkup },
    { key: 'Tab', run: handleTab },
    { key: 'Shift-Tab', run: handleShiftTab },
    { key: 'Mod-b', run: toggleBold },
    { key: 'Mod-i', run: toggleItalic },
    { key: 'Mod-e', run: toggleInlineCode },
    { key: 'Mod-Shift-x', run: toggleStrikethrough },
    { key: 'Mod-k', run: insertLink },
    ...headings,
  ];
}
