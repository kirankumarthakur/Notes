import { EditorSelection, EditorState } from '@codemirror/state';
import type { StateCommand } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import {
  continueMarkup,
  deleteMarkup,
  handleShiftTab,
  handleTab,
  indentListItem,
  insertLink,
  markdownKeymap,
  outdentListItem,
  toggleBold,
  toggleHeading,
  toggleInlineCode,
  toggleItalic,
  toggleStrikethrough,
} from './commands';
import { markdownLanguage } from './markdown-language';

/**
 * Runs a command on a document written with the selection marked in it: `|` is the cursor, and
 * a pair of `|` the selection. Returns the result in the same notation.
 */
function run(command: StateCommand, marked: string, isReadOnly = false): string {
  const first = marked.indexOf('|');
  const second = marked.indexOf('|', first + 1);
  const doc = marked.replaceAll('|', '');
  const selection =
    second < 0 ? EditorSelection.cursor(first) : EditorSelection.range(first, second - 1);
  let state = EditorState.create({
    doc,
    selection,
    extensions: [markdownLanguage(), EditorState.readOnly.of(isReadOnly)],
  });
  command({
    state,
    dispatch: (transaction) => {
      state = transaction.state;
    },
  });
  const { from, to } = state.selection.main;
  const text = state.doc.toString();
  return from === to
    ? `${text.slice(0, from)}|${text.slice(from)}`
    : `${text.slice(0, from)}|${text.slice(from, to)}|${text.slice(to)}`;
}

describe('inline style toggles', () => {
  it('wrap the selection and keep it selected', () => {
    expect(run(toggleBold, 'a |word| b')).toBe('a **|word|** b');
    expect(run(toggleItalic, 'a |word| b')).toBe('a *|word|* b');
    expect(run(toggleInlineCode, 'a |word| b')).toBe('a `|word|` b');
    expect(run(toggleStrikethrough, 'a |word| b')).toBe('a ~~|word|~~ b');
  });

  it('unwrap text that already has the style', () => {
    expect(run(toggleBold, 'a **|word|** b')).toBe('a |word| b');
    expect(run(toggleBold, 'a **wo|rd** b')).toBe('a wo|rd b');
    expect(run(toggleInlineCode, 'a `wo|rd` b')).toBe('a wo|rd b');
  });

  it('tell emphasis from strong emphasis', () => {
    expect(run(toggleItalic, 'a **|word|** b')).toBe('a ***|word|*** b');
    expect(run(toggleBold, 'a ***|word|*** b')).toBe('a *|word|* b');
  });

  it('type an empty pair around the cursor, and take it back', () => {
    expect(run(toggleBold, 'a | b')).toBe('a **|** b');
    expect(run(toggleBold, 'a **|** b')).toBe('a | b');
  });

  it('do nothing to a read-only document', () => {
    expect(run(toggleBold, 'a |word| b', true)).toBe('a |word| b');
  });
});

describe('insertLink', () => {
  it('makes the selection the link text and waits for the target', () => {
    expect(run(insertLink, 'see |the site| now')).toBe('see [the site](|) now');
  });

  it('makes a selected URL the target and waits for the text', () => {
    expect(run(insertLink, 'see |https://example.com| now')).toBe(
      'see [|](https://example.com) now',
    );
  });

  it('types an empty link at the cursor', () => {
    expect(run(insertLink, 'a | b')).toBe('a [](|) b');
  });
});

describe('toggleHeading', () => {
  it('makes a line a heading, changes its level and removes it', () => {
    expect(run(toggleHeading(2), 'Ti|tle')).toBe('## Ti|tle');
    expect(run(toggleHeading(3), '## Ti|tle')).toBe('### Ti|tle');
    expect(run(toggleHeading(2), '## Ti|tle')).toBe('Ti|tle');
    expect(run(toggleHeading(0), '#### Ti|tle')).toBe('Ti|tle');
  });

  it('applies to every selected line', () => {
    expect(run(toggleHeading(1), 'o|ne\n# two\nth|ree')).toBe('# o|ne\ntwo\n# th|ree');
  });

  it('rejects a level that is not a heading level', () => {
    expect(() => toggleHeading(7)).toThrow(RangeError);
    expect(() => toggleHeading(1.5)).toThrow(RangeError);
  });
});

