import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { PointerInput } from './support/pointer-input';

/**
 * The component kit, driven in a real browser through its gallery page (harness/ui). These are
 * the behaviours a unit test in a simulated DOM cannot vouch for: real focus movement, real
 * layout for placement, and trusted mouse, touch and pen input.
 */

const lastAction = (page: Page): Locator => page.getByTestId('last-action');

async function centerOf(locator: Locator): Promise<{ x: number; y: number }> {
  const box = await locator.boundingBox();
  if (box === null) {
    throw new Error('Element is not visible');
  }
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test.beforeEach(async ({ page }) => {
  await page.goto('/harness/ui/');
  await expect(page.getByRole('heading', { name: 'Component kit' })).toBeVisible();
});

test.describe('popover', () => {
  test('opens from its trigger, takes focus, and Escape closes it and returns focus', async ({
    page,
  }) => {
    const trigger = page.getByRole('button', { name: 'Pen options' });
    const popover = page.getByRole('dialog', { name: 'Pen options' });

    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await trigger.click();
    await expect(popover).toBeVisible();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    // Focus starts on the first control: the chosen colour of the swatch group.
    await expect(popover.getByRole('radio', { name: 'Blue' })).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(popover).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  test('keeps Tab inside and its controls work from the keyboard', async ({ page }) => {
    const popover = page.getByRole('dialog', { name: 'Pen options' });
    await page.getByRole('button', { name: 'Pen options' }).click();

    // Arrow keys move the colour choice.
    await page.keyboard.press('ArrowRight');
    await expect(popover.getByRole('radio', { name: 'Purple' })).toBeChecked();

    await page.keyboard.press('Tab');
    await expect(popover.getByLabel('Custom colour')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(popover.getByRole('slider', { name: 'Width' })).toBeFocused();
    await page.keyboard.press('Tab');
    const underText = popover.getByRole('switch', { name: 'Draw under text' });
    await expect(underText).toBeFocused();
    await page.keyboard.press('Space');
    await expect(underText).toBeChecked();

    // Past the last control Tab wraps to the first, and back.
    await page.keyboard.press('Tab');
    await expect(popover.getByRole('radio', { name: 'Purple' })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(underText).toBeFocused();
    await expect(popover).toBeVisible();
  });

  test('closes on a press outside, and the trigger toggles it', async ({ page }) => {
    const trigger = page.getByRole('button', { name: 'Pen options' });
    const popover = page.getByRole('dialog', { name: 'Pen options' });

    await trigger.click();
    await expect(popover).toBeVisible();
    await page.getByRole('heading', { name: 'Component kit' }).click();
    await expect(popover).toBeHidden();
    // Focus follows the press; it is not dragged back to the trigger.
    await expect(trigger).not.toBeFocused();

    await trigger.click();
    await expect(popover).toBeVisible();
    await trigger.click();
    await expect(popover).toBeHidden();
  });

  test('stays on screen when there is no room on the requested side', async ({ page }) => {
    const trigger = page.getByRole('button', { name: 'At the edge' });
    await trigger.click();
    const popover = page.getByRole('dialog', { name: 'Edge notice' });
    await expect(popover).toBeVisible();

    const box = await popover.boundingBox();
    const viewport = page.viewportSize();
    expect(box).not.toBeNull();
    expect(viewport).not.toBeNull();
    if (box !== null && viewport !== null) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
    }

    await popover.getByRole('button', { name: 'Got it' }).click();
    await expect(popover).toBeHidden();
    await expect(trigger).toBeFocused();
  });
});

test.describe('menu', () => {
  test('opens from the keyboard on its first item and arrow keys move through it', async ({
    page,
  }) => {
    const trigger = page.getByRole('button', { name: 'More' });
    const menu = page.getByRole('menu', { name: 'Page actions' });

    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(menu).toBeVisible();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await expect(menu.getByRole('menuitem', { name: 'Duplicate' })).toBeFocused();

    await page.keyboard.press('ArrowDown');
    await expect(menu.getByRole('menuitem', { name: 'Export as Markdown' })).toBeFocused();
    // The disabled Print item is skipped.
    await page.keyboard.press('ArrowDown');
    await expect(menu.getByRole('menuitemradio', { name: 'Plain' })).toBeFocused();

    await page.keyboard.press('End');
    await expect(menu.getByRole('menuitem', { name: 'Move to trash' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(menu.getByRole('menuitem', { name: 'Duplicate' })).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(menu.getByRole('menuitem', { name: 'Move to trash' })).toBeFocused();
    await page.keyboard.press('Home');
    await expect(menu.getByRole('menuitem', { name: 'Duplicate' })).toBeFocused();

    // Typing jumps to the item that starts with the letters.
    await page.keyboard.press('g');
    await expect(menu.getByRole('menuitemradio', { name: 'Grid' })).toBeFocused();
  });

  test('Escape closes it and returns focus to the trigger', async ({ page }) => {
    const trigger = page.getByRole('button', { name: 'More' });
    const menu = page.getByRole('menu', { name: 'Page actions' });

    await trigger.focus();
    await page.keyboard.press('ArrowUp');
    await expect(menu.getByRole('menuitem', { name: 'Move to trash' })).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');

    // Tab closes it as well, rather than leaving an open menu behind.
    await page.keyboard.press('ArrowDown');
    await expect(menu).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(menu).toBeHidden();
    await expect(trigger).toBeFocused();
  });

  test('choosing an item runs it, closes the menu and returns focus', async ({ page }) => {
    const trigger = page.getByRole('button', { name: 'More' });
    const menu = page.getByRole('menu', { name: 'Page actions' });

    await trigger.focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(lastAction(page)).toHaveText('duplicate');
    await expect(menu).toBeHidden();
    await expect(trigger).toBeFocused();

    // A pointer opens the menu with no item highlighted; the first arrow key picks one.
    await trigger.click();
    await expect(menu).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(menu.getByRole('menuitem', { name: 'Duplicate' })).toBeFocused();
    await menu.getByRole('menuitem', { name: 'Export as Markdown' }).click();
    await expect(lastAction(page)).toHaveText('export');
    await expect(menu).toBeHidden();
  });

  test('checkable items show and change their state', async ({ page }) => {
    const trigger = page.getByRole('button', { name: 'More' });
    const menu = page.getByRole('menu', { name: 'Page actions' });

    await trigger.click();
    await expect(menu.getByRole('menuitemradio', { name: 'Ruled' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await menu.getByRole('menuitemradio', { name: 'Grid' }).click();
    await expect(menu).toBeHidden();

    await trigger.click();
    await expect(menu.getByRole('menuitemradio', { name: 'Grid' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(menu.getByRole('menuitemradio', { name: 'Ruled' })).toHaveAttribute(
      'aria-checked',
      'false',
    );

    // An item that keeps the menu open can be flipped in place.
    const lock = menu.getByRole('menuitemcheckbox', { name: 'Lock page' });
    await expect(lock).toHaveAttribute('aria-checked', 'false');
    await lock.click();
    await expect(menu).toBeVisible();
    await expect(lock).toHaveAttribute('aria-checked', 'true');

    await expect(menu.getByRole('menuitem', { name: 'Print' })).toBeDisabled();
  });

  test('opens at a point as a context menu and closes on a press elsewhere', async ({ page }) => {
    const area = page.getByTestId('context-area');
    await area.click({ button: 'right', position: { x: 40, y: 30 } });
    const menu = page.getByRole('menu', { name: 'Context' });
    await expect(menu).toBeVisible();

    const areaBox = await area.boundingBox();
    const menuBox = await menu.boundingBox();
    expect(areaBox).not.toBeNull();
    expect(menuBox).not.toBeNull();
    if (areaBox !== null && menuBox !== null) {
      expect(Math.abs(menuBox.x - (areaBox.x + 40))).toBeLessThanOrEqual(2);
      expect(menuBox.y).toBeGreaterThan(areaBox.y + 30);
    }

    await page.getByRole('heading', { name: 'Component kit' }).click();
    await expect(menu).toBeHidden();
  });
});

test.describe('dialog', () => {
  test('traps focus, starts on the safe action, and Escape returns focus', async ({ page }) => {
    const trigger = page.getByRole('button', { name: 'Empty trash…' });
    const dialog = page.getByRole('alertdialog', { name: 'Empty the trash?' });
    const cancel = dialog.getByRole('button', { name: 'Cancel' });
    const confirm = dialog.getByRole('button', { name: 'Empty trash' });

    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('aria-modal', 'true');
    await expect(dialog).toHaveAccessibleDescription(/cannot be undone/);
    await expect(cancel).toBeFocused();

    await page.keyboard.press('Tab');
    await expect(confirm).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(cancel).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(confirm).toBeFocused();
    // However long Tab is held, focus never reaches the page behind.
    for (let press = 0; press < 5; press += 1) {
      await page.keyboard.press('Tab');
      await expect(dialog.locator(':focus')).toHaveCount(1);
    }

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(lastAction(page)).toHaveText('none');
  });

  test('its actions work, and a press on the backdrop closes it', async ({ page }) => {
    const trigger = page.getByRole('button', { name: 'Empty trash…' });
    const dialog = page.getByRole('alertdialog', { name: 'Empty the trash?' });

    await trigger.click();
    await dialog.getByRole('button', { name: 'Empty trash' }).click();
    await expect(dialog).toBeHidden();
    await expect(lastAction(page)).toHaveText('trash emptied');

    await trigger.click();
    await expect(dialog).toBeVisible();
    await page.mouse.click(8, 8);
    await expect(dialog).toBeHidden();
  });

  test('a menu opened inside it shows above it, and Escape closes only the menu', async ({
    page,
  }) => {
    await page.getByRole('button', { name: 'Settings…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Settings' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel('Notebook name')).toBeFocused();

    const menuTrigger = dialog.getByRole('button', { name: 'Sync actions' });
    await menuTrigger.focus();
    await page.keyboard.press('Enter');
    const menu = page.getByRole('menu', { name: 'Sync actions' });
    const syncNow = menu.getByRole('menuitem', { name: 'Sync now' });
    await expect(syncNow).toBeFocused();
    // Nothing of the dialog covers the item: the menu really is on top.
    const point = await centerOf(syncNow);
    const topRole = await page.evaluate(
      ({ x, y }) => document.elementFromPoint(x, y)?.closest('[role]')?.getAttribute('role'),
      point,
    );
    expect(topRole).toBe('menuitem');

    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(dialog).toBeVisible();
    await expect(menuTrigger).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: 'Settings…' })).toBeFocused();
  });
});

test.describe('toast', () => {
  test('appears in a live region and dismisses itself', async ({ page }) => {
    const region = page.getByRole('region', { name: 'Notifications' });
    await expect(region).toHaveAttribute('aria-live', 'polite');

    await page.getByRole('button', { name: 'Short-lived' }).click();
    const toast = region.getByRole('listitem').filter({ hasText: 'Gone in a moment' });
    await expect(toast).toBeVisible();
    await expect(toast).toBeHidden({ timeout: 4_000 });
  });

  test('its time stops while the pointer rests on it', async ({ page }) => {
    const region = page.getByRole('region', { name: 'Notifications' });
    await page.getByRole('button', { name: 'Short-lived' }).click();
    const toast = region.getByRole('listitem').filter({ hasText: 'Gone in a moment' });
    await expect(toast).toBeVisible();

    await toast.hover();
    await page.waitForTimeout(2_500);
    await expect(toast).toBeVisible();

    await page.mouse.move(10, 10);
    await expect(toast).toBeHidden({ timeout: 4_000 });
  });

  test('an action runs and dismisses; the close button dismisses; errors stay', async ({
    page,
  }) => {
    const region = page.getByRole('region', { name: 'Notifications' });

    await page.getByRole('button', { name: 'With action' }).click();
    const undoable = region.getByRole('listitem').filter({ hasText: 'Page moved to trash' });
    await undoable.getByRole('button', { name: 'Undo' }).click();
    await expect(lastAction(page)).toHaveText('toast undo');
    await expect(undoable).toBeHidden();

    await page.getByRole('button', { name: 'Error, stays' }).click();
    const error = region.getByRole('listitem').filter({ hasText: 'Couldn’t read the archive' });
    await expect(error).toBeVisible();
    await page.mouse.move(10, 10);
    await page.waitForTimeout(6_000);
    await expect(error).toBeVisible();

    // Reachable and dismissable from the keyboard.
    const dismiss = error.getByRole('button', { name: 'Dismiss' });
    await dismiss.focus();
    await page.keyboard.press('Enter');
    await expect(error).toBeHidden();
    await expect(region.getByRole('listitem')).toHaveCount(0);
  });
});

test.describe('tooltip', () => {
  test('shows on keyboard focus with the shortcut, and Escape hides it', async ({ page }) => {
    const tooltip = page.getByRole('tooltip');
    await page.getByRole('button', { name: 'Text', exact: true }).focus();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Pen', exact: true })).toBeFocused();
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toHaveText('PenP');

    await page.keyboard.press('Escape');
    await expect(tooltip).toBeHidden();

    await page.keyboard.press('Tab');
    await expect(tooltip).toHaveText('HighlighterH');
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Shift+Tab');
    await expect(tooltip).toBeHidden();
  });

  test('shows when a mouse rests on the button and goes when it is pressed', async ({ page }) => {
    const tooltip = page.getByRole('tooltip');
    const undo = page.getByRole('button', { name: 'Undo' });

    await undo.hover();
    await expect(tooltip).toHaveText('UndoCtrl+Z');
    await undo.click();
    await expect(tooltip).toBeHidden();
    await expect(lastAction(page)).toHaveText('undo');

    // A tooltip that is not the name describes its anchor.
    const synced = page.getByRole('button', { name: 'Synced' });
    await synced.hover();
    await expect(tooltip).toHaveText(/Synced 2 minutes ago/);
    await expect(synced).toHaveAccessibleDescription(/Synced 2 minutes ago/);
    await page.mouse.move(10, 10);
    await expect(tooltip).toBeHidden();
  });

  test('never shows for touch, and a tap still activates the button', async ({ page }) => {
    const eraser = page.getByRole('button', { name: 'Eraser' });
    const point = await centerOf(eraser);
    await page.touchscreen.tap(point.x, point.y);

    await expect(lastAction(page)).toHaveText('tool eraser');
    await expect(eraser).toHaveAttribute('aria-pressed', 'true');
    await page.waitForTimeout(900);
    await expect(page.getByRole('tooltip')).toHaveCount(0);
  });
});

test.describe('pen input', () => {
  test('a quick pen tap activates buttons, switches and segments', async ({ page }) => {
    const pen = await PointerInput.attach(page);

    await pen.penStroke([await centerOf(page.getByRole('button', { name: 'Lasso' }))]);
    await expect(lastAction(page)).toHaveText('tool lasso');
    await expect(page.getByRole('button', { name: 'Lasso' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    const fingerDraws = page.getByRole('switch', { name: 'Finger draws' });
    await fingerDraws.scrollIntoViewIfNeeded();
    await expect(fingerDraws).toBeChecked();
    await pen.penStroke([await centerOf(fingerDraws)]);
    await expect(fingerDraws).not.toBeChecked();

    const precise = page.getByRole('radio', { name: 'Precise' });
    await pen.penStroke([await centerOf(page.getByText('Precise', { exact: true }))]);
    await expect(precise).toBeChecked();

    // A tap that wobbles a little, as a real pen tip does, is still a tap.
    const tap = await centerOf(page.getByText('Stroke', { exact: true }));
    await pen.penStroke([tap, { x: tap.x + 2, y: tap.y + 1 }, { x: tap.x + 3, y: tap.y + 1 }]);
    await expect(page.getByRole('radio', { name: 'Stroke' })).toBeChecked();
  });

  test('a pen opens a menu and chooses from it', async ({ page }) => {
    const pen = await PointerInput.attach(page);
    await pen.penStroke([await centerOf(page.getByRole('button', { name: 'Add' }))]);
    const menu = page.getByRole('menu', { name: 'Add' });
    await expect(menu).toBeVisible();

    await pen.penStroke([await centerOf(menu.getByRole('menuitem', { name: 'New section' }))]);
    await expect(lastAction(page)).toHaveText('new section');
    await expect(menu).toBeHidden();
  });

  test('a pen drags the slider', async ({ page }) => {
    const section = page.getByRole('region', { name: 'Slider, switch, segmented control' });
    const slider = section.getByRole('slider', { name: 'Width' });
    await slider.scrollIntoViewIfNeeded();
    await expect(slider).toHaveValue('3');

    const box = await slider.boundingBox();
    expect(box).not.toBeNull();
    if (box === null) {
      return;
    }
    const pen = await PointerInput.attach(page);
    const y = box.y + box.height / 2;
    await pen.penLine({ x: box.x + box.width * 0.35, y }, { x: box.x + box.width - 2, y });
    await expect(slider).toHaveValue('8');
    await expect(slider).toHaveAttribute('aria-valuetext', '8.0 px');

    await pen.penLine({ x: box.x + box.width - 4, y }, { x: box.x + 2, y });
    await expect(slider).toHaveValue('0.5');
    await expect(slider).toBeFocused();

    // The pen leaves the element while pressed; the thumb keeps following.
    await pen.penStroke([
      { x: box.x + 4, y },
      { x: box.x + box.width / 2, y: y + 60 },
      { x: box.x + box.width + 80, y: y + 90 },
    ]);
    await expect(slider).toHaveValue('8');

    // A finger and a mouse drag it too.
    await pen.touchDrag([
      { x: box.x + box.width - 6, y },
      { x: box.x + box.width * 0.6, y },
      { x: box.x + 4, y },
    ]);
    await expect(slider).toHaveValue('0.5');
    await page.mouse.move(box.x + 6, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, y, { steps: 4 });
    await page.mouse.move(box.x + box.width - 2, y, { steps: 4 });
    await page.mouse.up();
    await expect(slider).toHaveValue('8');
  });
});

test.describe('gallery', () => {
  test('switches between the light and the dark theme', async ({ page }) => {
    const root = page.locator('html');
    await expect(root).toHaveAttribute('data-theme', 'light');
    const lightSurface = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);

    await page.getByRole('radiogroup', { name: 'Theme' }).getByText('Dark').click();
    await expect(root).toHaveAttribute('data-theme', 'dark');
    const darkSurface = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(darkSurface).not.toBe(lightSurface);

    // The theme control is a radio group: arrow keys move the choice.
    await page.getByRole('radio', { name: 'Dark' }).focus();
    await page.keyboard.press('ArrowLeft');
    await expect(root).toHaveAttribute('data-theme', 'light');
  });

  test('replaces the spinner’s rotation when reduced motion is asked for', async ({ page }) => {
    const ring = page.locator('.spinner-ring').first();
    await expect(ring).toHaveCSS('animation-name', 'spinner-turn');

    await page.emulateMedia({ reducedMotion: 'reduce' });
    // Not frozen by the global rule that cuts animations short: it pulses, slowly.
    await expect(ring).toHaveCSS('animation-name', 'spinner-pulse');
    await expect(ring).toHaveCSS('animation-duration', '1.6s');
  });

  test('sets text blocks in the bundled fonts', async ({ page }) => {
    const sample = page.getByTestId('document-sample');
    await sample.scrollIntoViewIfNeeded();
    await page.evaluate(() => document.fonts.ready);
    const fonts = await page.evaluate(() => ({
      hasDocumentFont: document.fonts.check('16px "Inter Variable"'),
      hasCodeFont: document.fonts.check('14px "JetBrains Mono Variable"'),
    }));
    expect(fonts).toEqual({ hasDocumentFont: true, hasCodeFont: true });
    await expect(sample).toHaveCSS('font-family', /^"Inter Variable"/);
    await expect(sample).toHaveCSS('font-size', '16px');
    await expect(sample).toHaveCSS('line-height', '26px');
    await expect(sample.locator('code').first()).toHaveCSS(
      'font-family',
      /^"JetBrains Mono Variable"/,
    );
  });
});
