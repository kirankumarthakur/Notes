# High-level design

Inkleaf is a local-first notebook: Markdown with LaTeX and Typst, on a freeform page where a pen is
a first-class input device, stored in a format that any dumb file-sync service can replicate
without conflicts and without re-uploading data that did not change.

This document fixes the system's shape. The byte-level format is in
[02-storage-format.md](02-storage-format.md), the module-level design in
[03-low-level-design.md](03-low-level-design.md), and the pen pipeline in
[04-ink-engine.md](04-ink-engine.md). Decisions and their alternatives are recorded in
[../adr](../adr).

## 1. Goals

| #   | Goal                                                                                                                                               | What it rules in or out                                                   |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| G1  | **Pen is first class.** Writing must feel like a pen on paper: low latency, pressure, palm rejection, eraser end, barrel button, lasso, shapes.    | A purpose-built ink engine; no retrofitted drawing widget.                |
| G2  | **Markdown, LaTeX and Typst are first class.** Text is Markdown; math renders as you write.                                                        | A real text editor (CodeMirror) and real typesetters (KaTeX, Typst WASM). |
| G3  | **Cheap to sync.** Editing a 1 GB notebook uploads kilobytes. Works with Dropbox, iCloud Drive, OneDrive, Syncthing, or a tiny self-hosted server. | No monolithic notebook file. No file that two devices both write.         |
| G4  | **Never lose or fork work.** Two devices editing the same page offline converge to the same result with both people's work intact.                 | A CRDT document model; no last-writer-wins on whole pages.                |
| G5  | **Local first.** Everything works offline, with no account.                                                                                        | All state lives in the notebook folder; the network is optional.          |
| G6  | **One codebase for tablet, desktop and web.** Pens live on iPads, Surfaces and Android tablets.                                                    | Web platform (PWA), optionally wrapped in a native shell later.           |

Non-goals for the first versions: real-time multi-user cursors (the format allows it; no transport
is built), handwriting-to-text recognition (a port exists; no engine is bundled), and a native
desktop shell.

## 2. Vocabulary

These words mean exactly one thing everywhere: code, docs and UI.

| Term             | Meaning                                                                          |
| ---------------- | -------------------------------------------------------------------------------- |
| **Notebook**     | The unit a user opens and syncs. On disk it is one folder.                       |
| **Section**      | A folder-like grouping inside a notebook. Sections nest.                         |
| **Page**         | A freeform, endlessly extensible canvas inside a section.                        |
| **Element**      | Anything placed on a page: a **stroke**, a **text block** or an **image**.       |
| **Stroke**       | One pen-down-to-pen-up trace: samples plus a style.                              |
| **Text block**   | A positioned Markdown container (like a OneNote note container).                 |
| **Asset**        | An immutable binary blob (image, PDF) addressed by its SHA-256.                  |
| **Replica**      | One installation of Inkleaf writing to a notebook (a browser profile, a device). |
| **Document**     | A CRDT state that syncs as a unit: each page is one, the notebook index is one.  |
| **Update**       | An opaque, idempotent, commutative change to a document.                         |
| **Segment**      | One append-only file of updates, written by exactly one replica.                 |
| **Document log** | All segments of one document, from all replicas.                                 |

## 3. The three decisions everything else follows from

### 3.1 A page is a CRDT document; a notebook is a set of them

Each page is an independent Yjs document holding its elements. The notebook's structure (section
tree, page titles, ordering, trash) is one more Yjs document, the **notebook index**. Because every
change is a commutative, idempotent update, _merging is just reading everybody's updates_ — in any
order, any number of times. There is no merge step, no conflict dialog, no "conflicted copy".

Why Yjs rather than a hand-rolled log: text needs a real sequence CRDT, and Yjs's is the most
widely deployed; using the same substrate for strokes and structure gives one undo stack, one
persistence path and one future path to live collaboration. See
[ADR 0002](../adr/0002-crdt-documents-with-yjs.md).

### 3.2 Every file has exactly one writer and only ever grows

A replica persists the updates it produces by appending them to **its own** segment files. It never
writes a file that another replica writes. Consequences:

- A file-sync service never sees two versions of one file, so it never creates conflict copies.
- A segment is capped (128 KiB by default) and then sealed forever. A save re-uploads at most one
  small active segment, however large the notebook is. Sealed segments and assets are immutable and
  upload exactly once.
