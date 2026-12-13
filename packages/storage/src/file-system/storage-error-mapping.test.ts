import { describe, expect, it } from 'vitest';
import { InvalidPathError, NotebookStorageError, SizeMismatchError } from './notebook-file-system';
import {
  storageFailureReason,
  toNotebookStorageError,
  withStorageErrors,
} from './storage-error-mapping';

const errnoError = (code: string): Error => Object.assign(new Error(code), { code });

describe('storageFailureReason', () => {
  it.each([
    [new DOMException('', 'QuotaExceededError'), 'quota-exceeded'],
    [new DOMException('', 'NotAllowedError'), 'permission-required'],
    [new DOMException('', 'SecurityError'), 'permission-required'],
    [new DOMException('', 'NotFoundError'), 'not-found'],
    [new DOMException('', 'AbortError'), 'unavailable'],
    [errnoError('ENOSPC'), 'quota-exceeded'],
    [errnoError('EDQUOT'), 'quota-exceeded'],
    [errnoError('EACCES'), 'permission-required'],
    [errnoError('EPERM'), 'permission-required'],
    [errnoError('EROFS'), 'permission-required'],
    [errnoError('ENOENT'), 'not-found'],
    [errnoError('EIO'), 'unavailable'],
    [new Error('anything'), 'unavailable'],
    ['a string', 'unavailable'],
    [null, 'unavailable'],
    [{ name: 'constructor' }, 'unavailable'],
  ])('classifies %s as %s', (error, reason) => {
    expect(storageFailureReason(error)).toBe(reason);
  });
});

describe('toNotebookStorageError', () => {
  it('wraps a platform error, keeping it as the cause', () => {
    const cause = new DOMException('disk full', 'QuotaExceededError');
    const mapped = toNotebookStorageError(cause, 'append to a.ilog');
    expect(mapped).toBeInstanceOf(NotebookStorageError);
    expect(mapped).toMatchObject({ reason: 'quota-exceeded', cause });
    expect(mapped.message).toContain('append to a.ilog');
  });

  it('passes the port’s own errors through unchanged', async () => {
    const errors = [
      new InvalidPathError('../x'),
      new SizeMismatchError('a', 1, 2),
      new NotebookStorageError('not-found', 'gone'),
    ];
    for (const error of errors) {
      expect(toNotebookStorageError(error, 'do something')).toBe(error);
      await expect(
        withStorageErrors('do something', async () => {
          throw error;
        }),
      ).rejects.toBe(error);
    }
  });
});
