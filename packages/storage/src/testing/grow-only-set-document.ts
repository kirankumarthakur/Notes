import type { ChangeOrigin, ReplicatedDocument, Unsubscribe, UpdateBatch } from '@inkleaf/core';

/** One entry of the set: the `sequence`-th thing `author` added. */
export interface SetEntry {
  readonly author: string;
  readonly sequence: number;
  /** `null` once the entry has been removed and its content dropped. */
  readonly payload: string | null;
}

interface EncodedUpdate {
  readonly entries: readonly (readonly [
    author: string,
    sequence: number,
    payload: string | null,
  ])[];
  readonly removals: readonly (readonly [author: string, sequence: number])[];
}

const entryKey = (author: string, sequence: number): string => `${author}#${sequence}`;

/**
 * A small CRDT with the same replication surface as Inkleaf's real documents, for testing
 * storage and sync without Yjs.
 *
 * It is a set of `(author, sequence, payload)` entries plus a set of removals. Like a Yjs
 * document it has a state vector (how many entries of each author have been integrated), holds
 * an entry back until its author's earlier entries have arrived, and keeps removals forever
 * while dropping removed content. Updates are self-describing JSON, idempotent and commutative.
 * One instance is one author, as one Yjs document instance is one client.
 */
export class GrowOnlySetDocument implements ReplicatedDocument {
  /** Integrated entries per author, indexed by sequence: always contiguous from 0. */
  private readonly integrated = new Map<string, (string | null)[]>();
  /** Entries waiting for an earlier entry of the same author. */
  private readonly waiting = new Map<string, SetEntry>();
  private readonly removals = new Set<string>();
  private readonly localUpdateListeners = new Set<(update: Uint8Array) => void>();

  constructor(readonly author: string) {}

  /** Adds an entry authored here and returns the update that carries it. */
  add(payload: string, origin: ChangeOrigin = 'local'): Uint8Array {
    const sequence = this.integrated.get(this.author)?.length ?? 0;
    return this.produce({ entries: [[this.author, sequence, payload]], removals: [] }, origin);
  }

  /** Removes an entry, whoever authored it, and returns the update that carries the removal. */
  remove(author: string, sequence: number, origin: ChangeOrigin = 'local'): Uint8Array {
    return this.produce({ entries: [], removals: [[author, sequence]] }, origin);
  }

  /** The payloads of the entries that are present and not removed, in a canonical order. */
  values(): string[] {
    return this.liveEntries()
      .map((entry) => entry.payload)
      .filter((payload): payload is string => payload !== null);
  }

  /** Every entry that is present and not removed, ordered by author then sequence. */
  liveEntries(): SetEntry[] {
    const entries: SetEntry[] = [];
    for (const author of [...this.integrated.keys()].sort()) {
      (this.integrated.get(author) ?? []).forEach((payload, sequence) => {
        if (!this.removals.has(entryKey(author, sequence))) {
          entries.push({ author, sequence, payload });
        }
      });
    }
    return entries;
  }

  /** How many entries of each author have been integrated. */
  stateVector(): Record<string, number> {
    const vector: Record<string, number> = {};
    for (const author of [...this.integrated.keys()].sort()) {
      vector[author] = this.integrated.get(author)?.length ?? 0;
    }
    return vector;
  }

  /** Same state vector and same removals: the equality compaction verifies. */
  equals(other: GrowOnlySetDocument): boolean {
    return (
      JSON.stringify(this.stateVector()) === JSON.stringify(other.stateVector()) &&
      JSON.stringify([...this.removals].sort()) === JSON.stringify([...other.removals].sort())
    );
  }

  applyUpdateBatches(batches: readonly UpdateBatch[]): void {
    for (const batch of batches) {
      for (const update of batch) {
        this.integrate(decodeUpdate(update));
      }
    }
  }

  onLocalUpdate(listener: (update: Uint8Array) => void): Unsubscribe {
    this.localUpdateListeners.add(listener);
    return () => {
      this.localUpdateListeners.delete(listener);
    };
  }

  encodeState(): Uint8Array {
    return this.encodeAuthors(new Set(this.integrated.keys()));
  }

  get hasPendingUpdates(): boolean {
    return this.waiting.size > 0;
  }

  encodeStateAuthoredIn(updates: readonly Uint8Array[]): Uint8Array {
    const authors = new Set<string>();
    for (const update of updates) {
      for (const [author] of decodeUpdate(update).entries) {
        authors.add(author);
      }
    }
    return this.encodeAuthors(authors);
  }

  isEquivalentTo(updates: readonly Uint8Array[]): boolean {
    const scratch = new GrowOnlySetDocument('scratch');
    scratch.applyUpdateBatches([updates]);
    return !scratch.hasPendingUpdates && this.equals(scratch);
  }

  destroy(): void {
    this.localUpdateListeners.clear();
  }

  private produce(update: EncodedUpdate, origin: ChangeOrigin): Uint8Array {
    const bytes = encodeUpdate(update);
    this.integrate(update);
    if (origin !== 'remote') {
      for (const listener of [...this.localUpdateListeners]) {
        listener(bytes);
      }
    }
    return bytes;
  }

  /** The state of the given authors without removed content, plus every removal. */
  private encodeAuthors(authors: ReadonlySet<string>): Uint8Array {
    const entries: [string, number, string | null][] = [];
    for (const author of [...authors].sort()) {
      (this.integrated.get(author) ?? []).forEach((payload, sequence) => {
        const isRemoved = this.removals.has(entryKey(author, sequence));
        entries.push([author, sequence, isRemoved ? null : payload]);
      });
    }
    const removals = [...this.removals].sort().map((key): [string, number] => {
      const separatorIndex = key.lastIndexOf('#');
      return [key.slice(0, separatorIndex), Number(key.slice(separatorIndex + 1))];
    });
    return encodeUpdate({ entries, removals });
  }

  private integrate(update: EncodedUpdate): void {
    for (const [author, sequence] of update.removals) {
      this.removals.add(entryKey(author, sequence));
    }
    for (const [author, sequence, payload] of update.entries) {
      this.waiting.set(entryKey(author, sequence), { author, sequence, payload });
    }
    // Integrate whatever is now contiguous; the rest keeps waiting for its predecessors.
    let hasProgressed = true;
    while (hasProgressed) {
      hasProgressed = false;
      for (const [key, entry] of this.waiting) {
        const integrated = this.integrated.get(entry.author) ?? [];
        if (entry.sequence < integrated.length) {
          this.waiting.delete(key);
        } else if (entry.sequence === integrated.length) {
          integrated.push(entry.payload);
          this.integrated.set(entry.author, integrated);
          this.waiting.delete(key);
          hasProgressed = true;
        }
      }
    }
  }
}

function encodeUpdate(update: EncodedUpdate): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(update));
}

/** Decodes an update; bytes that are not one decode to an update that changes nothing. */
function decodeUpdate(bytes: Uint8Array): EncodedUpdate {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Partial<EncodedUpdate>;
    return { entries: parsed.entries ?? [], removals: parsed.removals ?? [] };
  } catch {
    return { entries: [], removals: [] };
  }
}