- Our own network sync is a trivial set reconciliation: "which files, and how many bytes of each,
  does the other side lack?"

See [ADR 0003](../adr/0003-single-writer-append-only-segments.md) and
[02-storage-format.md](02-storage-format.md).

### 3.3 A page is a freeform canvas, with text in Markdown containers

Ink can go anywhere. Text lives in positioned text blocks that render Markdown, math and Typst.
Clicking empty paper and typing creates a text block there, as in OneNote; a new page starts with
one, so someone who only types gets a plain document. Layering is fixed: paper, images,
highlighter ink, text, pen ink — so a highlighter sits _under_ text and a pen writes _over_ it. See
[ADR 0004](../adr/0004-freeform-canvas-page-model.md).

## 4. System context

```mermaid
flowchart LR
  user([Person with pen, touch, keyboard])
  subgraph device [One device]
    app[Inkleaf web app<br/>PWA in a browser or native shell]
    local[(Notebook folder<br/>IndexedDB or a real directory)]
  end
  filesync[[File-sync service<br/>Dropbox / iCloud / OneDrive / Syncthing]]
  server[[Inkleaf sync server<br/>optional, self-hosted]]
  other[Other replicas]

  user --> app
  app <--> local
  local <-. real directory only .-> filesync
  app <-. optional .-> server
  filesync <--> other
  server <--> other
```

A notebook reaches other devices one of two ways, and the format is the same for both:

1. **Folder sync.** On desktop Chromium the notebook is a real directory chosen by the user (File
   System Access API). Put it inside a synced folder and the provider does the rest.
2. **Inkleaf sync.** Where the browser cannot open a real directory (iPadOS Safari), the notebook
   lives in IndexedDB and the app reconciles its file set with a small HTTP server.

## 5. Containers and layering

```mermaid
flowchart TB
  subgraph apps
    web["apps/web — React PWA<br/>shell, page view, editors, services"]
    srv["apps/sync-server — Node HTTP file store"]
  end
  subgraph packages
    ink["@inkleaf/ink<br/>pen input, geometry, rendering, tools"]
    md["@inkleaf/markdown<br/>Markdown, KaTeX, Typst rendering"]
    sync["@inkleaf/sync<br/>file-set reconciliation engine"]
    storage["@inkleaf/storage<br/>segment logs, file-system adapters, assets"]
    core["@inkleaf/core<br/>domain model: ids, strokes, page and index documents"]
  end
  web --> ink & md & sync & storage & core
  srv --> sync & storage
  ink --> core
  sync --> storage
  storage --> core
```

Rules, enforced by ESLint `no-restricted-imports` and TypeScript project references:

- **Dependencies point down only.** `core` imports nothing from the workspace. `markdown` is a
  leaf with no workspace dependencies.
- **Only `core` knows Yjs.** `storage` and `sync` move opaque bytes; `ink` works on plain stroke
  data. Replacing the CRDT touches one package.
- **Only `apps/web` knows React.** Every package is framework-free and headless-testable.
- **Ports and adapters at every I/O edge.** `NotebookFileSystem` (where bytes live), `RemoteStore`
  (where they sync to), `InkSurface`/`StrokeSink` (how ink meets the document), `TypstCompiler`
  (how Typst gets compiled). Each has an in-memory adapter used by tests.

| Package             | Owns                                                                                                 | Must not know about            |
| ------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------ |
| `@inkleaf/core`     | Ids, geometry primitives, stroke data and codec, `PageDocument`, `NotebookIndex`                     | Files, network, DOM, React     |
| `@inkleaf/storage`  | Segment format, `DocumentLog`, `NotebookFileSystem` port and adapters, `AssetStore`, notebook layout | Yjs, what an update means      |
| `@inkleaf/sync`     | `SyncEngine`, `RemoteStore` port and adapters                                                        | Yjs, the DOM, how a page looks |
| `@inkleaf/ink`      | Pointer pipeline, stroke geometry, spatial index, canvas renderer, tools, shape recognition          | Storage, sync, React, Yjs      |
| `@inkleaf/markdown` | Markdown → HTML, math and Typst rendering                                                            | Everything else                |
| `apps/web`          | Sessions, UI, wiring adapters to ports                                                               | —                              |

## 6. Runtime view

### 6.1 Drawing a stroke

