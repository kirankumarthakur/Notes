import { EditorSelection } from '@codemirror/state';
import type { EditorState } from '@codemirror/state';
import { FakeTypstCompiler } from '@inkleaf/markdown';
import { describe, expect, it } from 'vitest';
import { createPreviewState, describeDecorations } from '../testing/preview-fixture';
import type { DescribedDecoration, PreviewFixtureOptions } from '../testing/preview-fixture';
import { ImageWidget } from './image-widgets';
import { BlockDecorationCache, inlineDecorations, livePreviewDecorations } from './live-preview';
import { MathWidget } from './math-widgets';
import { BulletWidget, TaskCheckboxWidget } from './task-widgets';

function preview(doc: string, options?: PreviewFixtureOptions): DescribedDecoration[] {
  const state = createPreviewState(doc, options);
  return describeDecorations(state, livePreviewDecorations(state));
}

const hiddenTexts = (decorations: readonly DescribedDecoration[]): string[] =>
  decorations.filter((decoration) => decoration.kind === 'hidden').map((d) => d.text);

const textsWithClass = (decorations: readonly DescribedDecoration[], name: string): string[] =>
  decorations
    .filter((decoration) => decoration.kind === 'mark' && decoration.classes.includes(name))
    .map((decoration) => decoration.text);

const lineAt = (
  decorations: readonly DescribedDecoration[],
  from: number,
): DescribedDecoration | undefined =>
  decorations.find((decoration) => decoration.kind === 'line' && decoration.from === from);

const mathWidgets = (decorations: readonly DescribedDecoration[]): MathWidget[] =>
  decorations.flatMap((d) => (d.widget instanceof MathWidget ? [d.widget] : []));

describe('syntax marks', () => {
  const doc = 'a **bold** and *soft* and `code` and ~~gone~~';

  it('are hidden everywhere while the editor has no focus', () => {
    const decorations = preview(doc);
    expect(hiddenTexts(decorations)).toEqual(['**', '**', '*', '*', '`', '`', '~~', '~~']);
    expect(textsWithClass(decorations, 'il-strong')).toEqual(['**bold**']);
    expect(textsWithClass(decorations, 'il-emphasis')).toEqual(['*soft*']);
    expect(textsWithClass(decorations, 'il-inline-code')).toEqual(['`code`']);
    expect(textsWithClass(decorations, 'il-strikethrough')).toEqual(['~~gone~~']);
  });

  it('show in the node under the cursor and stay hidden in the others', () => {
    const decorations = preview(doc, { cursor: 5 });
    expect(textsWithClass(decorations, 'il-syntax')).toEqual(['**', '**']);
    expect(hiddenTexts(decorations)).toEqual(['*', '*', '`', '`', '~~', '~~']);
  });

  it('show when the cursor is at the edge of the node', () => {
    expect(textsWithClass(preview(doc, { cursor: 2 }), 'il-syntax')).toEqual(['**', '**']);
    expect(textsWithClass(preview(doc, { cursor: 10 }), 'il-syntax')).toEqual(['**', '**']);
    expect(textsWithClass(preview(doc, { cursor: 1 }), 'il-syntax')).toEqual([]);
  });

  it('show in every node a selection touches', () => {
    const decorations = preview(doc, { cursor: [4, 18] });
    expect(textsWithClass(decorations, 'il-syntax')).toEqual(['**', '**', '*', '*']);
  });

  it('show in the outer node too when the cursor is in a nested one', () => {
    const decorations = preview('**bold *both* bold**', { cursor: 10 });
    expect(hiddenTexts(decorations)).toEqual([]);
    expect(textsWithClass(decorations, 'il-syntax')).toEqual(['**', '*', '*', '**']);
  });

  it('stay hidden in a read-only editor wherever its selection is', () => {
    const decorations = preview(doc, { cursor: 5, isReadOnly: true });
    expect(textsWithClass(decorations, 'il-syntax')).toEqual([]);
    expect(hiddenTexts(decorations)).toHaveLength(8);
  });

  it('hides the backslash of an escape', () => {
    expect(hiddenTexts(preview('2 \\* 3'))).toEqual(['\\']);
    expect(textsWithClass(preview('2 \\* 3', { cursor: 3 }), 'il-syntax')).toEqual(['\\']);
  });
});