describe('list and quote continuation', () => {
  it('continues a bullet list, a numbered list and a quotation', () => {
    expect(run(continueMarkup, '- one|')).toBe('- one\n- |');
    expect(run(continueMarkup, '1. one|')).toBe('1. one\n2. |');
    expect(run(continueMarkup, '> one|')).toBe('> one\n> |');
    expect(run(continueMarkup, '- [x] done|')).toBe('- [x] done\n- [ ] |');
  });

  it('ends the list or quotation on an empty line of it, leaving a blank line behind', () => {
    expect(run(continueMarkup, '- one\n- |')).toBe('- one\n\n|');
    expect(run(continueMarkup, '1. one\n2. |')).toBe('1. one\n\n|');
    expect(run(continueMarkup, '- [ ] one\n- [ ] |')).toBe('- [ ] one\n\n|');
    expect(run(continueMarkup, '> one\n> |')).toBe('> one\n\n|');
    expect(run(continueMarkup, '- one\n\n- |')).toBe('- one\n\n|');
  });

  it('lifts an empty nested item one level', () => {
    expect(run(continueMarkup, '- one\n  - two\n  - |')).toBe('- one\n  - two\n- |');
  });

  it('leaves a plain line break to the default binding', () => {
    expect(run(continueMarkup, 'one| two')).toBe('one| two');
  });

  it('removes the marker with Backspace at the start of an item', () => {
    expect(run(deleteMarkup, '- one\n- |two')).toBe('- one\n  |two');
  });
});

describe('list indentation', () => {
  it('nests an item under the one before it, with all of its lines', () => {
    expect(run(indentListItem, '- one\n- tw|o\n  more')).toBe('- one\n  - tw|o\n    more');
    expect(run(indentListItem, '10. one\n11. tw|o')).toBe('10. one\n    11. tw|o');
  });

  it('leaves the first item of a list where it is', () => {
    expect(run(indentListItem, '- on|e\n- two')).toBe('- on|e\n- two');
  });

  it('lifts a nested item out, and leaves a top-level one', () => {
    expect(run(outdentListItem, '- one\n  - tw|o\n    more')).toBe('- one\n- tw|o\n  more');
    expect(run(outdentListItem, '- on|e')).toBe('- on|e');
  });

  it('is what Tab and Shift-Tab do in a list', () => {
    expect(run(handleTab, '- one\n- |two')).toBe('- one\n  - |two');
    expect(run(handleShiftTab, '- one\n  - |two')).toBe('- one\n- |two');
  });

  it('indents code with Tab and changes nothing in a paragraph', () => {
    expect(run(handleTab, '```\n|x\n```')).toBe('```\n  |x\n```');
    expect(run(handleShiftTab, '```\n  |x\n```')).toBe('```\n|x\n```');
    expect(run(handleTab, 'pla|in')).toBe('pla|in');
  });
});

describe('markdownKeymap', () => {
  function binding(key: string, index = 0) {
    const requests: string[] = [];
    const bindings = markdownKeymap((reason) => requests.push(reason)).filter(
      (candidate) => candidate.key === key,
    );
    return { run: bindings[index]?.run, requests };
  }

  function viewOf(doc: string, isReadOnly = false) {
    // The exit bindings only read the state; a full view is not needed to run them.
    const state = EditorState.create({ doc, extensions: EditorState.readOnly.of(isReadOnly) });
    return { state } as Parameters<NonNullable<ReturnType<typeof binding>['run']>>[0];
  }

  it('asks to leave on Escape', () => {
    const { run: escape, requests } = binding('Escape');
    expect(escape?.(viewOf('text'))).toBe(true);
    expect(requests).toEqual(['escape']);
  });

  it('asks to leave on Backspace only when the block is empty', () => {
    const { run: backspace, requests } = binding('Backspace');
    expect(backspace?.(viewOf('text'))).toBe(false);
    expect(requests).toEqual([]);
    expect(backspace?.(viewOf(''))).toBe(true);
    expect(requests).toEqual(['empty-backspace']);
  });

  it('binds the formatting keys', () => {
    const keys = markdownKeymap(() => undefined).map((candidate) => candidate.key);
    expect(keys).toEqual(
      expect.arrayContaining(['Mod-b', 'Mod-i', 'Mod-e', 'Mod-k', 'Tab', 'Shift-Tab', 'Enter']),
    );
  });
});
