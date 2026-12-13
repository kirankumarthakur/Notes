import 'fake-indexeddb/auto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { DirectoryFileSystem } from '../file-system/directory-file-system';
import { IndexedDbFileSystem } from '../file-system/indexed-db-file-system';
import { MemoryFileSystem } from '../file-system/memory-file-system';
import { NodeFileSystem } from '../file-system/node-file-system';
import type { NotebookFileSystem } from '../file-system/notebook-file-system';
import { IndexedDbReplicaJournal } from '../journal/indexed-db-replica-journal';
import { MemoryReplicaJournal } from '../journal/memory-replica-journal';
import type { ReplicaJournal } from '../journal/replica-journal';
import { GrowOnlySetDocument } from '../testing/grow-only-set-document';
import { loadSetDocument } from '../testing/log-test-support';
import { ManualTimers } from '../testing/manual-timers';
import { MemoryDirectoryHandle } from '../testing/memory-directory-handle';
import { bindDocumentToLog } from './bind-document-to-log';
import { DocumentLog } from './document-log';

const DIRECTORY = 'pages/0123456789abcdef';
const DAY_MS = 24 * 60 * 60 * 1000;

interface Storage {
  readonly fileSystem: NotebookFileSystem;
  readonly journal: ReplicaJournal;
  readonly dispose: () => Promise<void>;
}

const STORAGE_FACTORIES: [string, () => Promise<Storage>][] = [
  [
    'memory',
    async () => ({
      fileSystem: new MemoryFileSystem(),
      journal: new MemoryReplicaJournal(),
      dispose: async () => undefined,
    }),
  ],
  [
    'IndexedDB',
    async () => {
      const indexedDb = new IDBFactory();
      const fileSystem = new IndexedDbFileSystem({ databaseName: 'notebook', indexedDb });
      const journal = new IndexedDbReplicaJournal({
        databaseName: 'notebook-journal',
        indexedDb,
        locks: null,
      });
      return {
        fileSystem,
        journal,
        dispose: async () => {
          await fileSystem.close();
          await journal.close();
        },
      };
    },
  ],
  [
    'directory handle',
    async () => ({
      fileSystem: new DirectoryFileSystem(new MemoryDirectoryHandle({ supportsMove: true })),
      journal: new MemoryReplicaJournal(),
      dispose: async () => undefined,
    }),
  ],
  [
    'Node fs',
    async () => {
      const directory = await mkdtemp(join(tmpdir(), 'inkleaf-log-'));
      return {
        fileSystem: new NodeFileSystem(directory),
        journal: new MemoryReplicaJournal(),
        dispose: () => rm(directory, { recursive: true, force: true }),
      };
    },
  ],
];

describe.each(STORAGE_FACTORIES)('DocumentLog on %s storage', (_name, createStorage) => {
  it('writes, reloads, compacts and prunes with the same result as in memory', async () => {
    const { fileSystem, journal, dispose } = await createStorage();
    const timers = new ManualTimers();
    const options = {
      now: timers.now,
      scheduleTimeout: timers.scheduleTimeout,
      segmentTargetBytes: 256,
    };
    try {
      for (let session = 0; session < 4; session += 1) {
        await journal.closeOpenSegments();
        const log = new DocumentLog(fileSystem, journal, DIRECTORY, options);
        const document = new GrowOnlySetDocument(`session-${session}`);
        const binding = await bindDocumentToLog(document, log);
        for (let entry = 0; entry < 12; entry += 1) {
          document.add(`session ${session} entry ${entry}`);
          if (entry % 4 === 3) {
            await log.flush();
          }
        }
        document.remove(`session-${session}`, 0);
        await binding.close();
      }
      const expected = await loadSetDocument(fileSystem, DIRECTORY);
      expect(expected.values()).toHaveLength(4 * 11);
      const segmentCountBefore = (await fileSystem.list(`${DIRECTORY}/`)).length;
      expect(segmentCountBefore).toBeGreaterThan(4);

      await journal.closeOpenSegments();
      const log = new DocumentLog(fileSystem, journal, DIRECTORY, options);
      const document = new GrowOnlySetDocument('compactor');
      const binding = await bindDocumentToLog(document, log);
      const result = await log.compact(document);
      expect(result.status).toBe('compacted');
      expect(await fileSystem.list(`${DIRECTORY}/`)).toHaveLength(segmentCountBefore + 1);
      expect((await loadSetDocument(fileSystem, DIRECTORY)).equals(expected)).toBe(true);

      await timers.advance(8 * DAY_MS);
      expect(await log.pruneSuperseded()).toHaveLength(segmentCountBefore);
      await binding.close();
      expect(await fileSystem.list(`${DIRECTORY}/`)).toHaveLength(1);
      const afterPrune = await loadSetDocument(fileSystem, DIRECTORY);
      expect(afterPrune.equals(expected)).toBe(true);
      expect(afterPrune.values()).toEqual(expected.values());
    } finally {
      await dispose();
    }
  });
});