describe('headings', () => {
  it('style the line and hide the marks with their space', () => {
    const decorations = preview('## Title\n\ntext');
    expect(lineAt(decorations, 0)?.classes).toEqual(['il-heading', 'il-heading-2']);
    expect(hiddenTexts(decorations)).toEqual(['## ']);
  });

  it('show the marks while the cursor is on the heading', () => {
    const decorations = preview('## Title\n\ntext', { cursor: 6 });
    expect(hiddenTexts(decorations)).toEqual([]);
    expect(textsWithClass(decorations, 'il-syntax')).toEqual(['## ']);
    // The line is styled the same either way.
    expect(lineAt(decorations, 0)?.classes).toEqual(['il-heading', 'il-heading-2']);
  });
});

describe('links', () => {
  it('carry their target and hide everything but their text', () => {
    const decorations = preview('see [the *site*](https://example.com "Home") now');
    const link = decorations.find((decoration) => decoration.classes.includes('il-link'));
    expect(link?.text).toBe('the *site*');
    expect(link?.attributes['data-href']).toBe('https://example.com');
    expect(hiddenTexts(decorations)).toEqual(['[', '*', '*', '](https://example.com "Home")']);
  });

  it('show their target while the cursor is inside', () => {
    const decorations = preview('see [site](https://example.com) now', { cursor: 6 });
    expect(hiddenTexts(decorations)).toEqual([]);
    expect(textsWithClass(decorations, 'il-url')).toEqual(['https://example.com']);
  });

  it('leave brackets without a target alone', () => {
    const decorations = preview('array[0] and [note]');
    expect(hiddenTexts(decorations)).toEqual([]);
    expect(decorations.filter((d) => d.classes.includes('il-link'))).toEqual([]);
  });

  it('make autolinks and bare URLs with a scheme links', () => {
    const decorations = preview('<https://a.example> https://b.example www.c.example');
    const targets = decorations
      .filter((decoration) => decoration.classes.includes('il-link'))
      .map((decoration) => decoration.attributes['data-href']);
    expect(targets).toEqual(['https://a.example', 'https://b.example']);
    expect(hiddenTexts(decorations)).toEqual(['<', '>']);
  });
});

describe('lists and quotations', () => {
  it('draw bullets, indent by level and hang the marker', () => {
    const doc = '- one\n  - two\n    more\n- three';
    const decorations = preview(doc);
    const bullets = decorations.filter((d) => d.widget instanceof BulletWidget);
    expect(bullets.map((bullet) => bullet.text)).toEqual(['- ', '- ', '- ']);

    expect(lineAt(decorations, 0)?.style).toBe('padding-left:24px;text-indent:-24px;');
    // The nested item: its source indentation is squeezed into one level, the marker another.
    expect(lineAt(decorations, 6)?.style).toBe('padding-left:48px;text-indent:-48px;');
    const spacers = decorations.filter((d) => d.classes.includes('il-indent'));
    expect(spacers.map((spacer) => [spacer.text, spacer.style])).toEqual([
      ['  ', 'width:24px'],
      ['    ', 'width:48px'],
    ]);
    // The continuation line starts where the item's text does.
    expect(lineAt(decorations, 14)?.style).toBe('padding-left:48px;text-indent:-48px;');
  });

  it('show the marker in a box of the same width while the cursor is at it', () => {
    const decorations = preview('- one', { cursor: 0 });
    expect(decorations.filter((d) => d.widget instanceof BulletWidget)).toEqual([]);
    const marker = decorations.find((d) => d.classes.includes('il-list-mark'));
    expect(marker?.text).toBe('- ');
    expect(marker?.style).toBe('width:24px');
    expect(lineAt(decorations, 0)?.style).toBe('padding-left:24px;text-indent:-24px;');
  });

  it('keep ordered markers as text in a column wide enough for the longest', () => {
    const decorations = preview('9. nine\n10. ten');
    const markers = decorations.filter((d) => d.classes.includes('il-list-number'));
    expect(markers.map((marker) => [marker.text, marker.style])).toEqual([
      ['9. ', 'width:34px'],
      ['10. ', 'width:34px'],
    ]);
    expect(lineAt(decorations, 0)?.style).toBe('padding-left:34px;text-indent:-34px;');
  });

  it('replace task markers with checkboxes that know their state', () => {
    const decorations = preview('- [ ] open\n- [x] done');
    const boxes = decorations.flatMap((d) =>
      d.widget instanceof TaskCheckboxWidget ? [[d.text, d.widget.isChecked]] : [],
    );
    expect(boxes).toEqual([
      ['[ ] ', false],
      ['[x] ', true],
    ]);
    // The list marker makes way for the box.
    expect(hiddenTexts(decorations)).toEqual(['- ', '- ']);
    expect(lineAt(decorations, 0)?.style).toBe('padding-left:24px;text-indent:-24px;');
    expect(lineAt(decorations, 11)?.classes).toContain('il-task-done');
  });

  it('show a task marker as text while the cursor is in it', () => {
    const decorations = preview('- [ ] open', { cursor: 3 });
    expect(decorations.filter((d) => d.widget instanceof TaskCheckboxWidget)).toEqual([]);
    expect(textsWithClass(decorations, 'il-task-source')).toEqual(['[ ] ']);
  });

  it('run a bar down a quotation and keep its marks in fixed boxes', () => {
    const decorations = preview('> one\n> two', { cursor: 3 });
    const marks = decorations.filter((d) => d.classes.includes('il-quote-mark'));
    expect(marks.map((mark) => [mark.text, mark.style])).toEqual([
      ['> ', 'width:16px'],
      ['> ', 'width:16px'],
    ]);
    // The mark under the cursor is not revealed until the cursor touches it.
    expect(marks.every((mark) => mark.classes.includes('il-prefix-hidden'))).toBe(true);
    const line = lineAt(decorations, 0);
    expect(line?.style).toContain('padding-left:16px;text-indent:-16px;');
    expect(line?.style).toContain('background-position:0px 0;');

    const revealed = preview('> one\n> two', { cursor: 1 });
    expect(textsWithClass(revealed, 'il-syntax')).toEqual(['> ']);
  });

  it('place the bar of a quotation inside a list item at the item', () => {
    const decorations = preview('- item\n\n  > quoted');
    const line = lineAt(decorations, 8);
    expect(line?.style).toContain('padding-left:40px;text-indent:-40px;');
    expect(line?.style).toContain('background-position:24px 0;');
  });
});

