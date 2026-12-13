import type { ElementId, NotebookIndex, PageDocument, PageId } from '@inkleaf/core';
import type { CompleteSnapshot } from '../sync-plan';

/** A place an operation's bytes are stored: the first `endOffset` bytes of the file at `path`. */
export interface Carrier {
  readonly path: string;
  readonly endOffset: number;
}

export type TrackedOperationKind =
  'create-page' | 'tombstone-page' | 'add-element' | 'remove-element';

/** One edit a replica made and saw written to its own storage. */
export interface TrackedOperation {
  readonly kind: TrackedOperationKind;
  readonly pageId: PageId;
  /** The element added or removed; `null` for page-level operations. */
  readonly elementId: ElementId | null;
  /** Human-readable origin, for failure messages. */
  readonly label: string;
  /**
   * `acknowledged`: its bytes are in some store, so it must survive. `maybe-lost`: a rollback
   * took the only copy; it may or may not be visible in the end.
   */
  status: 'acknowledged' | 'maybe-lost';
  readonly carriers: Carrier[];
  /** The stores that held the operation's bytes when each was last looked at. */
  readonly holders: Set<string>;
}

/** The files of one store: path → size. */
export type StoreListing = ReadonlyMap<string, number>;

/**
 * The simulation's notion of "no acknowledged edit may be lost", kept at the level of bytes.
 *
 * Every edit is recorded with the file and offset its update ended at. When a snapshot
 * supersedes that file, the snapshot becomes another carrier — provided the replica that wrote
 * it really held the operation's bytes. From then on two things are checked: while the system
 * runs, every acknowledged operation must have a carrier in at least one store (nothing is ever
 * deleted before its replacement exists somewhere); and once it has settled, every acknowledged
 * operation must show in the documents.
 *
 * Operations on a page somebody tried to delete for good are exempt from the first check: the
 * format deletes such a page's files on purpose, and delete wins over concurrent edits.
 */
export class DurabilityOracle {
  private readonly operations: TrackedOperation[] = [];
  private readonly attemptedRemovals = new Set<ElementId>();
  private readonly attemptedTombstones = new Set<PageId>();
  private readonly seenSnapshots = new Set<string>();

  /** Notes that a removal was issued, whether or not it will ever be acknowledged. */
  noteRemovalAttempt(elementId: ElementId): void {
    this.attemptedRemovals.add(elementId);
  }

  /** Notes that a page was deleted for good somewhere, whether or not that survives. */
  noteTombstoneAttempt(pageId: PageId): void {
    this.attemptedTombstones.add(pageId);
  }

  /** Records an edit whose update is on its replica's disk, ending at `carrier`. */
  acknowledge(
    kind: TrackedOperationKind,
    pageId: PageId,
    elementId: ElementId | null,
    carrier: Carrier,
    label: string,
  ): void {
    this.operations.push({
      kind,
      pageId,
      elementId,
      label,
      status: 'acknowledged',
      carriers: [carrier],
      holders: new Set(),
    });
  }

  get acknowledgedCount(): number {
    return this.operations.filter((operation) => operation.status === 'acknowledged').length;
  }

  /**
   * Tells the oracle about the complete snapshots in the store of the replica that may just have
   * written one. A snapshot seen for the first time carries every operation whose bytes its
   * creator held in a file the snapshot supersedes.
   */
  noteSnapshots(snapshots: readonly CompleteSnapshot[], creatorListing: StoreListing): void {
    for (const snapshot of snapshots) {
      if (this.seenSnapshots.has(snapshot.path)) {
        continue;
      }
      this.seenSnapshots.add(snapshot.path);
      const supersededPaths = new Set(snapshot.supersededPaths);
      for (const operation of this.operations) {
        const isCovered = operation.carriers.some(
          (carrier) =>
            supersededPaths.has(carrier.path) &&
            (creatorListing.get(carrier.path) ?? 0) >= carrier.endOffset,
        );
        if (isCovered) {
          operation.carriers.push({ path: snapshot.path, endOffset: snapshot.sizeBytes });
        }
      }
    }
  }

