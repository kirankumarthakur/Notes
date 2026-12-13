import type { StorageFailureReason } from './notebook-file-system';
import { InvalidPathError, NotebookStorageError, SizeMismatchError } from './notebook-file-system';

const REASON_BY_DOM_EXCEPTION_NAME: Readonly<Record<string, StorageFailureReason>> = {
  QuotaExceededError: 'quota-exceeded',
  NotAllowedError: 'permission-required',
  SecurityError: 'permission-required',
  NotFoundError: 'not-found',
};

const REASON_BY_ERRNO_CODE: Readonly<Record<string, StorageFailureReason>> = {
  ENOSPC: 'quota-exceeded',
  EDQUOT: 'quota-exceeded',
  EACCES: 'permission-required',
  EPERM: 'permission-required',
  EROFS: 'permission-required',
  ENOENT: 'not-found',
};

/** The `name` of a `DOMException`-like error, or `null`. */
export function domExceptionName(error: unknown): string | null {
  if (typeof error === 'object' && error !== null && 'name' in error) {
    const name = (error as { name: unknown }).name;
    return typeof name === 'string' ? name : null;
  }
  return null;
}

/** The `code` of a Node system error (`ENOENT`, `ENOSPC`, …), or `null`. */
export function errnoCode(error: unknown): string | null {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code: unknown }).code;
    return typeof code === 'string' ? code : null;
  }
  return null;
}

/**
 * Classifies a platform failure. `DOMException` names and Node `errno` codes that say why map to
 * their reason; everything else is `unavailable`, which callers may retry.
 */
export function storageFailureReason(error: unknown): StorageFailureReason {
  const code = errnoCode(error);
  if (code !== null && Object.hasOwn(REASON_BY_ERRNO_CODE, code)) {
    return REASON_BY_ERRNO_CODE[code] ?? 'unavailable';
  }
  const name = domExceptionName(error);
  if (name !== null && Object.hasOwn(REASON_BY_DOM_EXCEPTION_NAME, name)) {
    return REASON_BY_DOM_EXCEPTION_NAME[name] ?? 'unavailable';
  }
  return 'unavailable';
}

/**
 * Turns whatever an adapter caught into what the port promises to reject with. The port's own
 * errors pass through unchanged; anything else becomes a {@link NotebookStorageError} that keeps
 * the original as its `cause`.
 */
export function toNotebookStorageError(error: unknown, action: string): Error {
  if (
    error instanceof NotebookStorageError ||
    error instanceof InvalidPathError ||
    error instanceof SizeMismatchError
  ) {
    return error;
  }
  const detail = error instanceof Error ? error.message : String(error);
  return new NotebookStorageError(storageFailureReason(error), `Could not ${action}: ${detail}`, {
    cause: error,
  });
}

/** Runs an adapter operation, mapping any failure with {@link toNotebookStorageError}. */
export async function withStorageErrors<Result>(
  action: string,
  operation: () => Promise<Result>,
): Promise<Result> {
  try {
    return await operation();
  } catch (error) {
    throw toNotebookStorageError(error, action);
  }
}
