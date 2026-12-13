// @vitest-environment happy-dom
import { EditorView, runScopeHandlers } from '@codemirror/view';
import { createPageDocument } from '@inkleaf/core';
import type { ElementId, MathSyntax, PageDocument } from '@inkleaf/core';
import { FakeTypstCompiler } from '@inkleaf/markdown';
import type { TypstCompiler } from '@inkleaf/markdown';
import { afterEach, describe, expect, it } from 'vitest';
import { createMarkdownEditor } from './markdown-editor';
import type { MarkdownEditor, MarkdownEditorOptions } from './markdown-editor';

interface Mounted {
  readonly editor: MarkdownEditor;
  readonly view: EditorView;
  readonly page: PageDocument;
  readonly blockId: ElementId;
  readonly parent: HTMLElement;
  readonly openedLinks: string[];
  readonly exitRequests: string[];
  readonly focusChanges: boolean[];
}

interface MountOptions {
  readonly isReadOnly?: boolean;
  readonly mathSyntax?: MathSyntax;
  readonly typstCompiler?: TypstCompiler | null;
  readonly placeholder?: string;
}

const mounted: Mounted[] = [];

function mount(markdown: string, options: MountOptions = {}): Mounted {
  const page = createPageDocument();
  const mathSyntax = options.mathSyntax ?? 'latex';
  const blockId = page.addTextBlock({ x: 0, y: 0, width: 400, mathSyntax, markdown });
  const parent = document.createElement('div');
  document.body.append(parent);
  const openedLinks: string[] = [];
  const exitRequests: string[] = [];
  const focusChanges: boolean[] = [];
  const editorOptions: MarkdownEditorOptions = {
    parent,
    page,
    textBlockId: blockId,
    mathSyntax,
    typesetting: { latexMacros: '', typstPreamble: '' },
    typstCompiler: options.typstCompiler ?? null,
    isReadOnly: options.isReadOnly ?? false,
    ...(options.placeholder === undefined ? {} : { placeholder: options.placeholder }),
    resolveAssetUrl: () => null,
    onLayoutChange: () => undefined,
    onFocusChange: (hasFocus) => focusChanges.push(hasFocus),
    onExitRequest: (reason) => exitRequests.push(reason),
    onLinkOpen: (href) => openedLinks.push(href),
  };
  const editor = createMarkdownEditor(editorOptions);
  const view = EditorView.findFromDOM(editor.dom);
  if (view === null) throw new Error('The editor did not mount a CodeMirror view');
  const result = { editor, view, page, blockId, parent, openedLinks, exitRequests, focusChanges };
  mounted.push(result);
  return result;
}

function press(view: EditorView, key: string, modifiers: KeyboardEventInit = {}): boolean {
  return runScopeHandlers(view, new KeyboardEvent('keydown', { key, ...modifiers }), 'editor');
}

const content = (editor: MarkdownEditor): HTMLElement => {
  const element = editor.dom.querySelector<HTMLElement>('.cm-content');
  if (element === null) throw new Error('The editor has no content element');
  return element;
};

afterEach(() => {
  for (const { editor, parent } of mounted.splice(0)) {
    editor.destroy();
    parent.remove();
  }
});

