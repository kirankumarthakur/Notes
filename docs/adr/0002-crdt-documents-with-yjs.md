# ADR 0002 — Pages and the notebook index are Yjs documents

**Status:** accepted · 2026-12-13

## Context

Two devices will edit the same notebook, and the same page, while offline. Quiet keeps files as
the truth and repairs divergence with three-way text merges and per-device metadata files — and
its design notes document how much machinery that takes (conflict copies, merge bases, per-field
timestamps). A page with ink has no meaningful textual three-way merge at all.

## Decision

Model each page, and the notebook's structure, as a CRDT document using Yjs. Persist the updates;
derive the state.

## Why

- Merging becomes a non-event: read every replica's updates in any order.
- One mechanism covers text (a sequence CRDT), strokes and elements (maps), and structure.
- One `UndoManager` gives a single undo history across ink and text, scoped to local changes,
  with every stroke its own step.
- The same updates can later flow over a WebSocket for live collaboration with no format change.
- Yjs is mature, compact on the wire, and garbage-collects deleted content.

## Costs accepted

- The primary store is binary, not Markdown files. Mitigated by a documented open format and
  Markdown export; a Markdown mirror can be generated per page.
- Yjs is a hard dependency of the format. Contained by confining it to `@inkleaf/core` (behind
  the `PageDocument` / `NotebookIndex` interfaces) and the editor's text binding.
- A concurrent delete and edit of the same element resolves to deleted.
- No page history: garbage collection and compaction discard it.
- Tombstones for deleted text accumulate; compaction (format §5) bounds the file size.

## Alternatives rejected

- **Plain files + three-way merge (Quiet's approach).** Cannot merge ink; needs conflict UI.
- **A hand-written operation log with last-writer-wins registers.** Fine for strokes, but text
  would still need a sequence CRDT, and we would own two mechanisms.
- **Automerge.** Comparable semantics; larger documents and slower loads for our shape of data,
  and a weaker editor-binding ecosystem.
