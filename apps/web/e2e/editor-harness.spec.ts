import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';

/**
 * The live-preview Markdown editor, driven in a real browser through its harness page
 * (harness/editor): real layout, real fonts, real key and mouse input, KaTeX and the Typst
 * compiler in WebAssembly. The harness mounts each text block of a page in its own editor, as
 * the app does, read-only until it is clicked.
 */

type Slot = 'prose' | 'scratch' | 'typst' | 'replica-scratch';

const block = (page: Page, slot: Slot): Locator => page.locator(`[data-block="${slot}"]`);
const content = (page: Page, slot: Slot): Locator => block(page, slot).locator('.cm-content');

function markdownOf(page: Page, name: 'prose' | 'scratch' | 'typst'): Promise<string | undefined> {
  return page.evaluate((blockName) => {
    const harness = window.__editorHarness;
    const id = harness?.blocks[blockName];
    return id === undefined ? undefined : harness?.page.getTextBlockMarkdown(id);
  }, name);
}

interface BlockGeometry {
  readonly height: number;
  /** Top and height of every line, relative to the editor. */
  readonly lines: readonly (readonly [number, number])[];
}

function geometryOf(page: Page, slot: Slot): Promise<BlockGeometry> {
  return block(page, slot)
    .locator('.cm-editor')
    .evaluate((editor) => {
      const round = (value: number): number => Math.round(value * 100) / 100;
      const box = editor.getBoundingClientRect();
      return {
        height: round(box.height),
        lines: [...editor.querySelectorAll('.cm-line')].map((line) => {
          const rect = line.getBoundingClientRect();
          return [round(rect.top - box.top), round(rect.height)] as const;
        }),
      };
    });
}

/** Clicks at the right edge of an element, scrolling to it first: the caret lands after it. */
async function clickRightEdge(target: Locator): Promise<void> {
  const box = await target.boundingBox();
  if (box === null) throw new Error('The element to click is not visible');
  await target.click({ position: { x: box.width - 1, y: box.height / 2 } });
}

/**
 * The text of a block that a reader can see: without what is drawn transparent, without typeset
 * math (whose accessible markup repeats the source) and without code, which may contain anything.
 */
function visibleProseOf(page: Page, slot: Slot): Promise<string> {
  return content(page, slot).evaluate((root) => {
    const isHidden = (element: Element): boolean => {
      const style = getComputedStyle(element);
      return style.opacity === '0' || /^rgba\(.*,\s*0\)$/.test(style.color);
    };
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let text = '';
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (parent === null || parent.closest('.il-math, .il-code') !== null) continue;
      let isVisible = true;
      for (let element: Element | null = parent; element !== null && element !== root;) {
        if (isHidden(element)) isVisible = false;
        element = element.parentElement;
      }
      if (isVisible) text += node.nodeValue ?? '';
    }
    return text;
  });
}

/** Clicks into the empty scratch block, which makes it editable and focused. */
async function focusScratch(page: Page, slot: 'scratch' | 'replica-scratch' = 'scratch') {
  await block(page, slot).click();
  await expect(content(page, slot)).toBeFocused();
}

test.beforeEach(async ({ page }) => {
  await page.goto('/harness/editor/');
  await page.waitForFunction(() => window.__editorHarness !== undefined);
  await page.evaluate(() => document.fonts.ready);
  await expect(block(page, 'prose').locator('.il-heading-1')).toHaveText('Field notes');
});

test('typing produces the expected Markdown in the document and formats it in place', async ({
  page,
}) => {
  await focusScratch(page);
  await page.keyboard.type('# Title');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Some **bold** text and $a^2$ here.');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('- one');
  await page.keyboard.press('Enter');
  await page.keyboard.type('two');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.type('nested');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('done');

  expect(await markdownOf(page, 'scratch')).toBe(
    '# Title\n\nSome **bold** text and $a^2$ here.\n\n- one\n- two\n  - nested\n\ndone',
  );

  const scratch = block(page, 'scratch');
  await expect(scratch.locator('.il-heading-1')).toHaveText('Title');
  await expect(scratch.locator('.il-strong')).toHaveText('bold');
  await expect(scratch.locator('.il-math-inline .katex')).toBeVisible();
  await expect(scratch.locator('.il-bullet')).toHaveCount(3);
});