describe('createMarkdownEditor', () => {
  it('mounts in the parent and shows the block formatted', () => {
    const { editor, parent } = mount('# Title\n\nSome **bold** text', { isReadOnly: true });
    expect(editor.dom.parentElement).toBe(parent);
    expect(editor.hasFocus).toBe(false);
    // The marks are in the document, not on the screen.
    expect(content(editor).textContent).toBe('TitleSome bold text');
    expect(editor.dom.querySelector('.il-heading-1')?.textContent).toBe('Title');
    expect(editor.dom.querySelector('.il-strong')?.textContent).toBe('bold');
  });

  it('is inert while read-only and editable otherwise', () => {
    const { editor } = mount('text', { isReadOnly: true });
    expect(content(editor).getAttribute('contenteditable')).toBe('false');
    expect(editor.dom.classList.contains('il-inert')).toBe(true);

    editor.setReadOnly(false);
    expect(content(editor).getAttribute('contenteditable')).toBe('true');
    expect(editor.dom.classList.contains('il-inert')).toBe(false);

    editor.setReadOnly(true);
    expect(content(editor).getAttribute('contenteditable')).toBe('false');
  });

  it('puts the caret at the end on focus, unless read-only', () => {
    const { editor, view } = mount('some text', { isReadOnly: true });
    editor.focus('end');
    expect(view.state.selection.main.head).toBe(0);

    editor.setReadOnly(false);
    editor.focus('end');
    expect(view.state.selection.main.head).toBe(9);
  });

  it('reports gaining and losing focus, once each', async () => {
    // Longer than the delay after which the view announces a focus change.
    const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 30));
    const { editor, focusChanges } = mount('some text');
    editor.focus('end');
    expect(editor.hasFocus).toBe(true);
    await settle();
    expect(focusChanges).toEqual([true]);

    editor.blur();
    expect(editor.hasFocus).toBe(false);
    await settle();
    expect(focusChanges).toEqual([true, false]);
  });

  it('writes what is typed to the page and follows the page', () => {
    const { view, page, blockId } = mount('one');
    view.dispatch({ changes: { from: 3, insert: ' two' } });
    expect(page.getTextBlockMarkdown(blockId)).toBe('one two');
    page.setTextBlockMarkdown(blockId, '*three*');
    expect(view.state.doc.toString()).toBe('*three*');
  });

  it('reports Escape, and Backspace in an empty block, as requests to leave', () => {
    const { view, exitRequests } = mount('x');
    expect(press(view, 'Escape')).toBe(true);
    expect(exitRequests).toEqual(['escape']);

    view.dispatch({ selection: { anchor: 1 } });
    press(view, 'Backspace');
    expect(view.state.doc.toString()).toBe('');
    expect(exitRequests).toEqual(['escape']);
    press(view, 'Backspace');
    expect(exitRequests).toEqual(['escape', 'empty-backspace']);
  });

  it('formats with the keyboard and continues lists on Enter', () => {
    const { view } = mount('- word');
    view.dispatch({ selection: { anchor: 2, head: 6 } });
    press(view, 'b', { ctrlKey: true });
    expect(view.state.doc.toString()).toBe('- **word**');

    view.dispatch({ selection: { anchor: 10 } });
    press(view, 'Enter');
    expect(view.state.doc.toString()).toBe('- **word**\n- ');
    press(view, 'Tab');
    expect(view.state.doc.toString()).toBe('- **word**\n  - ');
  });

  it('undoes and redoes through the page history from the keyboard', () => {
    const { view, page, blockId } = mount('');
    view.dispatch({ changes: { from: 0, insert: 'typed' }, selection: { anchor: 5 } });
    page.setPaper('dots');

    const chord = (key: string, isShifted = false): void => {
      view.contentDOM.dispatchEvent(
        new KeyboardEvent('keydown', {
          key,
          ctrlKey: true,
          shiftKey: isShifted,
          bubbles: true,
          cancelable: true,
        }),
      );
    };
    chord('z');
    expect(page.getPaper()).toBe('blank');
    chord('z');
    expect(page.getTextBlockMarkdown(blockId)).toBe('');
    chord('y');
    expect(view.state.doc.toString()).toBe('typed');
    // Shift decides between undo and redo however the letter is reported.
    chord('z', true);
    expect(page.getPaper()).toBe('dots');
    chord('z');
    chord('Z', true);
    expect(page.getPaper()).toBe('dots');
  });

  it('opens links on a click while read-only, and on a modified click while editing', () => {
    const { editor, openedLinks } = mount('go [there](inkleaf:page/abc)', { isReadOnly: true });
    const link = (): Element => {
      const element = editor.dom.querySelector('.il-link');
      if (element === null) throw new Error('No link was drawn');
      return element;
    };
    link().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    expect(openedLinks).toEqual(['inkleaf:page/abc']);

    editor.setReadOnly(false);
    link().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    expect(openedLinks).toEqual(['inkleaf:page/abc']);
    link().dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ctrlKey: true }),
    );
    expect(openedLinks).toEqual(['inkleaf:page/abc', 'inkleaf:page/abc']);
  });

  it('ticks a task from its checkbox even while read-only, as an undoable edit', () => {
    const { editor, page, blockId } = mount('- [ ] milk\n- [x] eggs', { isReadOnly: true });
    const boxes = (): HTMLInputElement[] => [
      ...editor.dom.querySelectorAll<HTMLInputElement>('.il-task-checkbox'),
    ];
    expect(boxes().map((box) => box.checked)).toEqual([false, true]);

    boxes()[0]?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(page.getTextBlockMarkdown(blockId)).toBe('- [x] milk\n- [x] eggs');
    expect(boxes().map((box) => box.checked)).toEqual([true, true]);

    boxes()[1]?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(page.getTextBlockMarkdown(blockId)).toBe('- [x] milk\n- [ ] eggs');
    page.undo();
    expect(page.getTextBlockMarkdown(blockId)).toBe('- [ ] milk\n- [x] eggs');
  });

  it('typesets LaTeX at once and again when the macros change', () => {
    const { editor } = mount('so $\\RR$ is', { isReadOnly: true });
    const math = (): HTMLElement | null => editor.dom.querySelector<HTMLElement>('.il-math');
    expect(math()?.querySelector('.katex')).not.toBeNull();
    const before = math()?.innerHTML;

    editor.setTypesetting({ latexMacros: '\\def\\RR{\\mathbb{R}}', typstPreamble: '' });
    expect(math()?.querySelector('.katex')).not.toBeNull();
    expect(math()?.innerHTML).not.toBe(before);
  });

  it('shows Typst source until the compiler answers, then the rendering', async () => {
    const compiler = new FakeTypstCompiler();
    const { editor } = mount('so $x^2$ is', {
      isReadOnly: true,
      mathSyntax: 'typst',
      typstCompiler: compiler,
    });
    const math = (): HTMLElement | null => editor.dom.querySelector<HTMLElement>('.il-math');
    expect(math()?.textContent).toBe('x^2');
    expect(math()?.classList.contains('il-math-state-pending')).toBe(true);

    await expect.poll(() => math()?.querySelector('img.typst-image')).not.toBeNull();
    expect(math()?.classList.contains('il-math-state-pending')).toBe(false);
    expect(compiler.calls).toHaveLength(1);
    expect(compiler.calls[0]?.fragments).toEqual([
      { source: 'x^2', display: 'inline', isMath: true },
    ]);
  });

  it('compiles the formulas of a block in one batch and shares results between editors', async () => {
    const compiler = new FakeTypstCompiler();
    const options = { isReadOnly: true, mathSyntax: 'typst' as const, typstCompiler: compiler };
    const first = mount('$a$ and $b$ and $a$', options);
    await expect.poll(() => first.editor.dom.querySelectorAll('img.typst-image').length).toBe(3);
    expect(compiler.calls).toHaveLength(1);
    expect(compiler.calls[0]?.fragments.map((fragment) => fragment.source)).toEqual(['a', 'b']);

    // A second editor on the same compiler finds the formula already compiled: it is in place
    // by the end of the task that created the editor, before anything is painted.
    const second = mount('again $a$', options);
    await Promise.resolve();
    expect(second.editor.dom.querySelector('.il-math img.typst-image')).not.toBeNull();
    expect(compiler.calls).toHaveLength(1);
  });

  it('shows Typst source and says why when the compiler cannot load', async () => {
    const compiler = new FakeTypstCompiler();
    compiler.isUnavailable = true;
    const { editor } = mount('so $x^2$ is', {
      isReadOnly: true,
      mathSyntax: 'typst',
      typstCompiler: compiler,
    });
    const math = (): HTMLElement | null => editor.dom.querySelector<HTMLElement>('.il-math');
    await expect.poll(() => math()?.classList.contains('il-math-state-unavailable')).toBe(true);
    expect(math()?.textContent).toBe('x^2');
    expect(math()?.title).toContain('offline');
  });

  it('shows a placeholder only while the block is empty', () => {
    const { editor, view } = mount('', { placeholder: 'Write something' });
    expect(editor.dom.querySelector('.cm-placeholder')?.textContent).toBe('Write something');
    view.dispatch({ changes: { from: 0, insert: 'x' } });
    expect(editor.dom.querySelector('.cm-placeholder')).toBeNull();
  });

  it('lets go of the page and the document when destroyed', () => {
    const { editor, view, page, blockId, parent } = mount('text');
    editor.destroy();
    expect(parent.children).toHaveLength(0);
    page.setTextBlockMarkdown(blockId, 'changed');
    expect(view.state.doc.toString()).toBe('text');
    // Destroying twice, or using it afterwards, is harmless.
    editor.destroy();
    editor.setReadOnly(true);
    editor.focus('end');
  });

  it('refuses a text block the page does not have', () => {
    const page = createPageDocument();
    const parent = document.createElement('div');
    expect(() =>
      createMarkdownEditor({
        parent,
        page,
        textBlockId: 'nope' as ElementId,
        mathSyntax: 'latex',
        typesetting: { latexMacros: '', typstPreamble: '' },
        typstCompiler: null,
        isReadOnly: true,
        resolveAssetUrl: () => null,
        onLayoutChange: () => undefined,
        onFocusChange: () => undefined,
        onExitRequest: () => undefined,
        onLinkOpen: () => undefined,
      }),
    ).toThrow(RangeError);
  });
});
