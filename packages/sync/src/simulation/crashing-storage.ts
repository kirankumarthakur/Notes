import type {
  AppendOptions,
  ByteRange,
  FileEntry,
  NotebookFileSystem,
  ReplicaJournal,
} from '@inkleaf/storage';
import { interceptCalls } from '@inkleaf/storage/testing';

/** The simulated process died. Everything it does from then on fails the same way. */
export class SimulatedCrashError extends Error {
  constructor() {
    super('Simulated crash');
    this.name = 'SimulatedCrashError';
  }
}

/**
 * Decides when a simulated process dies: after a set number of further writes to its storage.
 * The write it dies on does not happen — or, for an append, may happen only in part.
 */
export class CrashSwitch {
  private writesUntilCrash: number | null = null;
  private tornFraction: number | null = null;
  private crashed = false;

  /** True once the process has died; it stays dead until {@link reset}. */
  get isCrashed(): boolean {
    return this.crashed;
  }

  /**
   * Arms the switch: the process dies on write number `writeNumber` from now (1 is the next).
   * With `tornFraction`, an append it dies on still writes that fraction of its bytes.
   */
  arm(writeNumber: number, tornFraction: number | null = null): void {
    this.writesUntilCrash = writeNumber;
    this.tornFraction = tornFraction;
  }

  /** Disarms the switch and brings the process back to life. */
  reset(): void {
    this.writesUntilCrash = null;
    this.tornFraction = null;
    this.crashed = false;
  }

  /** Called before any storage access. @throws SimulatedCrashError when the process is dead */
  assertAlive(): void {
    if (this.crashed) {
      throw new SimulatedCrashError();
    }
  }

  /**
   * Called before a write. Returns `null` to let it through; otherwise the process dies now and
   * the result is the fraction of an append that still reaches storage (0 for none).
   */
  beforeWrite(): number | null {
    this.assertAlive();
    if (this.writesUntilCrash === null) {
      return null;
    }
    this.writesUntilCrash -= 1;
    if (this.writesUntilCrash > 0) {
      return null;
    }
    this.crashed = true;
    this.writesUntilCrash = null;
    return this.tornFraction ?? 0;
  }
}

/** A file system as seen by a process that can die between, or in the middle of, two writes. */
export class CrashingFileSystem implements NotebookFileSystem {
  constructor(
    private readonly inner: NotebookFileSystem,
    private readonly crashSwitch: CrashSwitch,
  ) {}

  async list(prefix: string): Promise<FileEntry[]> {
    this.crashSwitch.assertAlive();
    return this.inner.list(prefix);
  }

  async read(path: string, range?: ByteRange): Promise<Uint8Array | null> {
    this.crashSwitch.assertAlive();
    return this.inner.read(path, range);
  }

  async append(path: string, bytes: Uint8Array, options?: AppendOptions): Promise<number> {
    const tornFraction = this.crashSwitch.beforeWrite();
    if (tornFraction === null) {
      return this.inner.append(path, bytes, options);
    }
    const keptLength = Math.floor(bytes.length * tornFraction);
    if (keptLength > 0) {
      await this.inner.append(path, bytes.slice(0, keptLength), options);
    }
    throw new SimulatedCrashError();
  }

  async writeAtomic(path: string, bytes: Uint8Array): Promise<void> {
    if (this.crashSwitch.beforeWrite() !== null) {
      throw new SimulatedCrashError();
    }
    return this.inner.writeAtomic(path, bytes);
  }

  async remove(path: string): Promise<void> {
    if (this.crashSwitch.beforeWrite() !== null) {
      throw new SimulatedCrashError();
    }
    return this.inner.remove(path);
  }
}

const JOURNAL_WRITES = new Set([
  'recordSegmentCreated',
  'markSegmentClosed',
  'markSegmentsSuperseded',
  'forgetSegments',
  'closeOpenSegments',
]);

/** A journal as seen by a process that can die before any of its writes. */
export function createCrashingJournal(
  inner: ReplicaJournal,
  crashSwitch: CrashSwitch,
): ReplicaJournal {
  return interceptCalls(inner, (methodName) => {
    if (JOURNAL_WRITES.has(methodName)) {
      if (crashSwitch.beforeWrite() !== null) {
        throw new SimulatedCrashError();
      }
    } else {
      crashSwitch.assertAlive();
    }
  });
}