  /**
   * Acknowledged operations whose bytes no store holds any more, although nothing was rolled
   * back: each one is a lost edit. Empty when all is well.
   */
  findLostOperations(stores: readonly StoreListing[]): TrackedOperation[] {
    return this.operations.filter(
      (operation) =>
        operation.status === 'acknowledged' &&
        !this.isExemptFromHolding(operation) &&
        !isHeld(operation, stores),
    );
  }

  /**
   * The operations the store called `storeName` held when it was last looked at and holds no
   * more. A store only ever gives up a file for a complete snapshot that replaces it, so unless
   * the store was rolled back in between ({@link forgetHolder}) each one is a copy that was
   * deleted before its replacement had arrived — whether or not another store still has one.
   */
  findOperationsDroppedBy(storeName: string, listing: StoreListing): TrackedOperation[] {
    const dropped: TrackedOperation[] = [];
    for (const operation of this.operations) {
      if (isHeld(operation, [listing])) {
        operation.holders.add(storeName);
      } else if (operation.holders.delete(storeName) && !this.isExemptFromHolding(operation)) {
        dropped.push(operation);
      }
    }
    return dropped;
  }

  /** Notes that `storeName` was rolled back: what it held before says nothing any more. */
  forgetHolder(storeName: string): void {
    for (const operation of this.operations) {
      operation.holders.delete(storeName);
    }
  }

  /**
   * After a rollback: operations whose only copies went with it are no longer promised to
   * survive. Returns how many were demoted.
   */
  demoteUnheldOperations(stores: readonly StoreListing[]): number {
    let demotedCount = 0;
    for (const operation of this.operations) {
      if (operation.status === 'acknowledged' && !isHeld(operation, stores)) {
        operation.status = 'maybe-lost';
        demotedCount += 1;
      }
    }
    return demotedCount;
  }

  /**
   * Once every replica has settled on the same documents: the acknowledged operations that do
   * not show in them, as human-readable complaints. `pages` holds every page the index knows
   * that is not deleted for good, and every page that still has files.
   *
   * `stranded` names the documents that hold updates nobody can apply because a rollback
   * destroyed what they build on: an operation in such a document may be one of those updates,
   * so none of them is promised to show.
   */
  findMissingEffects(
    index: NotebookIndex,
    pages: ReadonlyMap<PageId, PageDocument>,
    stranded: { readonly isIndexStranded: boolean; readonly strandedPageIds: ReadonlySet<PageId> },
  ): string[] {
    const deletedPageIds = new Set(index.listDeletedPageIds());
    const complaints: string[] = [];
    for (const operation of this.operations) {
      const isPageLevel = operation.kind === 'create-page' || operation.kind === 'tombstone-page';
      const isStranded = isPageLevel
        ? stranded.isIndexStranded
        : stranded.strandedPageIds.has(operation.pageId);
      if (operation.status !== 'acknowledged' || isStranded) {
        continue;
      }
      const { pageId, elementId } = operation;
      const page = pages.get(pageId);
      switch (operation.kind) {
        case 'create-page':
          if (!index.isKnownNode(pageId)) {
            complaints.push(`${operation.label}: page ${pageId} is unknown to the index`);
          }
          break;
        case 'tombstone-page':
          if (!deletedPageIds.has(pageId)) {
            complaints.push(`${operation.label}: page ${pageId} is not deleted any more`);
          }
          break;
        case 'add-element':
          if (
            elementId !== null &&
            !deletedPageIds.has(pageId) &&
            !this.attemptedRemovals.has(elementId) &&
            page?.getElement(elementId) === undefined
          ) {
            complaints.push(`${operation.label}: element ${elementId} is missing from ${pageId}`);
          }
          break;
        case 'remove-element':
          if (
            elementId !== null &&
            !deletedPageIds.has(pageId) &&
            page?.getElement(elementId) !== undefined
          ) {
            complaints.push(`${operation.label}: element ${elementId} is back on ${pageId}`);
          }
          break;
      }
    }
    return complaints;
  }

  private isExemptFromHolding(operation: TrackedOperation): boolean {
    return operation.kind !== 'create-page' && operation.kind !== 'tombstone-page'
      ? this.attemptedTombstones.has(operation.pageId)
      : false;
  }
}

function isHeld(operation: TrackedOperation, stores: readonly StoreListing[]): boolean {
  return operation.carriers.some((carrier) =>
    stores.some((store) => (store.get(carrier.path) ?? 0) >= carrier.endOffset),
  );
}
