# ADR 0004 — A page is a freeform canvas of elements

**Status:** accepted · 2026-12-13

## Context

Quiet's page is a linear document with whiteboards embedded in it. OneNote's is a canvas where
ink goes anywhere and text sits in movable containers. "Pen support like OneNote" is the
requirement; "Markdown like Quiet" is the other half.

## Decision

A page is an unbounded canvas holding three kinds of element — strokes, Markdown text blocks,
images — in fixed layers: paper, images, highlighter ink, text, pen ink. A new page starts with a
single text block at the top-left margin so typing-only use reads as an ordinary document.

## Why

- Writing in margins, over text, and between paragraphs needs no mode and no "drawing area".
- Fixed layering gives the two behaviours people expect from paper: highlighter under text, pen
  over it.
- Each element is one CRDT map entry, so concurrent edits to different elements never interact.

## Costs accepted

- Ink does not reflow when a text block above it grows. Mitigated by the _insert space_ tool, and
  left open to a later "anchor ink to a block" feature (an extra element key).
- A page is not a single Markdown file. Export concatenates text blocks in reading order.

## Alternatives rejected

- **Linear document with ink anchored to paragraphs.** Best reflow behaviour, but anchoring needs
  stable block identities inside Markdown and fails for ink that belongs to no paragraph.
- **Embedded whiteboards (Quiet).** Ink is confined to boxes; annotating text is impossible.
