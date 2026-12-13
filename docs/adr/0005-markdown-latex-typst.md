# ADR 0005 — Markdown with KaTeX for LaTeX and Typst compiled in WASM

**Status:** accepted · 2026-12-13

## Decision

Text blocks hold Markdown (CommonMark plus tables, task lists and math). Each block records which
typesetter interprets its `$…$` and `$$…$$` — KaTeX (LaTeX) or Typst — taken from a notebook
default when the block is created. Fenced ` ```typst `
blocks are always full Typst markup. Typst runs in WebAssembly, loaded on first use.

## Why

- KaTeX is synchronous and fast enough to render on every keystroke; it covers the LaTeX math
  people type in notes.
- Typst is a full typesetter with a far lighter syntax than LaTeX; supporting it natively is a
  differentiator. Its compiler is several megabytes of WASM, so it must be optional and lazy.
- Keeping the source as plain Markdown keeps notes portable.

## Costs accepted

- Two math engines with different output metrics. A block uses one of them for `$…$`.
- Typst output is asynchronous; a placeholder of the cached size is shown until it is ready.
- The Typst compiler is about 10 MB compressed and needs its fonts served locally; both are
  fetched on first use and cached for offline work.
