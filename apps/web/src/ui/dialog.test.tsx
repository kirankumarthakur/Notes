// @vitest-environment happy-dom
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Dialog } from './dialog';
import type { DialogProps } from './dialog';
import { click, keyDown, mount, query, queryAll, unmountAll, update } from './test-support/mount';

afterEach(unmountAll);

function Example(props: Partial<DialogProps> & { onClosed?: () => void }) {
  const [isOpen, setIsOpen] = useState(false);
  const { onClosed, ...dialogProps } = props;
  return (
    <>
      <button type="button" id="trigger" onClick={() => setIsOpen(true)}>
        Empty trash…
      </button>
      <button type="button" id="behind">
        Behind
      </button>
      <Dialog
        title="Empty the trash?"
        description="This cannot be undone."
        actions={
          <>
            <button type="button" id="cancel" onClick={() => setIsOpen(false)}>
              Cancel
            </button>
            <button type="button" id="confirm">
              Empty trash
            </button>
          </>
        }
        {...dialogProps}
        isOpen={isOpen}
        onClose={() => {
          onClosed?.();
          setIsOpen(false);
        }}
      />
    </>
  );
}

function open(): HTMLElement {
  const trigger = query('#trigger');
  trigger.focus();
  click(trigger);
  return trigger;
}

const dialogs = () => queryAll('[role="dialog"], [role="alertdialog"]');

describe('Dialog', () => {
  it('renders nothing while closed', () => {
    mount(<Example />);
    expect(dialogs()).toHaveLength(0);
    expect(document.querySelector('.layer')).toBeNull();
  });

  it('is a modal dialog named by its title and described by its description', () => {
    mount(<Example />);
    open();
    const dialog = query('[role="dialog"]');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.getElementById(dialog.getAttribute('aria-labelledby') ?? '')?.textContent).toBe(
      'Empty the trash?',
    );
    expect(
      document.getElementById(dialog.getAttribute('aria-describedby') ?? '')?.textContent,
    ).toBe('This cannot be undone.');
    expect(query('h2').textContent).toBe('Empty the trash?');
    expect(dialog.closest('.layer')?.className).toBe('layer layer-dialog');
  });

  it('can be an alert dialog, sized, without a description', () => {
    mount(<Example role="alertdialog" size="sm" description={undefined} />);
    open();
    const dialog = query('[role="alertdialog"]');
    expect(dialog.classList.contains('dialog-panel-sm')).toBe(true);
    expect(dialog.hasAttribute('aria-describedby')).toBe(false);
  });

  it('starts on the first action when the body has no control — the safe one', () => {
    mount(<Example />);
    open();
    expect(document.activeElement?.id).toBe('cancel');
  });

  it('starts on the first control of the body, or on the one marked data-autofocus', () => {
    const mounted = mount(
      <Example hasCloseButton>
        <input id="name" />
        <input id="token" />
      </Example>,
    );
    open();
    // Not the close button in the header, although it comes first in the document.
    expect(document.activeElement?.id).toBe('name');
    mounted.unmount();

    mount(
      <Example>
        <input id="name" />
        <input id="token" data-autofocus />
      </Example>,
    );
    open();
    expect(document.activeElement?.id).toBe('token');
  });

  it('keeps Tab inside', () => {
    mount(<Example />);
    open();
    query('#confirm').focus();
    expect(keyDown(query('#confirm'), 'Tab').defaultPrevented).toBe(true);
    expect(document.activeElement?.id).toBe('cancel');
    keyDown(query('#cancel'), 'Tab', { shiftKey: true });
    expect(document.activeElement?.id).toBe('confirm');
  });

  it('pulls focus back if it lands on the page behind', () => {
    mount(<Example />);
    open();
    update(() => query('#behind').focus());
    expect(document.activeElement?.id).toBe('cancel');
  });

  it('closes on Escape and gives focus back to where it was', () => {
    const onClosed = vi.fn();
    mount(<Example onClosed={onClosed} />);
    const trigger = open();
    keyDown(query('#cancel'), 'Escape');
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(dialogs()).toHaveLength(0);
    expect(document.activeElement).toBe(trigger);
  });

  it('gives focus back when closed by an action', () => {
    mount(<Example />);
    const trigger = open();
    click(query('#cancel'));
    expect(dialogs()).toHaveLength(0);
    expect(document.activeElement).toBe(trigger);
  });

  it('closes on a press on the backdrop unless told not to', () => {
    const onClosed = vi.fn();
    const mounted = mount(<Example onClosed={onClosed} />);
    open();
    click(query('.dialog-scrim'));
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(dialogs()).toHaveLength(0);
    mounted.unmount();

    mount(<Example onClosed={onClosed} closesOnBackdropPress={false} />);
    open();
    click(query('.dialog-scrim'));
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(dialogs()).toHaveLength(1);
  });

  it('has a named close button on request', () => {
    const onClosed = vi.fn();
    mount(<Example onClosed={onClosed} hasCloseButton closeLabel="Close settings" />);
    open();
    click(query('button[aria-label="Close settings"]'));
    expect(onClosed).toHaveBeenCalledTimes(1);
  });

  it('only the innermost of two open dialogs holds on to focus', () => {
    function Stacked() {
      const [isSecondOpen, setIsSecondOpen] = useState(false);
      return (
        <>
          <Dialog isOpen onClose={() => {}} title="Settings">
            <button type="button" id="open-second" onClick={() => setIsSecondOpen(true)}>
              Remove notebook…
            </button>
          </Dialog>
          {/* A sibling, not a child: it does not render inside the first dialog's layer. */}
          <Dialog
            isOpen={isSecondOpen}
            onClose={() => setIsSecondOpen(false)}
            title="Remove?"
            actions={
              <button type="button" id="second-cancel">
                Cancel
              </button>
            }
          />
        </>
      );
    }
    mount(<Stacked />);
    expect(document.activeElement?.id).toBe('open-second');
    click(query('#open-second'));
    expect(document.activeElement?.id).toBe('second-cancel');

    keyDown(query('#second-cancel'), 'Escape');
    expect(dialogs()).toHaveLength(1);
    expect(document.activeElement?.id).toBe('open-second');
  });
});
