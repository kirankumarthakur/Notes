import { describe, expect, it } from 'vitest';
import { concatBytes } from '../file-system/file-system-paths';
import { MemoryFileSystem } from '../file-system/memory-file-system';
import type { NotebookFileSystem } from '../file-system/notebook-file-system';
import { NotebookStorageError } from '../file-system/notebook-file-system';
import { MemoryReplicaJournal } from '../journal/memory-replica-journal';
import { GrowOnlySetDocument } from '../testing/grow-only-set-document';
import { interceptCalls } from '../testing/intercept-calls';
import { loadSetDocument } from '../testing/log-test-support';
import { bindDocumentToLog } from './bind-document-to-log';
import { DocumentLog } from './document-log';
import { encodeRequiresRecord, encodeSegmentHeader } from './segment-codec';

const DIRECTORY = 'index';

async function writeAs(fileSystem: NotebookFileSystem, author: string, values: string[]) {
  const log = new DocumentLog(fileSystem, new MemoryReplicaJournal(), DIRECTORY);
  const document = new GrowOnlySetDocument(author);
  const binding = await bindDocumentToLog(document, log);
  values.forEach((value) => document.add(value));
  await binding.close();
}

describe('bindDocumentToLog', () => {
  it('loads what is on disk, persists local edits, and picks up what arrives later', async () => {
    const fileSystem = new MemoryFileSystem();
    await writeAs(fileSystem, 'earlier', ['from an earlier session']);

    const log = new DocumentLog(fileSystem, new MemoryReplicaJournal(), DIRECTORY);
    const document = new GrowOnlySetDocument('here');
    const binding = await bindDocumentToLog(document, log);
    expect(document.values()).toEqual(['from an earlier session']);

    document.add('typed here');
    expect(await binding.refresh()).toBe(false);
    await writeAs(fileSystem, 'elsewhere', ['from another device']);
    expect(await binding.refresh()).toBe(true);
    expect(document.values().sort()).toEqual([
      'from an earlier session',
      'from another device',
      'typed here',
    ]);

    await binding.close();
    const reloaded = await loadSetDocument(fileSystem, DIRECTORY);
    expect(reloaded.equals(document)).toBe(true);

    // After close, the document is no longer persisted and the log refuses work.
    expect(() => document.add('after close')).not.toThrow();
    expect((await loadSetDocument(fileSystem, DIRECTORY)).values()).not.toContain('after close');
  });

  it('persists an edit made while the document is still loading', async () => {
    const fileSystem = new MemoryFileSystem();
    await writeAs(fileSystem, 'earlier', ['existing']);
    const document = new GrowOnlySetDocument('here');
    const slow = interceptCalls<NotebookFileSystem>(fileSystem, (methodName) => {
      if (methodName === 'read') {
        document.add('typed while loading');
      }
    });
    const log = new DocumentLog(slow, new MemoryReplicaJournal(), DIRECTORY);
    const binding = await bindDocumentToLog(document, log);
    await binding.close();
    expect((await loadSetDocument(fileSystem, DIRECTORY)).values().sort()).toEqual([
      'existing',
      'typed while loading',
    ]);
  });

  it('compacts only when due, and after applying what is new on disk', async () => {
    const fileSystem = new MemoryFileSystem();
    const journal = new MemoryReplicaJournal();
    for (let session = 0; session < 3; session += 1) {
      await journal.closeOpenSegments();
      const log = new DocumentLog(fileSystem, journal, DIRECTORY);
      const document = new GrowOnlySetDocument(`session-${session}`);
      const binding = await bindDocumentToLog(document, log);
      document.add(`entry ${session}`);
      await binding.close();
    }
    const log = new DocumentLog(fileSystem, journal, DIRECTORY, { compactionSegmentThreshold: 2 });
    const document = new GrowOnlySetDocument('compactor');
    const binding = await bindDocumentToLog(document, log);
    // Something arrives that this session has not read; compaction must not trip over it.
    await writeAs(fileSystem, 'elsewhere', ['arrived before compaction']);

    const result = await binding.compactIfDue();
    expect(result?.status).toBe('compacted');
    expect(document.values()).toContain('arrived before compaction');
    expect(await binding.compactIfDue()).toBeNull();
    await binding.close();
    expect((await loadSetDocument(fileSystem, DIRECTORY)).equals(document)).toBe(true);
  });

  it('does not persist edits to a read-only document, and does not throw into the document', async () => {
    const fileSystem = new MemoryFileSystem();
    await fileSystem.append(
      `${DIRECTORY}/bbbbbbbbbbbbbbbb-000001-00000001.ilog`,
      concatBytes([encodeSegmentHeader(), encodeRequiresRecord([99])]),
    );
    const log = new DocumentLog(fileSystem, new MemoryReplicaJournal(), DIRECTORY);
    const document = new GrowOnlySetDocument('here');
    const binding = await bindDocumentToLog(document, log);
    expect(log.isReadOnly).toBe(true);
    expect(() => document.add('must not be written')).not.toThrow();
    expect(await binding.compactIfDue()).toBeNull();
    await binding.close();
    expect(await fileSystem.list('')).toHaveLength(1);
  });

  it('keeps persisting when close fails, so that it can be retried', async () => {
    const fileSystem = new MemoryFileSystem();
    let isFailing = true;
    const failing = interceptCalls<NotebookFileSystem>(fileSystem, (methodName) => {
      if (methodName === 'append' && isFailing) {
        throw new NotebookStorageError('quota-exceeded', 'full');
      }
    });
    const log = new DocumentLog(failing, new MemoryReplicaJournal(), DIRECTORY);
    const document = new GrowOnlySetDocument('here');
    const binding = await bindDocumentToLog(document, log);
    document.add('first');
    await expect(binding.close()).rejects.toMatchObject({ reason: 'quota-exceeded' });
    document.add('second');

    isFailing = false;
    await binding.close();
    expect((await loadSetDocument(fileSystem, DIRECTORY)).values()).toEqual(['first', 'second']);
  });

  it('fails without leaving a subscription behind when the first read fails', async () => {
    const failing = interceptCalls<NotebookFileSystem>(new MemoryFileSystem(), (methodName) => {
      if (methodName === 'list') {
        throw new NotebookStorageError('permission-required', 'folder access lapsed');
      }
    });
    const log = new DocumentLog(failing, new MemoryReplicaJournal(), DIRECTORY);
    const document = new GrowOnlySetDocument('here');
    await expect(bindDocumentToLog(document, log)).rejects.toMatchObject({
      reason: 'permission-required',
    });
    document.add('not persisted');
    expect(log.status).toEqual({ state: 'saved' });
    log.destroy();
  });

  it('releases everything on destroy without writing', async () => {
    const fileSystem = new MemoryFileSystem();
    const log = new DocumentLog(fileSystem, new MemoryReplicaJournal(), DIRECTORY);
    const document = new GrowOnlySetDocument('here');
    const binding = await bindDocumentToLog(document, log);
    document.add('dropped');
    binding.destroy();
    document.add('also dropped');
    expect(await fileSystem.list('')).toEqual([]);
  });
});
