import { createStore } from '../state/store';
import type { ReadableStore } from '../state/store';

/** What a toast is about; decides its icon and colour. */
export type ToastTone = 'neutral' | 'success' | 'warning' | 'danger';

export interface ToastAction {
  /** The button's text: "Undo", "Retry". */
  readonly label: string;
  /** Runs when the button is pressed; the toast is then dismissed. */
  readonly onAction: () => void;
}

export interface ToastOptions {
  /** What happened, in a few words. */
  readonly title: string;
  /** What to do about it, in a sentence. */
  readonly text?: string | undefined;
  /** Default `neutral`. */
  readonly tone?: ToastTone | undefined;
  readonly action?: ToastAction | undefined;
  /**
   * How long the toast stays. Default 5 s, or 8 s with an action; 0 keeps it until dismissed.
   * Time spent under the pointer or with keyboard focus does not count.
   */
  readonly durationMs?: number | undefined;
  /**
   * Showing a toast with the id of one already on screen replaces that one in place, so a
   * repeating condition ("Sync failed") does not pile up.
   */
  readonly id?: string | undefined;
}

/** A toast on screen. */
export interface ToastRecord {
  readonly id: string;
  readonly title: string;
  readonly text: string | undefined;
  readonly tone: ToastTone;
  readonly action: ToastAction | undefined;
  /** 0 means: stays until dismissed. */
  readonly durationMs: number;
}

/** The toasts on screen, oldest first, and the commands that change them. */
export interface ToastStore extends ReadableStore<readonly ToastRecord[]> {
  /** Shows a toast and returns its id. */
  show(options: ToastOptions): string;
  /** Removes a toast; unknown ids are ignored. */
  dismiss(id: string): void;
  /** Removes every toast. */
  clear(): void;
}

export interface ToastStoreOptions {
  /** When more toasts than this are on screen the oldest go. Default 4. */
  readonly maxToasts?: number | undefined;
}

export const DEFAULT_TOAST_DURATION_MS = 5_000;
export const DEFAULT_TOAST_WITH_ACTION_DURATION_MS = 8_000;
const DEFAULT_MAX_TOASTS = 4;

/**
 * Creates the store behind a `ToastViewport`. It only holds the list; the viewport runs the
 * timers, because whether a toast's time is running depends on the pointer and on focus.
 */
export function createToastStore(options: ToastStoreOptions = {}): ToastStore {
  const maxToasts = options.maxToasts ?? DEFAULT_MAX_TOASTS;
  if (!Number.isInteger(maxToasts) || maxToasts < 1) {
    throw new RangeError(`maxToasts must be a positive integer, got ${maxToasts}`);
  }
  const store = createStore<readonly ToastRecord[]>([]);
  let nextNumber = 1;

  return {
    get: store.get,
    subscribe: store.subscribe,
    show: (toast) => {
      if (toast.durationMs !== undefined && !(toast.durationMs >= 0)) {
        throw new RangeError(`durationMs must not be negative, got ${toast.durationMs}`);
      }
      const id = toast.id ?? `toast-${nextNumber++}`;
      const record: ToastRecord = {
        id,
        title: toast.title,
        text: toast.text,
        tone: toast.tone ?? 'neutral',
        action: toast.action,
        durationMs:
          toast.durationMs ??
          (toast.action === undefined
            ? DEFAULT_TOAST_DURATION_MS
            : DEFAULT_TOAST_WITH_ACTION_DURATION_MS),
      };
      store.update((toasts) => {
        const isReplacement = toasts.some((existing) => existing.id === id);
        const next = isReplacement
          ? toasts.map((existing) => (existing.id === id ? record : existing))
          : [...toasts, record];
        return next.slice(Math.max(0, next.length - maxToasts));
      });
      return id;
    },
    dismiss: (id) => {
      store.update((toasts) =>
        toasts.some((toast) => toast.id === id)
          ? toasts.filter((toast) => toast.id !== id)
          : toasts,
      );
    },
    clear: () => {
      store.update((toasts) => (toasts.length === 0 ? toasts : []));
    },
  };
}
