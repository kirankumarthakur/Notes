import { describe, expect, it } from 'vitest';
import { describeFileSystemContract } from './file-system-contract';
import { MemoryFileSystem } from './memory-file-system';
import { NotebookStorageError } from './notebook-file-system';

describeFileSystemContract('MemoryFileSystem', async () => ({
  fileSystem: new MemoryFileSystem(),
}));

describe('MemoryFileSystem quota', () => {
  it('fails writes past the quota with quota-exceeded and keeps what was stored', async () => {
    const fileSystem = new MemoryFileSystem({ quotaBytes: 10 });
    await fileSystem.append('a', new Uint8Array(6));

    const rejection = await fileSystem.append('a', new Uint8Array(5)).catch((error) => error);
    expect(rejection).toBeInstanceOf(NotebookStorageError);
    expect(rejection).toMatchObject({ reason: 'quota-exceeded' });
    await expect(fileSystem.writeAtomic('b', new Uint8Array(5))).rejects.toMatchObject({
      reason: 'quota-exceeded',
    });

    expect(fileSystem.totalBytes).toBe(6);
    await fileSystem.writeAtomic('a', new Uint8Array(10));
    expect(fileSystem.totalBytes).toBe(10);
  });
});