describe('code, rules and gaps', () => {
  const doc = 'text\n\n```js\nlet a;\n    b;\n```\n\n---\n\nend';

  it('style the lines of a code block and quieten its fences', () => {
    const decorations = preview(doc);
    expect(lineAt(decorations, 6)?.classes).toEqual(['il-code', 'il-code-first']);
    expect(lineAt(decorations, 12)?.classes).toEqual(['il-code']);
    expect(lineAt(decorations, 26)?.classes).toEqual(['il-code', 'il-code-last']);
    expect(textsWithClass(decorations, 'il-fence-hidden')).toEqual(['```', '```']);
    expect(textsWithClass(decorations, 'il-code-info')).toEqual(['js']);
    // The fences keep their lines: a code block is as tall with the cursor in it as without.
    expect(hiddenTexts(decorations)).toEqual([]);
  });

  it('show the fences while the cursor is in the block', () => {
    const decorations = preview(doc, { cursor: 14 });
    expect(textsWithClass(decorations, 'il-fence-hidden')).toEqual([]);
    expect(textsWithClass(decorations, 'il-syntax')).toEqual(['```', 'js', '```']);
  });

  it('keep the indentation of code inside a list item', () => {
    const decorations = preview('- item\n\n  ```\n      deep\n  ```');
    const spacers = decorations.filter((d) => d.classes.includes('il-indent'));
    expect(spacers.map((spacer) => spacer.text)).toEqual(['  ', '  ', '  ']);
  });

  it('draw a rule and hide its dashes', () => {
    const decorations = preview(doc);
    expect(lineAt(decorations, 31)?.classes).toEqual(['il-rule']);
    expect(textsWithClass(decorations, 'il-rule-hidden')).toEqual(['---']);
    expect(textsWithClass(preview(doc, { cursor: 32 }), 'il-rule-hidden')).toEqual([]);
  });

  it('make the first blank line after each block a gap line', () => {
    const decorations = preview(doc);
    const gaps = decorations.filter((d) => d.kind === 'line' && d.classes.includes('il-gap'));
    expect(gaps.map((gap) => gap.from)).toEqual([5, 30, 35]);
  });

  it('keeps blank lines inside code, and second blank lines, at full height', () => {
    const decorations = preview('a\n\n\nb\n\n```\nx\n\ny\n```');
    const gaps = decorations.filter((d) => d.kind === 'line' && d.classes.includes('il-gap'));
    expect(gaps.map((gap) => gap.from)).toEqual([2, 6]);
  });

  it('gives gap lines inside lists and quotations too', () => {
    const decorations = preview('- a\n\n- b\n\n> c\n>\n> d');
    const gaps = decorations.filter((d) => d.kind === 'line' && d.classes.includes('il-gap'));
    expect(gaps.map((gap) => gap.from)).toEqual([4, 9, 14]);
  });
});

