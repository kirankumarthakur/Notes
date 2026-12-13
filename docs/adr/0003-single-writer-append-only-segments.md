# ADR 0003 — Persist as uniquely named, single-writer, append-only segment files

**Status:** accepted · 2026-12-13 · revised after design review

## Context

The stated requirement: the save format must sync to the cloud without re-uploading large files.
OneNote stores a section as one file; a notebook of handwriting reaches hundreds of megabytes, and
most sync services upload a changed file whole. Sync services also resolve concurrent writes to
one file by keeping both ("conflicted copy"), which applications then have to detect and repair.

## Decision

Every mutable file in a notebook has a random nonce in its name, is written only by the session
that created it, is only ever appended to, and is sealed once it reaches about 128 KiB. Binary
assets are content-addressed and immutable. Compaction writes a snapshot segment that names the
segments it supersedes; nothing is deleted until that snapshot is complete where the deletion
happens.

## Why

- **Upload cost tracks the edit.** A save re-uploads about one small active segment (a single
  oversized update is the exception).
- **Conflicts are impossible by construction.** A path is never created twice, so for any path
  every store holds a prefix of the same bytes — even after a folder is restored from backup, a
  folder is duplicated, or a browser profile is cloned. The first design keyed files only by
  replica id and a counter; review showed that a rolled-back folder would then reuse a path with
  different bytes and corrupt it.
- **Every partial state is valid.** Files can arrive in any order or half-written (CRC-framed
  records, tolerant reader) because updates are idempotent and commutative (ADR 0002).
- **Sync is symmetric and trivial to verify**: compare file lengths, send tails. It needs no
  notion of which device owns a file.
- **Deletion cannot outrun its replacement.** The "these files are obsolete" instruction lives
  inside the snapshot that makes them obsolete. The first design used a separate marker file;
  review showed a dropped connection could then delete replicated data before its replacement
  had uploaded.

## Costs accepted

- Many small files. Bounded by per-replica compaction.
- Opening a page reads several files rather than one. They are small and read in parallel.
- A replica that disappears, or loses its journal, leaves segments nobody may compact. They stay
  valid; only their size is not reclaimed.
- Both generations of a compacted document coexist for a grace period.

## Alternatives rejected

- **One file per page, rewritten on save.** Conflicted copies under concurrent edits; upload cost
  proportional to page size.
- **SQLite.** A single hot file that every sync service handles badly.
- **Content-defined chunking of a snapshot.** Solves upload cost, not concurrent writers.
- **Replica id + counter file names with a writer lock.** Breaks under rollback and cloning.
