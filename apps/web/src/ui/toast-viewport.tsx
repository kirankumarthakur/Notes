import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { FocusEvent } from 'react';
import { classNames } from './class-names';
import { Layer } from './layer';
import { Toast } from './toast';
import type { ToastStore } from './toast-store';
import './toast-viewport.css';

export interface ToastViewportProps {
  readonly store: ToastStore;
  /** The accessible name of the region. Default "Notifications". */
  readonly label?: string | undefined;
  /** The name of each toast's close button. Default "Dismiss". */
  readonly dismissLabel?: string | undefined;
  readonly className?: string | undefined;
}

/**
 * Shows the toasts of a store, newest at the bottom, above everything else. Render it once, at
 * the root of the app.
 *
 * It is a polite live region that exists from the start, so each new toast is announced. While
 * the pointer is over the toasts or keyboard focus is inside them, nobody's time runs.
 */
export function ToastViewport({
  store,
  label = 'Notifications',
  dismissLabel,
  className,
}: ToastViewportProps) {
  const toasts = useSyncExternalStore(store.subscribe, store.get, store.get);
  const viewportRef = useRef<HTMLElement | null>(null);
  const [isHovered, setIsHovered] = useState(false);
  const [hasFocus, setHasFocus] = useState(false);

  // When the toast under the pointer is dismissed, no leave event follows — the element is
  // simply gone. Watching where the pointer goes next keeps the pause from getting stuck.
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!isHovered || viewport === null) {
      return;
    }
    const ownerDocument = viewport.ownerDocument;
    const onPointerMove = (event: PointerEvent): void => {
      if (!(event.target instanceof Node) || !viewport.contains(event.target)) {
        setIsHovered(false);
      }
    };
    ownerDocument.addEventListener('pointermove', onPointerMove);
    return () => {
      ownerDocument.removeEventListener('pointermove', onPointerMove);
    };
  }, [isHovered]);

  const handleBlur = (event: FocusEvent<HTMLElement>): void => {
    const next = event.relatedTarget;
    if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
      setHasFocus(false);
    }
  };

  return (
    <Layer kind="toast">
      <section
        ref={viewportRef}
        aria-label={label}
        aria-live="polite"
        aria-relevant="additions text"
        tabIndex={-1}
        className={classNames('toast-viewport', className)}
        onPointerEnter={() => setIsHovered(true)}
        onPointerLeave={() => setIsHovered(false)}
        onFocus={() => setHasFocus(true)}
        onBlur={handleBlur}
      >
        <ol className="toast-viewport-list">
          {toasts.map((toast) => (
            <Toast
              key={toast.id}
              toast={toast}
              isPaused={isHovered || hasFocus}
              dismissLabel={dismissLabel}
              onDismiss={store.dismiss}
            />
          ))}
        </ol>
      </section>
    </Layer>
  );
}
