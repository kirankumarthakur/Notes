# ADR 0005 — Markdown with KaTeX for LaTeX and Typst compiled in WASM

**Status:** accepted · 2026-12-13

## Decision

Text blocks hold Markdown (CommonMark plus tables, task lists and math). `$…$` and `$$…$$` are
typeset by KaTeX by default; a notebook setting switches them to Typst math. Fenced ` ```typst `
blocks are always full Typst markup. Typst runs in WebAssembly, loaded on first use.

## Why

- KaTeX is synchronous and fast enough to render on every keystroke; it covers the LaTeX math
  people type in notes.
- Typst is a full typesetter with a far lighter syntax than LaTeX; supporting it natively is a
  differentiator. Its compiler is several megabytes of WASM, so it must be optional and lazy.
- Keeping the source as plain Markdown keeps notes portable.

## Costs accepted

- Two math engines with different output metrics. A notebook picks one for `$…$`.
- Typst output is asynchronous; placeholders are shown until it is ready and results are cached.
