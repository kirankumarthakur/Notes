import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Button } from './button';
import { classNames } from './class-names';
import { Icon } from './icon';
import type { IconGlyph } from './icon';
import { IconButton } from './icon-button';
import type { ToastRecord, ToastTone } from './toast-store';
import './toast.css';

export interface ToastProps {
  readonly toast: ToastRecord;
  /** Called with the toast's id when its time is up, its action ran, or it was closed. */
  readonly onDismiss: (id: string) => void;
  /** While true the toast's time does not run. */
  readonly isPaused?: boolean | undefined;
  /** The name of the close button. Default "Dismiss". */
  readonly dismissLabel?: string | undefined;
}

const TONE_ICONS: Readonly<Record<ToastTone, IconGlyph>> = {
  neutral: Info,
  success: CircleCheck,
  warning: TriangleAlert,
  danger: CircleAlert,
};

/** After a pause a toast stays at least this long, so it does not vanish under the pointer. */
const MIN_RESUMED_DURATION_MS = 1_500;

/**
 * One notification: what happened, what to do, and at most one action. It dismisses itself after
 * `toast.durationMs` of unpaused time. Rendered as a list item by `ToastViewport`.
 */
export function Toast({
  toast,
  onDismiss,
  isPaused = false,
  dismissLabel = 'Dismiss',
}: ToastProps) {
  const { id, durationMs, action } = toast;
  const remainingMs = useRef(durationMs);
  const latestOnDismiss = useRef(onDismiss);
  useEffect(() => {
    latestOnDismiss.current = onDismiss;
  });

  // A toast replaced under the same id starts its time afresh.
  useEffect(() => {
    remainingMs.current = durationMs;
  }, [toast, durationMs]);

  useEffect(() => {
    if (isPaused || durationMs <= 0) {
      return;
    }
    const startedAtMs = performance.now();
    const timer = setTimeout(() => latestOnDismiss.current(id), remainingMs.current);
    return () => {
      clearTimeout(timer);
      const elapsedMs = performance.now() - startedAtMs;
      remainingMs.current = Math.max(remainingMs.current - elapsedMs, MIN_RESUMED_DURATION_MS);
    };
  }, [toast, id, durationMs, isPaused]);

  return (
    <li className={classNames('toast', `toast-${toast.tone}`)}>
      <span className="toast-icon">
        <Icon icon={TONE_ICONS[toast.tone]} size="lg" />
      </span>
      <div className="toast-content">
        <p className="toast-title">{toast.title}</p>
        {toast.text !== undefined ? <p className="toast-text">{toast.text}</p> : null}
      </div>
      {action !== undefined ? (
        <Button
          variant="ghost"
          className="toast-action"
          onClick={() => {
            action.onAction();
            onDismiss(id);
          }}
        >
          {action.label}
        </Button>
      ) : null}
      <IconButton label={dismissLabel} icon={X} hasTooltip={false} onClick={() => onDismiss(id)} />
    </li>
  );
}
