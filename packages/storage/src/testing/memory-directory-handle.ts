import type {
  DirectoryHandleLike,
  EntryHandleLike,
  FileBlobLike,
  FileHandleLike,
  WritableFileLike,
} from '../file-system/directory-file-system';

export interface MemoryDirectoryHandleOptions {
  /** Whether file handles offer `move`. Browsers differ; the adapter must work either way. */
  readonly supportsMove?: boolean;
}

interface FailureSwitch {
  /** When set, every operation on the tree rejects with a `DOMException` of this name. */
  failureName: string | null;
  readonly supportsMove: boolean;
}

/**
 * An in-memory stand-in for the part of `FileSystemDirectoryHandle` that `DirectoryFileSystem`
 * uses. It reproduces the behaviour the adapter relies on: writes are staged and take effect on
 * `close()`, missing entries raise `NotFoundError`, a file where a directory is expected raises
 * `TypeMismatchError`, and removing a non-empty directory raises `InvalidModificationError`.
 */
export class MemoryDirectoryHandle implements DirectoryHandleLike {
  readonly kind = 'directory';
  private readonly children = new Map<string, MemoryDirectoryHandle | MemoryFileHandle>();

  constructor(
    options: MemoryDirectoryHandleOptions = {},
    readonly name = '',
    private readonly failures: FailureSwitch = {
      failureName: null,
      supportsMove: options.supportsMove ?? false,
    },
  ) {}

  /** Makes every later operation on this tree reject, as a lapsed permission or full disk does. */
  failWith(domExceptionName: string | null): void {
    this.failures.failureName = domExceptionName;
  }

  /** Names directly inside this directory, hidden ones included. */
  childNames(): string[] {
    return [...this.children.keys()].sort();
  }

  async getDirectoryHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<MemoryDirectoryHandle> {
    this.throwInjectedFailure();
    const existing = this.children.get(name);
    if (existing instanceof MemoryDirectoryHandle) {
      return existing;
    }
    if (existing !== undefined) {
      throw new DOMException(`${name} is a file`, 'TypeMismatchError');
    }
    if (options?.create !== true) {
      throw new DOMException(`${name} not found`, 'NotFoundError');
    }
    const created = new MemoryDirectoryHandle({}, name, this.failures);
    this.children.set(name, created);
    return created;
  }

  async getFileHandle(name: string, options?: { create?: boolean }): Promise<MemoryFileHandle> {
    this.throwInjectedFailure();
    const existing = this.children.get(name);
    if (existing instanceof MemoryFileHandle) {
      return existing;
    }
    if (existing !== undefined) {
      throw new DOMException(`${name} is a directory`, 'TypeMismatchError');
    }
    if (options?.create !== true) {
      throw new DOMException(`${name} not found`, 'NotFoundError');
    }
    const created = new MemoryFileHandle(name, this, this.failures);
    this.children.set(name, created);
    return created;
  }

  async removeEntry(name: string): Promise<void> {
    this.throwInjectedFailure();
    const existing = this.children.get(name);
    if (existing === undefined) {
      throw new DOMException(`${name} not found`, 'NotFoundError');
    }
    if (existing instanceof MemoryDirectoryHandle && existing.children.size > 0) {
      throw new DOMException(`${name} is not empty`, 'InvalidModificationError');
    }
    this.children.delete(name);
  }

  async *values(): AsyncGenerator<EntryHandleLike> {
    this.throwInjectedFailure();
    // A snapshot, as the platform iterator tolerates entries changing during iteration.
    yield* [...this.children.values()];
  }

  /** Used by `MemoryFileHandle.move`: renames a child, replacing any file already at `newName`. */
  renameChild(handle: MemoryFileHandle, newName: string): void {
    this.children.delete(handle.name);
    this.children.set(newName, handle);
  }

  private throwInjectedFailure(): void {
    if (this.failures.failureName !== null) {
      throw new DOMException('Injected failure', this.failures.failureName);
    }
  }
}

class MemoryFileHandle implements FileHandleLike {
  readonly kind = 'file';
  bytes: Uint8Array<ArrayBuffer> = new Uint8Array(0);
  move?: (name: string) => Promise<void>;
  private currentName: string;

  constructor(
    name: string,
    private readonly parent: MemoryDirectoryHandle,
    private readonly failures: FailureSwitch,
  ) {
    this.currentName = name;
    if (failures.supportsMove) {
      this.move = async (newName: string) => {
        this.throwInjectedFailure();
        this.parent.renameChild(this, newName);
        this.currentName = newName;
      };
    }
  }

  get name(): string {
    return this.currentName;
  }

  async getFile(): Promise<FileBlobLike> {
    this.throwInjectedFailure();
    const bytes = this.bytes;
    return {
      size: bytes.length,
      slice: (start = 0, end = bytes.length) => ({
        arrayBuffer: async () => bytes.slice(start, end).buffer,
      }),
    };
  }

  async createWritable(options?: { keepExistingData?: boolean }): Promise<WritableFileLike> {
    this.throwInjectedFailure();
    // Like the platform's swap file: nothing reaches the file until `close()`.
    let staged: Uint8Array<ArrayBuffer> =
      options?.keepExistingData === true ? this.bytes.slice() : new Uint8Array(0);
    return {
      write: async (chunk) => {
        this.throwInjectedFailure();
        const end = chunk.position + chunk.data.length;
        if (end > staged.length) {
          const grown = new Uint8Array(end);
          grown.set(staged);
          staged = grown;
        }
        staged.set(chunk.data, chunk.position);
      },
      close: async () => {
        this.throwInjectedFailure();
        this.bytes = staged;
      },
      abort: async () => undefined,
    };
  }

  private throwInjectedFailure(): void {
    if (this.failures.failureName !== null) {
      throw new DOMException('Injected failure', this.failures.failureName);
    }
  }
}
