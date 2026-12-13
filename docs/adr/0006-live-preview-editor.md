# ADR 0006 — Text blocks are live-preview editors, always

**Status:** accepted · 2026-12-13

## Context

The first design rendered a text block as HTML when it was not focused and swapped in a plain
source editor when it was. Review found three problems: the user sees only raw source while
writing (so math is not "typeset as you type"); the block changes height on every focus, jumping
over its neighbours; and ink written over the rendered text no longer lines up while editing — or
on another device whose system fonts wrap differently.

## Decision

A text block is rendered by one CodeMirror 6 editor in every state. A decoration layer over the
Markdown syntax tree hides syntax marks except in the node under the cursor, styles headings,
lists and quotes in place, and replaces math, images and task markers with widgets. An unfocused
block is the same editor, read-only. This lives in its own package, `@inkleaf/editor`.

Text is set in bundled fonts with fixed size and line height in page units; zoom is a transform.

`@inkleaf/markdown` keeps the parser-independent pieces both the editor and the HTML export use:
the math scanner, the KaTeX typesetter, the Typst compiler port and cache.

Each text block records its own `mathSyntax` (`latex` or `typst`) when created.

## Why

- Focusing a block changes no geometry, so ink annotations stay registered to the text.
- Math shows typeset next to its source while it is being edited.
- Identical metrics on every device mean a highlight covers the same words everywhere.
- A per-block math syntax means changing the notebook default, or pasting LaTeX into a Typst
  notebook, never reinterprets what is already written.

## Costs accepted

- A CodeMirror instance per text block. Pages hold few blocks; unfocused editors are inert.
- Live-preview decorations are more work than an HTML renderer, and need browser-level tests.
- Bundled fonts add a few hundred kilobytes to the app.

## Alternatives rejected

- **Rendered HTML ↔ source editor swap.** The problems above.
- **A WYSIWYG rich-text model (ProseMirror).** The source of truth would stop being Markdown.
