# ADR 0003 — Persist as single-writer, append-only, size-capped segment files

**Status:** accepted · 2026-12-13

## Context

The stated requirement: the save format must sync to the cloud without re-uploading large files.
OneNote stores a section as one file; a notebook of handwriting reaches hundreds of megabytes, and
most sync services upload a changed file whole. Sync services also resolve concurrent writes to
one file by keeping both ("conflicted copy"), which applications then have to detect and repair.

## Decision

Every mutable file in a notebook is written by exactly one replica, is only ever appended to, and
is sealed once it reaches about 128 KiB. Replica ids are part of the file name. Binary assets are
content-addressed and immutable.

## Why

- **Upload cost tracks the edit.** At worst a save re-uploads one ≤128 KiB active segment.
- **Conflicts are impossible by construction** — no two writers ever touch the same path.
- **Every partial state is valid.** Files can arrive in any order or half-written (CRC-framed
  records, tolerant reader) because updates are idempotent and commutative (ADR 0002).
- **Sync is trivial to implement and to verify**: compare file lengths, send tails.

## Costs accepted

- Many small files. Bounded by per-replica compaction.
- Opening a page reads several files rather than one. They are small and read in parallel.
- A replica that disappears leaves segments nobody may compact. They stay valid; only their size
  is not reclaimed.

## Alternatives rejected

- **One file per page, rewritten on save.** Conflicted copies under concurrent edits; upload cost
  proportional to page size.
- **SQLite.** A single hot file that every sync service handles badly.
- **Content-defined chunking of a snapshot.** Solves upload cost, not concurrent writers.