test('syntax marks hide off-cursor and show on-cursor', async ({ page }) => {
  const prose = block(page, 'prose');
  const strong = prose.locator('.il-strong');
  const heading = prose.locator('.il-heading-1');

  // Not focused: nothing but the formatted text.
  await expect(strong).toHaveText('Markdown');
  await expect(heading).toHaveText('Field notes');
  await expect(prose.locator('.il-inline-code')).toHaveText('inline code');

  await strong.click();
  await expect(content(page, 'prose')).toBeFocused();
  await expect(strong).toHaveText('**Markdown**');
  // Only the node under the cursor shows its marks.
  await expect(heading).toHaveText('Field notes');
  await expect(prose.locator('.il-emphasis')).toHaveText('as you type');

  await heading.click();
  await expect(heading).toHaveText('# Field notes');
  await expect(strong).toHaveText('Markdown');

  // Leaving the block hides everything again.
  await page.keyboard.press('Escape');
  await expect(content(page, 'prose')).not.toBeFocused();
  await expect(heading).toHaveText('Field notes');
});

test('a formula renders as KaTeX and its source appears when the caret enters', async ({
  page,
}) => {
  const prose = block(page, 'prose');
  const formula = prose.locator('.il-math-inline.il-math-rendering');
  await expect(formula.locator('.katex')).toBeVisible();
  await expect(prose.locator('.il-math-display .katex-display')).toBeVisible();
  await expect(prose.locator('.il-math-source')).toHaveCount(0);
  await expect(content(page, 'prose')).not.toContainText('$E = mc^2$');

  // The caret lands just after the formula.
  await clickRightEdge(formula);
  await expect(content(page, 'prose')).toBeFocused();
  await expect(prose.locator('.il-math-source')).toHaveText('$E = mc^2$');
  const preview = prose.locator('.il-math-inline.il-math-preview');
  await expect(preview.locator('.katex')).toBeVisible();

  // Editing the source updates the preview beside it and the document.
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.type('+1');
  await expect(prose.locator('.il-math-source')).toHaveText('$E = mc^2+1$');
  await expect(preview.locator('.katex-mathml annotation')).toHaveText('E = mc^2+1');
  expect(await markdownOf(page, 'prose')).toContain('$E = mc^2+1$');

  // Moving the caret out typesets it in place again.
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(prose.locator('.il-math-source')).toHaveCount(0);
  await expect(formula.locator('.katex-mathml annotation')).toHaveText('E = mc^2+1');

  // Display math: the source over a preview while the caret is inside.
  await prose.locator('.il-math-display').click();
  await expect(prose.locator('.il-math-source')).toHaveText([
    '$$',
    '\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}',
    '$$',
  ]);
  await expect(prose.locator('.il-math-display.il-math-preview .katex-display')).toBeVisible();
});

test('a Typst formula renders', async ({ page }) => {
  // The compiler is 28 MB of WebAssembly, fetched and instantiated on first use.
  test.slow();
  const typst = block(page, 'typst');
  const images = typst.locator('.il-math img.typst-image');
  await expect(images).toHaveCount(2, { timeout: 60_000 });
  for (const image of await images.all()) {
    await expect
      .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
      .toBeGreaterThan(0);
  }
  await expect(typst.locator('.il-math-state-pending')).toHaveCount(0);
  await expect(typst.locator('.typst-error')).toHaveCount(0);
  // The inline formula sits in the line of text, the display formula on a row of its own.
  const [inline, display] = await Promise.all([
    typst.locator('.il-math-inline').boundingBox(),
    typst.locator('.il-math-display').boundingBox(),
  ]);
  expect(inline?.height ?? 0).toBeLessThan(30);
  expect(display?.width ?? 0).toBeGreaterThan(400);

  // The source appears, with a preview that follows the edit, when the caret enters.
  await clickRightEdge(typst.locator('.il-math-inline'));
  await expect(typst.locator('.il-math-source')).toHaveText('$x^2 + y^2 = z^2$');
  const preview = typst.locator('.il-math-inline.il-math-preview img.typst-image');
  await expect(preview).toHaveAttribute('alt', 'x^2 + y^2 = z^2');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.type(' + 1');
  await expect(preview).toHaveAttribute('alt', 'x^2 + y^2 = z^2 + 1', { timeout: 15_000 });
});

