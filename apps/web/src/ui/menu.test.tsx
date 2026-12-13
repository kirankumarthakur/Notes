// @vitest-environment happy-dom
import { Copy } from 'lucide-react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Menu, MenuGroup, MenuItem, MenuSeparator } from './menu';
import { click, keyDown, mount, pointer, query, queryAll, unmountAll } from './test-support/mount';
import { useMenuTrigger } from './use-menu-trigger';

afterEach(unmountAll);

function Example({ onSelect }: { onSelect: (action: string) => void }) {
  const more = useMenuTrigger();
  const [paper, setPaper] = useState('ruled');
  const [isLocked, setIsLocked] = useState(false);
  return (
    <>
      <button type="button" id="trigger" {...more.triggerProps}>
        More
      </button>
      <Menu {...more.menuProps} label="Page actions">
        <MenuItem icon={Copy} shortcut="Ctrl+D" onSelect={() => onSelect('duplicate')}>
          Duplicate
        </MenuItem>
        <MenuItem isDisabled onSelect={() => onSelect('print')}>
          Print
        </MenuItem>
        <MenuSeparator />
        <MenuGroup label="Paper">
          {['plain', 'ruled'].map((value) => (
            <MenuItem
              key={value}
              checkType="radio"
              isChecked={paper === value}
              onSelect={() => setPaper(value)}
            >
              {value}
            </MenuItem>
          ))}
        </MenuGroup>
        <MenuItem isChecked={isLocked} keepsMenuOpen onSelect={() => setIsLocked(!isLocked)}>
          Lock page
        </MenuItem>
        <MenuItem tone="danger" onSelect={() => onSelect('trash')}>
          Move to trash
        </MenuItem>
      </Menu>
    </>
  );
}

const menus = () => queryAll('[role="menu"]');
const focusedText = () => document.activeElement?.querySelector('.menu-item-label')?.textContent;

/** A click with no pointer behind it, as Enter or Space on the trigger produces. */
function keyboardClick(element: Element): void {
  click(element);
}

