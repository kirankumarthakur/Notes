// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Popover } from './popover';
import { click, keyDown, mount, pointer, query, queryAll, unmountAll } from './test-support/mount';
import { usePopoverTrigger } from './use-popover-trigger';

afterEach(unmountAll);

function Example({ onClose }: { onClose?: () => void }) {
  const options = usePopoverTrigger();
  return (
    <>
      <button type="button" id="trigger" {...options.triggerProps}>
        Options
      </button>
      <button type="button" id="elsewhere">
        Elsewhere
      </button>
      <Popover
        {...options.popoverProps}
        label="Pen options"
        onClose={() => {
          onClose?.();
          options.close();
        }}
      >
        <button type="button" id="first">
          First
        </button>
        <button type="button" id="second" onClick={options.close}>
          Done
        </button>
      </Popover>
    </>
  );
}

const popovers = () => queryAll('[role="dialog"]');

describe('Popover with usePopoverTrigger', () => {
  it('is closed at first and opens from its trigger with the ARIA wiring in place', () => {
    mount(<Example />);
    const trigger = query('#trigger');
    expect(popovers()).toHaveLength(0);
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.hasAttribute('aria-controls')).toBe(false);

    click(trigger);
    const popover = query('[role="dialog"]');
    expect(popover.getAttribute('aria-label')).toBe('Pen options');
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(trigger.getAttribute('aria-controls')).toBe(popover.id);
    // Rendered in a layer on the body, positioned with inline coordinates.
    expect(popover.parentElement?.className).toBe('layer layer-popover');
    expect(popover.style.left).toMatch(/px$/);
    expect(popover.style.top).toMatch(/px$/);
    expect(popover.dataset['side']).toBeDefined();
  });

  it('moves focus to its first control and gives it back on Escape', () => {
    const onClose = vi.fn();
    mount(<Example onClose={onClose} />);
    const trigger = query('#trigger');
    trigger.focus();
    click(trigger);
    expect(document.activeElement?.id).toBe('first');

    const event = keyDown(query('#first'), 'Escape');
    expect(event.defaultPrevented).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(popovers()).toHaveLength(0);
    expect(document.activeElement).toBe(trigger);
  });

  it('gives focus back when closed from inside', () => {
    mount(<Example />);
    const trigger = query('#trigger');
    trigger.focus();
    click(trigger);
    click(query('#second'));
    expect(popovers()).toHaveLength(0);
    expect(document.activeElement).toBe(trigger);
  });

  it('keeps Tab inside', () => {
    mount(<Example />);
    click(query('#trigger'));
    query('#second').focus();
    keyDown(query('#second'), 'Tab');
    expect(document.activeElement?.id).toBe('first');
    keyDown(query('#first'), 'Tab', { shiftKey: true });
    expect(document.activeElement?.id).toBe('second');
  });

  it('closes on a press outside, but not on a press inside or on its trigger', () => {
    const onClose = vi.fn();
    mount(<Example onClose={onClose} />);
    const trigger = query('#trigger');
    click(trigger);

    pointer(query('#first'), 'pointerdown', 'pen');
    pointer(trigger, 'pointerdown', 'pen');
    expect(onClose).not.toHaveBeenCalled();
    expect(popovers()).toHaveLength(1);

    pointer(query('#elsewhere'), 'pointerdown', 'pen');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(popovers()).toHaveLength(0);
  });

  it('the trigger toggles it', () => {
    mount(<Example />);
    click(query('#trigger'));
    expect(popovers()).toHaveLength(1);
    click(query('#trigger'));
    expect(popovers()).toHaveLength(0);
  });

  it('anchors to a rectangle when there is no element', () => {
    mount(
      <Popover
        isOpen
        onClose={() => {}}
        anchor={{ left: 100, top: 50, width: 0, height: 0 }}
        label="Here"
        className="extra"
      >
        <p>content</p>
      </Popover>,
    );
    const popover = query('[role="dialog"]');
    expect(popover.classList.contains('extra')).toBe(true);
    // With nothing to focus inside, the panel itself takes focus.
    expect(document.activeElement).toBe(popover);
  });

  it('a popover opened from a popover closes alone on Escape', () => {
    function Nested() {
      const outer = usePopoverTrigger();
      const inner = usePopoverTrigger();
      return (
        <>
          <button type="button" id="outer-trigger" {...outer.triggerProps}>
            Outer
          </button>
          <Popover {...outer.popoverProps} label="Outer">
            <button type="button" id="inner-trigger" {...inner.triggerProps}>
              Inner
            </button>
            <Popover {...inner.popoverProps} label="Inner">
              <button type="button" id="inner-button">
                Inside
              </button>
            </Popover>
          </Popover>
        </>
      );
    }
    mount(<Nested />);
    click(query('#outer-trigger'));
    click(query('#inner-trigger'));
    expect(popovers()).toHaveLength(2);

    // A press in the inner popover is not "outside" the outer one.
    pointer(query('#inner-button'), 'pointerdown');
    expect(popovers()).toHaveLength(2);

    keyDown(query('#inner-button'), 'Escape');
    expect(popovers().map((popover) => popover.getAttribute('aria-label'))).toEqual(['Outer']);
    expect(document.activeElement?.id).toBe('inner-trigger');
  });
});