test('focusing a block changes neither its height nor the position of its lines', async ({
  page,
}) => {
  test.slow();
  const prose = block(page, 'prose');
  await expect(prose.locator('.il-image')).toBeVisible();
  const unfocused = await geometryOf(page, 'prose');
  expect(unfocused.lines.length).toBeGreaterThan(20);

  // A click into running text.
  await prose.getByText('Pens write on top of text').click();
  await expect(content(page, 'prose')).toBeFocused();
  await expect(content(page, 'prose')).toHaveAttribute('contenteditable', 'true');
  expect(await geometryOf(page, 'prose')).toEqual(unfocused);

  // A click on a heading reveals its marks: the text moves sideways, never down.
  await prose.locator('.il-heading-2').click();
  await expect(prose.locator('.il-heading-2')).toHaveText('## Lists');
  expect(await geometryOf(page, 'prose')).toEqual(unfocused);

  // Inside a code block the fences show in lines that were always there.
  await prose.getByText('return Math.PI').click();
  await expect(prose.locator('.il-code-first')).toHaveText('```js');
  expect(await geometryOf(page, 'prose')).toEqual(unfocused);

  // At a list marker and at a quote mark the markers show in boxes of the same width.
  await prose.getByText('A quotation keeps its bar').click();
  await page.keyboard.press('Home');
  await expect(prose.locator('.il-quote-mark.il-syntax')).toHaveCount(1);
  expect(await geometryOf(page, 'prose')).toEqual(unfocused);

  await page.keyboard.press('Escape');
  await expect(content(page, 'prose')).not.toBeFocused();
  expect(await geometryOf(page, 'prose')).toEqual(unfocused);

  // The same holds for a block focused from code, with its caret at the end, and for Typst.
  const typst = block(page, 'typst');
  await expect(typst.locator('.il-math img.typst-image')).toHaveCount(2, { timeout: 60_000 });
  const typstUnfocused = await geometryOf(page, 'typst');
  // At the start of the line: a click on the formula would rightly show its source.
  await typst.getByText('This block sets its math').click({ position: { x: 20, y: 10 } });
  await expect(content(page, 'typst')).toBeFocused();
  await expect(typst.locator('.il-math-source')).toHaveCount(0);
  expect(await geometryOf(page, 'typst')).toEqual(typstUnfocused);
});

test('undo and redo go through the page history', async ({ page }) => {
  await focusScratch(page);
  await page.keyboard.type('hello');
  expect(await markdownOf(page, 'scratch')).toBe('hello');
  expect(await page.evaluate(() => window.__editorHarness?.page.canUndo)).toBe(true);

  // Something else on the page changes after the typing: it is the first thing undone.
  await page.evaluate(() => window.__editorHarness?.page.setPaper('grid'));
  await page.keyboard.press('ControlOrMeta+z');
  expect(await page.evaluate(() => window.__editorHarness?.page.getPaper())).toBe('blank');
  expect(await markdownOf(page, 'scratch')).toBe('hello');

  await page.keyboard.press('ControlOrMeta+z');
  expect(await markdownOf(page, 'scratch')).toBe('');
  await expect(content(page, 'scratch')).not.toContainText('hello');

  await page.keyboard.press('ControlOrMeta+Shift+z');
  expect(await markdownOf(page, 'scratch')).toBe('hello');
  await expect(content(page, 'scratch')).toContainText('hello');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  expect(await page.evaluate(() => window.__editorHarness?.page.getPaper())).toBe('grid');

  // A pause, or a move of the caret, ends an undo step; typing after it is its own step.
  await page.keyboard.press('Home');
  await page.keyboard.type('oh, ');
  expect(await markdownOf(page, 'scratch')).toBe('oh, hello');
  await page.keyboard.press('ControlOrMeta+z');
  expect(await markdownOf(page, 'scratch')).toBe('hello');

  // The page's own undo, called from outside the editor, shows in the editor too.
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => window.__editorHarness?.page.undo())).toBe('applied');
  expect(await page.evaluate(() => window.__editorHarness?.page.getPaper())).toBe('blank');
  expect(await page.evaluate(() => window.__editorHarness?.page.undo())).toBe('applied');
  await expect(content(page, 'scratch')).not.toContainText('hello');
  expect(await markdownOf(page, 'scratch')).toBe('');
});

