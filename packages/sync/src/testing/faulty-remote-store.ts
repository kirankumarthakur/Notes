import type { ByteRange, FileEntry } from '@inkleaf/storage';
import type { RemoteStore } from '../remote-store';
import { RemoteUnavailableError } from '../remote-store';

/** One call made through a {@link FaultyRemoteStore}. */
export interface RemoteCall {
  readonly method: 'ensureNotebook' | 'list' | 'read' | 'append' | 'writeWhole' | 'remove';
  /** The file the call concerns; `null` for `ensureNotebook` and `list`. */
  readonly path: string | null;
  /** Where an append applies, or a read starts. */
  readonly offset?: number;
  /** Bytes sent by an append or a whole-file write, or asked for by a ranged read. */
  readonly byteCount?: number;
}

/**
 * What goes wrong with a call. In every case the caller sees a {@link RemoteUnavailableError},
 * except for `duplicate`, which it does not notice at all.
 *
 * - `drop-request`: the request never arrives; nothing happens.
 * - `drop-response`: the request is carried out, but the answer is lost.
 * - `duplicate`: the request is delivered twice; the caller gets the first answer.
 * - `cut-short`: the connection dies mid-transfer. Of an append, only the first `keepFraction`
 *   of the bytes is written; any other call behaves like `drop-request`.
 */
export type RemoteFault =
  | { readonly kind: 'drop-request' }
  | { readonly kind: 'drop-response' }
  | { readonly kind: 'duplicate' }
  | { readonly kind: 'cut-short'; readonly keepFraction: number };

/**
 * A remote store with an unreliable network in front of it. `decideFault` is asked before each
 * call and returns what should go wrong with it, or `null` for nothing. Every call is recorded
 * in {@link calls}, faulty or not.
 */
export class FaultyRemoteStore implements RemoteStore {
  /** Every call made so far, in order. */
  readonly calls: RemoteCall[] = [];

  constructor(
    private readonly inner: RemoteStore,
    private readonly decideFault: (call: RemoteCall) => RemoteFault | null = () => null,
  ) {}

  ensureNotebook(): Promise<void> {
    return this.deliver({ method: 'ensureNotebook', path: null }, () =>
      this.inner.ensureNotebook(),
    );
  }

  list(): Promise<FileEntry[]> {
    return this.deliver({ method: 'list', path: null }, () => this.inner.list());
  }

  read(path: string, range?: ByteRange): Promise<Uint8Array | null> {
    const call: RemoteCall = {
      method: 'read',
      path,
      offset: range?.offset ?? 0,
      ...(range?.length === undefined ? {} : { byteCount: range.length }),
    };
    return this.deliver(call, () => this.inner.read(path, range));
  }

  append(path: string, offset: number, bytes: Uint8Array): Promise<number> {
    const call: RemoteCall = { method: 'append', path, offset, byteCount: bytes.length };
    return this.deliver(
      call,
      () => this.inner.append(path, offset, bytes),
      async (keepFraction) => {
        const keptLength = Math.floor(bytes.length * keepFraction);
        if (keptLength > 0) {
          await this.inner.append(path, offset, bytes.slice(0, keptLength));
        }
      },
    );
  }

  writeWhole(path: string, bytes: Uint8Array): Promise<void> {
    return this.deliver({ method: 'writeWhole', path, byteCount: bytes.length }, () =>
      this.inner.writeWhole(path, bytes),
    );
  }

  remove(path: string): Promise<void> {
    return this.deliver({ method: 'remove', path }, () => this.inner.remove(path));
  }

  private async deliver<Result>(
    call: RemoteCall,
    perform: () => Promise<Result>,
    performPartially?: (keepFraction: number) => Promise<void>,
  ): Promise<Result> {
    this.calls.push(call);
    const fault = this.decideFault(call);
    switch (fault?.kind) {
      case undefined:
        return perform();
      case 'drop-request':
        throw unavailable(call, 'the request was lost');
      case 'drop-response': {
        // Whatever the remote answered, even a refusal, never reaches the caller.
        await perform().catch(() => undefined);
        throw unavailable(call, 'the response was lost');
      }
      case 'duplicate': {
        const first = perform();
        await first.catch(() => undefined);
        await perform().catch(() => undefined);
        return first;
      }
      case 'cut-short': {
        await performPartially?.(fault.keepFraction).catch(() => undefined);
        throw unavailable(call, 'the connection was cut');
      }
    }
  }
}

function unavailable(call: RemoteCall, detail: string): RemoteUnavailableError {
  return new RemoteUnavailableError(`${call.method} ${call.path ?? ''}: ${detail}`.trim());
}