```mermaid
sequenceDiagram
  participant Pen as Pointer events
  participant Tool as PenTool (ink)
  participant Live as LiveStrokeLayer (ink)
  participant Page as PageDocument (core)
  participant Scene as InkScene + renderer (ink)
  participant Log as DocumentLog (storage)

  Pen->>Tool: pointerdown / pointermove (coalesced + predicted)
  Tool->>Live: append samples, draw only the new segment
  Pen->>Tool: pointerup
  Tool->>Page: addStroke(style, samples)   (one transaction)
  Page-->>Scene: change event {added: [id]}
  Scene->>Scene: index stroke, repaint dirty rect
  Page-->>Log: local update bytes
  Log->>Log: buffer, flush ≤ 400 ms later as one framed record
```

The wet stroke never waits on the document, the index or the disk: it is drawn straight from input
on its own canvas. Committing is a single CRDT transaction after pen-up.

### 6.2 Opening a page and picking up changes from elsewhere

```mermaid
sequenceDiagram
  participant UI as PageView
  participant Sess as PageSession (web)
  participant Log as DocumentLog (storage)
  participant FS as NotebookFileSystem
  participant Page as PageDocument (core)

  UI->>Sess: open(pageId)
  Sess->>Log: readAll()
  Log->>FS: list + read every segment of every replica
  Log-->>Sess: updates (any order)
  Sess->>Page: applyUpdates(updates, 'remote')
  loop every few seconds, on focus, on sync completion
    Sess->>Log: readNew()
    Log->>FS: list; read only bytes past each known offset
    Log-->>Sess: new updates
    Sess->>Page: applyUpdates(...)
    Page-->>UI: change event → repaint
  end
```

### 6.3 Syncing with a server

```mermaid
sequenceDiagram
  participant Eng as SyncEngine
  participant FS as NotebookFileSystem (local)
  participant Rem as RemoteStore

  Eng->>FS: list all files (path, size)
  Eng->>Rem: list all files (path, size)
  Eng->>Eng: plan = diff by path and length
  Eng->>Rem: append(path, offset, tail bytes)   (files this replica owns)
  Eng->>Rem: read(path, from offset)            (files other replicas own)
  Eng->>FS: append(path, tail bytes)
  Note over Eng: assets: copy whole, once, whichever side lacks them
```

The plan is computed from lengths alone, so a sync that has nothing to do costs two listings.

## 7. Cross-cutting concerns

**Performance budgets.** Pen-to-ink latency: no added frame beyond the browser's own (live stroke
is drawn in the input handler's animation frame, using predicted points). Pan/zoom at 60 fps with
10 000 strokes on a page (spatial index culling plus cached paths). Opening a typical page
(1 000 strokes) under 100 ms after bytes are read.

**Durability.** Updates are buffered at most 400 ms and flushed on `visibilitychange`/`pagehide`.
Every record carries a CRC; a torn tail is ignored, never fatal. Compaction writes the replacement
before deleting what it replaces.

**Concurrency on one device.** Two tabs must not act as the same replica. A Web Locks lease makes
one tab the writer; others open read-only until they take the lease.

**Security.** Markdown is rendered with raw HTML disabled; KaTeX runs with `trust: false`; Typst
runs in WASM with no file or network access; rendered SVG is inserted as an image, not inline
markup. The sync server authenticates with a bearer token and confines paths to the notebook root.
End-to-end encryption is a planned layer over segments (records are opaque bytes already).

**Schema evolution.** `inkleaf.json` carries a `formatVersion`; documents carry a `schemaVersion`.
Readers ignore unknown element kinds and unknown keys, and preserve them on write (Yjs keeps what a
reader does not touch). Unknown record types in a segment are skipped by length.

**Accessibility.** Every pen action has a keyboard or mouse path; text blocks are real text in the
DOM; toolbars are labelled buttons.

## 8. What "better than OneNote" means here

Concrete, checkable claims — the bar for the review rounds:

1. Sync cost is proportional to the change, never to the notebook or section size.
2. Offline edits on two devices to the same page always merge; no "conflict page".
3. Math is typed as LaTeX or Typst and typeset live; OneNote has neither.
4. Text is plain Markdown that exports losslessly.
5. Ink keeps full pressure data, erases precisely (partial stroke erase), snaps to shapes on hold,
   and one undo stack covers ink and text together.
6. The data format is open, documented and readable with a few hundred lines of code.