test('two editors on two replicas of the same block converge', async ({ page }) => {
  const replicaMarkdown = (): Promise<string | undefined> =>
    page.evaluate(() => {
      const harness = window.__editorHarness;
      const id = harness?.blocks['scratch'];
      return id === undefined ? undefined : harness?.replicaPage.getTextBlockMarkdown(id);
    });

  // While connected, what is typed in one shows in the other.
  await focusScratch(page);
  await page.keyboard.type('**shared**');
  await expect(block(page, 'replica-scratch').locator('.il-strong')).toHaveText('shared');
  expect(await replicaMarkdown()).toBe('**shared**');

  // Apart, both edit: one at the start, the other at the end.
  await page.evaluate(() => window.__editorHarness?.setConnected(false));
  await page.keyboard.press('Home');
  await page.keyboard.type('first ');
  await focusScratch(page, 'replica-scratch');
  await page.keyboard.press('End');
  await page.keyboard.type(' second');
  expect(await markdownOf(page, 'scratch')).toBe('first **shared**');
  expect(await replicaMarkdown()).toBe('**shared** second');

  // Together again, both documents and both editors show the same text.
  await page.evaluate(() => window.__editorHarness?.setConnected(true));
  expect(await markdownOf(page, 'scratch')).toBe('first **shared** second');
  expect(await replicaMarkdown()).toBe('first **shared** second');
  await page.keyboard.press('Escape');
  // The editor that lost focus while changes were arriving is at rest too.
  await expect(content(page, 'scratch')).toHaveAttribute('contenteditable', 'false');
  await expect(content(page, 'scratch')).toHaveText('first shared second');
  await expect(content(page, 'replica-scratch')).toHaveText('first shared second');

  // An undo on one replica takes back only that replica's own typing.
  expect(await page.evaluate(() => window.__editorHarness?.replicaPage.undo())).toBe('applied');
  expect(await markdownOf(page, 'scratch')).toBe('first **shared**');
});

test('links and checkboxes work in a block that is not being edited', async ({ page }) => {
  const prose = block(page, 'prose');
  await prose.locator('.il-link').click();
  expect(await page.evaluate(() => window.__editorHarness?.events.openedLinks)).toEqual([
    'https://example.com/inkleaf',
  ]);
  await expect(content(page, 'prose')).not.toBeFocused();
  await expect(content(page, 'prose')).toHaveAttribute('contenteditable', 'false');

  const boxes = prose.locator('.il-task-checkbox');
  await expect(boxes).toHaveCount(2);
  await expect(boxes.first()).not.toBeChecked();
  await boxes.first().click();
  await expect(boxes.first()).toBeChecked();
  expect(await markdownOf(page, 'prose')).toContain('- [x] An open task');
  await expect(content(page, 'prose')).not.toBeFocused();

  // While editing, a plain click on a link places the caret; with the modifier it opens.
  await prose.getByText('Pens write on top of text').click();
  await expect(content(page, 'prose')).toBeFocused();
  await prose.locator('.il-link').click();
  await expect(prose.locator('.il-url')).toHaveText('https://example.com/inkleaf');
  expect(await page.evaluate(() => window.__editorHarness?.events.openedLinks.length)).toBe(1);
  await prose.locator('.il-link').click({ modifiers: ['ControlOrMeta'] });
  expect(await page.evaluate(() => window.__editorHarness?.events.openedLinks.length)).toBe(2);
});

test('Escape and Backspace in an empty block ask to leave it', async ({ page }) => {
  await focusScratch(page);
  await page.keyboard.type('x');
  await page.keyboard.press('Backspace');
  expect(await page.evaluate(() => window.__editorHarness?.events.exitRequests)).toEqual([]);
  await page.keyboard.press('Backspace');
  expect(await page.evaluate(() => window.__editorHarness?.events.exitRequests)).toEqual([
    'empty-backspace',
  ]);
  await expect(content(page, 'scratch')).not.toBeFocused();
});

test('the page reads like a typeset document', async ({ page }, testInfo) => {
  test.slow();
  const typst = block(page, 'typst');
  await expect(typst.locator('.il-math img.typst-image')).toHaveCount(2, { timeout: 60_000 });
  await page.screenshot({ path: testInfo.outputPath('editor-harness.png'), fullPage: true });

  // The properties a screenshot cannot assert: the document font is the bundled one, body text
  // is on the token grid, and nothing of the Markdown syntax is on screen.
  const prose = block(page, 'prose');
  const paragraph = prose.locator('.cm-line').nth(2);
  await expect(paragraph).toHaveCSS('font-size', '16px');
  await expect(paragraph).toHaveCSS('line-height', '26px');
  expect(await paragraph.evaluate((line) => getComputedStyle(line).fontFamily)).toContain('Inter');
  await expect(prose.locator('.il-heading-1')).toHaveCSS('font-size', '28px');
  const text = await visibleProseOf(page, 'prose');
  expect(text).toContain('A text block is Markdown that formats itself as you type');
  expect(text).toContain('escaped $ signs stay text');
  expect(text).not.toMatch(/[*`#~>[\]\\]|\$\$|---/);
});
