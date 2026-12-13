# Inkleaf

A local-first notebook where a pen is a first-class citizen.

- **Write** in Markdown, with LaTeX (KaTeX) and Typst math typeset as you type.
- **Draw** anywhere on the page with a pressure-sensitive pen: highlighter under text, ink over
  it, precise non-destructive erasing, lasso, shapes that snap, and a single undo history for ink
  and text.
- **Sync** through any folder-sync service or a tiny self-hosted server. Editing a huge notebook
  uploads kilobytes: every file has a unique name and one writer, only grows, and is capped at
  about 128 KiB.
- **Merge** without conflicts. Pages are CRDT documents; two devices editing the same page offline
  both keep their work.

> Status: early development. The architecture and format are documented before the code:

| Document                                                          | What it covers                                                             |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------- |
| [High-level design](docs/architecture/01-high-level-design.md)    | Goals, vocabulary, the three core decisions, layering, runtime flows       |
| [Storage and sync format](docs/architecture/02-storage-format.md) | The on-disk format, byte for byte, and why it syncs cheaply                |
| [Low-level design](docs/architecture/03-low-level-design.md)      | Modules, classes and invariants of every package                           |
| [Ink engine](docs/architecture/04-ink-engine.md)                  | The pen pipeline: input, geometry, rendering, tools                        |
| [Decision records](docs/adr)                                      | Why the web platform, Yjs, segment files, a freeform canvas, KaTeX + Typst |

## Develop

```sh
npm install
npm run dev        # the web app
npm run check      # typecheck, lint, unit tests
npm run test:e2e   # browser tests, including synthetic pen input
```

Requires Node 22 or later.

## Repository layout

```
packages/core       domain model: ids, strokes, page and notebook documents (the only Yjs user)
packages/storage    segment logs, file-system adapters, assets
packages/sync       file-set reconciliation with a remote store
packages/ink        pen input, stroke geometry, rendering, tools
packages/markdown   math scanning, LaTeX and Typst typesetting, HTML export
packages/editor     live-preview Markdown editor for text blocks
apps/web            the application (React PWA)
apps/sync-server    optional self-hosted sync server
```

## License

MIT