describe('math', () => {
  it('replaces inline LaTeX with a widget of its body', () => {
    const decorations = preview('so $E = mc^2$ holds');
    const [widget] = mathWidgets(decorations);
    expect(widget?.request).toEqual({ source: 'E = mc^2', display: 'inline', isMarkup: false });
    expect(widget?.role).toBe('rendering');
    expect(decorations.find((d) => d.widget === widget)?.text).toBe('$E = mc^2$');
  });

  it('shows the source with a preview after it while the cursor is inside', () => {
    const decorations = preview('so $E = mc^2$ holds', { cursor: 6 });
    expect(textsWithClass(decorations, 'il-math-source')).toEqual(['$E = mc^2$']);
    const [widget] = mathWidgets(decorations);
    expect(widget?.role).toBe('preview');
    const placed = decorations.find((d) => d.widget === widget);
    expect([placed?.from, placed?.to]).toEqual([13, 13]);
  });

  it('replaces display math across its lines with one widget', () => {
    const doc = 'before\n\n$$\na + b\n$$\n\nafter';
    const decorations = preview(doc);
    const [widget] = mathWidgets(decorations);
    expect(widget?.request).toEqual({ source: '\na + b\n', display: 'display', isMarkup: false });
    expect(decorations.find((d) => d.widget === widget)?.text).toBe('$$\na + b\n$$');
    expect(textsWithClass(decorations, 'il-math-source')).toEqual([]);
  });

  it('shows display source with a preview under it while the cursor is inside', () => {
    const doc = 'before\n\n$$\na + b\n$$\n\nafter';
    const decorations = preview(doc, { cursor: 12 });
    expect(textsWithClass(decorations, 'il-math-source')).toEqual(['$$\na + b\n$$']);
    const [widget] = mathWidgets(decorations);
    expect(widget?.role).toBe('preview');
    expect(decorations.find((d) => d.widget === widget)?.from).toBe(19);
  });

  it('leaves Typst math as source when there is no compiler', () => {
    const decorations = preview('so $x^2$ holds\n\n$$\ny\n$$', { mathSyntax: 'typst' });
    expect(mathWidgets(decorations)).toEqual([]);
    expect(textsWithClass(decorations, 'il-math-source')).toEqual(['$x^2$', '$$\ny\n$$']);
  });

  it('typesets Typst math and fenced Typst through the compiler', () => {
    const doc = 'so $x^2$ holds\n\n```typst\n#strong[hi]\n```';
    const decorations = preview(doc, {
      mathSyntax: 'typst',
      typstCompiler: new FakeTypstCompiler(),
    });
    expect(mathWidgets(decorations).map((widget) => widget.request)).toEqual([
      { source: 'x^2', display: 'inline', isMarkup: false },
      { source: '#strong[hi]', display: 'display', isMarkup: true },
    ]);
    // The typeset fence is not also drawn as a code block.
    expect(decorations.filter((d) => d.classes.includes('il-code'))).toEqual([]);
  });

  it('typesets fenced Typst in a LaTeX block, and shows it as code under the cursor', () => {
    const doc = '$a$\n\n```typst\n= Title\n```';
    const options = { typstCompiler: new FakeTypstCompiler() };
    expect(mathWidgets(preview(doc, options)).map((widget) => widget.request.isMarkup)).toEqual([
      false,
      true,
    ]);
    const editing = preview(doc, { ...options, cursor: 16 });
    expect(lineAt(editing, 5)?.classes).toContain('il-code');
    expect(mathWidgets(editing).map((widget) => widget.role)).toEqual(['rendering', 'preview']);
  });

  it('does not typeset an ordinary code block or an unclosed Typst fence', () => {
    const options = { typstCompiler: new FakeTypstCompiler() };
    expect(mathWidgets(preview('```js\n$x$\n```', options))).toEqual([]);
    expect(mathWidgets(preview('```typst\n= Title', options))).toEqual([]);
  });

  it('gives widgets that typeset the same thing the same identity to CodeMirror', () => {
    const first = mathWidgets(preview('$a$ and $a$ and $b$'));
    const [one, two, three] = first;
    expect(one !== undefined && two !== undefined && one.eq(two)).toBe(true);
    expect(one !== undefined && three !== undefined && one.eq(three)).toBe(false);
  });
});

