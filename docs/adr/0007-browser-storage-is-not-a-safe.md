# ADR 0007 — Treat browser storage as losable, and say so in the product

**Status:** accepted · 2026-12-13

## Context

On iPadOS — the flagship pen platform — a notebook lives in IndexedDB. Browsers may evict site
storage (Safari removes it after seven days without use for sites that are not installed), a user
can clear it, and a folder permission granted through the File System Access API lapses between
sessions. A local-first app that says "no account needed" can therefore hold the only copy of
someone's notes in storage the platform does not promise to keep.

## Decision

- Ask for persistent storage (`navigator.storage.persist()`) when a notebook is created, and
  record the answer.
- Show, per notebook, when its only copy is in this browser, with _Export_ and _Set up sync_
  actions one tap away.
- Ship notebook archive export and import in version 1.
- Give storage failures a type (`NotebookStorageError` with a reason) and a visible save status,
  and never drop buffered edits while the page is open.
- Offer "Reconnect folder" when a directory permission has lapsed, since re-granting requires a
  user gesture.

## Why

Silent data loss is the one failure a notebook cannot have. None of these measures removes the
platform's limits; together they make them visible and recoverable.

## Costs accepted

A standing notice on local-only notebooks, which some users will find naggy. It disappears once
sync is configured or the app is installed and granted persistence.
