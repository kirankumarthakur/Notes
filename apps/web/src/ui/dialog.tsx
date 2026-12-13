import { X } from 'lucide-react';
import { useId, useLayoutEffect, useRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { classNames } from './class-names';
import { loopTabKey, tabbableElements } from './focus';
import { IconButton } from './icon-button';
import { Layer, closestLayerElement } from './layer';
import './dialog.css';

export interface DialogProps {
  readonly isOpen: boolean;
  /** Asked to close: Escape, the close button, or a press on the backdrop. */
  readonly onClose: () => void;
  /** Shown as the heading and announced as the dialog's name. */
  readonly title: string;
  /** One or two sentences under the title, announced with it. */
  readonly description?: ReactNode | undefined;
  /** The content between heading and actions; it scrolls when the window is short. */
  readonly children?: ReactNode | undefined;
  /** The buttons along the bottom edge, least consequential first. */
  readonly actions?: ReactNode | undefined;
  /** Default `md`. */
  readonly size?: 'sm' | 'md' | 'lg' | undefined;
  /**
   * `alertdialog` for a confirmation that interrupts — emptying the trash. Default `dialog`.
   */
  readonly role?: 'dialog' | 'alertdialog' | undefined;
  /** A close button in the corner, for dialogs without a Cancel action. Default false. */
  readonly hasCloseButton?: boolean | undefined;
  /** The name of the close button. Default "Close". */
  readonly closeLabel?: string | undefined;
  /** Default true. Set false when a stray press must not discard what was typed. */
  readonly closesOnBackdropPress?: boolean | undefined;
  readonly className?: string | undefined;
}

// Open dialogs, innermost last. Only the last one polices focus, so a dialog opened over another
// from elsewhere in the tree is not fought by the one beneath.
const openDialogs: symbol[] = [];

/**
 * A modal dialog: centred over a backdrop, focus kept inside, Escape closes.
 *
 * Opening moves focus to the element marked `data-autofocus`, else to the first control of the
 * body, else to the first action — so in a confirmation whose actions start with Cancel, the
 * safe choice has focus. Closing returns focus to where it was.
 */
export function Dialog(props: DialogProps) {
  return props.isOpen ? <OpenDialog {...props} /> : null;
}

function OpenDialog({
  onClose,
  title,
  description,
  children,
  actions,
  size = 'md',
  role = 'dialog',
  hasCloseButton = false,
  closeLabel = 'Close',
  closesOnBackdropPress = true,
  className,
}: DialogProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  const descriptionId = useId();

  // Focus moves in on mount and back out on unmount, and is kept in between. One layout effect
  // for all of it: the cleanup must run while the panel is still in the document, and the guard
  // has to be gone before focus is handed back, or it would pull focus into a dead dialog.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (panel === null) {
      return;
    }
    const ownerDocument = panel.ownerDocument;
    const previouslyFocused = ownerDocument.activeElement;
    // Registered before taking focus: a dialog underneath must already know it is no longer the
    // innermost when focus leaves it, or its guard would take the focus straight back.
    const token = Symbol('dialog');
    openDialogs.push(token);
    if (!panel.contains(ownerDocument.activeElement)) {
      initialFocusTarget(panel).focus({ preventScroll: true });
    }

    // Tab is looped in the key handler; this catches focus that got out some other way (a press
    // on the browser's own UI and back, a script).
    const onFocusIn = (event: FocusEvent): void => {
      const layer = closestLayerElement(panel);
      const isInside = event.target instanceof Node && (layer?.contains(event.target) ?? false);
      if (openDialogs.at(-1) === token && !isInside) {
        initialFocusTarget(panel).focus({ preventScroll: true });
      }
    };
    ownerDocument.addEventListener('focusin', onFocusIn);

    return () => {
      ownerDocument.removeEventListener('focusin', onFocusIn);
      openDialogs.splice(openDialogs.indexOf(token), 1);
      const active = ownerDocument.activeElement;
      const layer = closestLayerElement(panel);
      const isFocusOurs =
        active === null || active === ownerDocument.body || (layer?.contains(active) ?? false);
      if (isFocusOurs && previouslyFocused instanceof HTMLElement) {
        previouslyFocused.focus({ preventScroll: true });
      }
    };
  }, []);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const panel = event.currentTarget;
    // Keys from an overlay opened inside the dialog have been dealt with by that overlay.
    if (!(event.target instanceof Node) || !panel.contains(event.target)) {
      return;
    }
    if (event.key === 'Escape') {
      event.stopPropagation();
      event.preventDefault();
      onClose();
      return;
    }
    loopTabKey(event, panel);
  };

  return (
    <Layer kind="dialog">
      <div className="dialog">
        <div
          className="dialog-scrim"
          // A click, not a press: a drag that starts in a text field and ends out here is not
          // a request to close.
          onClick={closesOnBackdropPress ? onClose : undefined}
        />
        <div
          ref={panelRef}
          role={role}
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={description !== undefined ? descriptionId : undefined}
          tabIndex={-1}
          className={classNames('dialog-panel', size !== 'md' && `dialog-panel-${size}`, className)}
          onKeyDown={handleKeyDown}
        >
          <header className="dialog-header">
            <div className="dialog-heading">
              <h2 id={titleId} className="dialog-title">
                {title}
              </h2>
              {description !== undefined ? (
                <p id={descriptionId} className="dialog-description">
                  {description}
                </p>
              ) : null}
            </div>
            {hasCloseButton ? (
              <IconButton label={closeLabel} icon={X} className="dialog-close" onClick={onClose} />
            ) : null}
          </header>
          <div className="dialog-body">{children}</div>
          {actions !== undefined ? <footer className="dialog-actions">{actions}</footer> : null}
        </div>
      </div>
    </Layer>
  );
}

function initialFocusTarget(panel: HTMLElement): HTMLElement {
  const marked = panel.querySelector<HTMLElement>('[data-autofocus]');
  if (marked !== null) {
    return marked;
  }
  for (const selector of ['.dialog-body', '.dialog-actions']) {
    const section = panel.querySelector<HTMLElement>(`:scope > ${selector}`);
    const first = section === null ? undefined : tabbableElements(section)[0];
    if (first !== undefined) {
      return first;
    }
  }
  return panel;
}