describe('images', () => {
  it('shows an asset through the resolver', () => {
    const decorations = preview('![A leaf](asset:abc)', {
      resolveAssetUrl: (assetHash) => `blob:${assetHash}`,
    });
    const widget = decorations.find((d) => d.widget instanceof ImageWidget)?.widget;
    expect(widget).toBeInstanceOf(ImageWidget);
    expect((widget as ImageWidget).source).toEqual({ url: 'blob:abc' });
    expect((widget as ImageWidget).alternativeText).toBe('A leaf');
  });

  it('does not load remote images or assets that are missing', () => {
    const sources = preview(
      '![a](https://example.com/a.png) ![b](asset:gone) ![c](pic.png)',
    ).flatMap((d) => (d.widget instanceof ImageWidget ? [d.widget.source] : []));
    expect(sources).toEqual([
      { url: null, reason: 'remote' },
      { url: null, reason: 'missing' },
      { url: null, reason: 'invalid' },
    ]);
  });
});

describe('computing only what is needed', () => {
  const doc = 'first *a*\n\nsecond *b*\n\nthird *c*';

  function inlineTexts(state: EditorState, from: number, to: number): string[] {
    return inlineDecorations(state, [{ from, to }])
      .filter((range) => range.from < range.to)
      .map((range) => state.sliceDoc(range.from, range.to));
  }

  it('decorates only the blocks that touch the visible ranges', () => {
    const state = createPreviewState(doc);
    expect(inlineTexts(state, 0, 5)).toEqual(['*a*', '*', '*']);
    expect(inlineTexts(state, 12, 14)).toEqual(['*b*', '*', '*']);
  });

  it('reuses the decorations of blocks an edit did not touch', () => {
    // The parser re-reads the blocks within a small margin of an edit; beyond it, it hands
    // back the trees it had, and the decorations that go with them are kept.
    const filler = 'Filler sentence that is not edited. '.repeat(5).trim();
    const mathDoc = `first $a$\n\n${filler}\n\nsecond *b*\n\n${filler}\n\nthird $c$`;
    const editAt = mathDoc.indexOf('second') + 6;
    const cache = new BlockDecorationCache();
    const whole = [{ from: 0, to: mathDoc.length + 10 }];
    const widgetsOf = (state: EditorState, decorationCache?: BlockDecorationCache) =>
      inlineDecorations(state, whole, decorationCache).filter(
        (range) => (range.value.spec as { widget?: unknown }).widget instanceof MathWidget,
      );

    const before = createPreviewState(mathDoc);
    const [firstBefore, thirdBefore] = widgetsOf(before, cache);
    const after = before.update({ changes: { from: editAt, insert: ' block' } }).state;
    const [firstAfter, thirdAfter] = widgetsOf(after, cache);

    // Same decoration objects, so CodeMirror redraws nothing; the third block only moved.
    expect(firstAfter?.value).toBe(firstBefore?.value);
    expect(thirdAfter?.value).toBe(thirdBefore?.value);
    expect(thirdAfter?.from).toBe((thirdBefore?.from ?? 0) + 6);
    // Without the cache the same state yields new objects.
    expect(widgetsOf(after)[0]?.value).not.toBe(firstBefore?.value);
  });

  it('re-decorates a block when the cursor moves into it', () => {
    const cache = new BlockDecorationCache();
    const whole = [{ from: 0, to: doc.length }];
    const focused = createPreviewState(doc, { cursor: 0 });
    const describeAll = (state: EditorState) =>
      inlineDecorations(state, whole, cache)
        .map((range) => (range.value.spec as { class?: string }).class)
        .filter((name) => name === 'il-syntax').length;
    expect(describeAll(focused)).toBe(0);
    const moved = focused.update({ selection: EditorSelection.cursor(7) }).state;
    expect(describeAll(moved)).toBe(2);
    const movedAway = moved.update({ selection: EditorSelection.cursor(0) }).state;
    expect(describeAll(movedAway)).toBe(0);
  });
});