describe('Menu with useMenuTrigger', () => {
  it('is closed at first; the trigger announces a menu', () => {
    mount(<Example onSelect={() => {}} />);
    const trigger = query('#trigger');
    expect(menus()).toHaveLength(0);
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('opens with roles, names, states, shortcuts and separators in place', () => {
    mount(<Example onSelect={() => {}} />);
    keyboardClick(query('#trigger'));
    const menu = query('[role="menu"]');
    expect(menu.getAttribute('aria-label')).toBe('Page actions');
    expect(query('#trigger').getAttribute('aria-controls')).toBe(menu.id);

    const items = queryAll<HTMLButtonElement>('.menu-item');
    expect(items.map((item) => item.getAttribute('role'))).toEqual([
      'menuitem',
      'menuitem',
      'menuitemradio',
      'menuitemradio',
      'menuitemcheckbox',
      'menuitem',
    ]);
    expect(items.map((item) => item.getAttribute('aria-checked'))).toEqual([
      null,
      null,
      'false',
      'true',
      'false',
      null,
    ]);
    expect(items.every((item) => item.tabIndex === -1)).toBe(true);
    expect(items[1]?.disabled).toBe(true);
    expect(items[0]?.querySelector('.menu-item-shortcut')?.textContent).toBe('Ctrl+D');
    expect(items[0]?.querySelector('svg')).not.toBeNull();
    expect(items[5]?.classList.contains('menu-item-danger')).toBe(true);
    expect(queryAll('[role="separator"]')).toHaveLength(1);

    const group = query('[role="group"]');
    expect(document.getElementById(group.getAttribute('aria-labelledby') ?? '')?.textContent).toBe(
      'Paper',
    );
  });

  it('focuses the first item when opened from the keyboard and moves with the arrow keys', () => {
    mount(<Example onSelect={() => {}} />);
    keyboardClick(query('#trigger'));
    expect(focusedText()).toBe('Duplicate');

    const menu = query('[role="menu"]');
    const press = (key: string) => keyDown(document.activeElement ?? menu, key);
    press('ArrowDown');
    expect(focusedText()).toBe('plain'); // the disabled item is skipped
    press('End');
    expect(focusedText()).toBe('Move to trash');
    press('ArrowDown');
    expect(focusedText()).toBe('Duplicate');
    press('ArrowUp');
    expect(focusedText()).toBe('Move to trash');
    press('Home');
    expect(focusedText()).toBe('Duplicate');
  });

  it('jumps to an item by typing its first letters', () => {
    mount(<Example onSelect={() => {}} />);
    keyboardClick(query('#trigger'));
    const menu = query('[role="menu"]');
    keyDown(document.activeElement ?? menu, 'l');
    expect(focusedText()).toBe('Lock page');
    keyDown(document.activeElement ?? menu, 'm', { ctrlKey: true });
    expect(focusedText()).toBe('Lock page');
  });

  it('opens on the last item with ArrowUp and on the first with ArrowDown', () => {
    mount(<Example onSelect={() => {}} />);
    const trigger = query('#trigger');
    expect(keyDown(trigger, 'ArrowUp').defaultPrevented).toBe(true);
    expect(focusedText()).toBe('Move to trash');
    keyDown(document.activeElement ?? trigger, 'Escape');
    keyDown(trigger, 'ArrowDown');
    expect(focusedText()).toBe('Duplicate');
  });

  it('runs the chosen item, closes and gives focus back to the trigger', () => {
    const onSelect = vi.fn();
    mount(<Example onSelect={onSelect} />);
    const trigger = query<HTMLElement>('#trigger');
    trigger.focus();
    keyboardClick(trigger);
    click(queryAll('.menu-item')[0] ?? trigger);

    expect(onSelect).toHaveBeenCalledExactlyOnceWith('duplicate');
    expect(menus()).toHaveLength(0);
    expect(document.activeElement).toBe(trigger);
  });

  it('closes on Escape and on Tab, giving focus back', () => {
    mount(<Example onSelect={() => {}} />);
    const trigger = query<HTMLElement>('#trigger');
    trigger.focus();
    for (const key of ['Escape', 'Tab']) {
      keyboardClick(trigger);
      expect(menus()).toHaveLength(1);
      const event = keyDown(document.activeElement ?? trigger, key);
      expect(event.defaultPrevented).toBe(true);
      expect(menus()).toHaveLength(0);
      expect(document.activeElement).toBe(trigger);
    }
  });

  it('checkable items change state; one that keeps the menu open can be flipped in place', () => {
    mount(<Example onSelect={() => {}} />);
    const trigger = query('#trigger');
    keyboardClick(trigger);
    const lock = () => query('[role="menuitemcheckbox"]');
    click(lock());
    expect(menus()).toHaveLength(1);
    expect(lock().getAttribute('aria-checked')).toBe('true');
    expect(lock().querySelector('svg')).not.toBeNull();

    click(queryAll('[role="menuitemradio"]')[0] ?? trigger);
    expect(menus()).toHaveLength(0);
    keyboardClick(trigger);
    expect(
      queryAll('[role="menuitemradio"]').map((item) => item.getAttribute('aria-checked')),
    ).toEqual(['true', 'false']);
  });

  it('closes on a press outside', () => {
    mount(<Example onSelect={() => {}} />);
    keyboardClick(query('#trigger'));
    pointer(document.body, 'pointerdown', 'pen');
    expect(menus()).toHaveLength(0);
  });

  it('the highlight follows a mouse or pen, not a finger', () => {
    mount(<Example onSelect={() => {}} />);
    keyboardClick(query('#trigger'));
    const items = queryAll('.menu-item');
    pointer(items[4] ?? document.body, 'pointermove', 'touch');
    expect(focusedText()).toBe('Duplicate');
    pointer(items[4] ?? document.body, 'pointermove', 'pen');
    expect(focusedText()).toBe('Lock page');
  });

  it('can start with focus on the menu itself or on the last item', () => {
    const mounted = mount(
      <Menu
        isOpen
        onClose={() => {}}
        anchor={{ left: 10, top: 10, width: 0, height: 0 }}
        label="Context"
        initialFocus="menu"
      >
        <MenuItem>One</MenuItem>
        <MenuItem>Two</MenuItem>
      </Menu>,
    );
    expect(document.activeElement).toBe(query('[role="menu"]'));
    keyDown(query('[role="menu"]'), 'ArrowDown');
    expect(focusedText()).toBe('One');
    mounted.unmount();

    mount(
      <Menu
        isOpen
        onClose={() => {}}
        anchor={{ left: 10, top: 10, width: 0, height: 0 }}
        label="Context"
        initialFocus="last"
      >
        <MenuItem>One</MenuItem>
        <MenuItem>Two</MenuItem>
      </Menu>,
    );
    expect(focusedText()).toBe('Two');
  });
});
