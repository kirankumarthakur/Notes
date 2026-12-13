# High-level design

Inkleaf is a local-first notebook: Markdown with LaTeX and Typst, on a freeform page where a pen is
a first-class input device, stored in a format that any dumb file-sync service can replicate
without conflicts and without re-uploading data that did not change.

This document fixes the system's shape. The byte-level format is in
[02-storage-format.md](02-storage-format.md), the module-level design in
[03-low-level-design.md](03-low-level-design.md), and the pen pipeline in
[04-ink-engine.md](04-ink-engine.md). Decisions and their alternatives are recorded in
[../adr](../adr). The design was reviewed by three independent critics before implementation;
their accepted findings are folded into these documents.

## 1. Goals

| #   | Goal                                                                                                                                                   | What it rules in or out                                                                      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| G1  | **Pen is first class.** Writing must feel like a pen on paper: low latency, pressure, palm rejection, precise erasing, lasso, shapes.                  | A purpose-built ink engine; no retrofitted drawing widget.                                   |
| G2  | **Markdown, LaTeX and Typst are first class.** Text is Markdown that formats itself as you type; math is typeset next to its source while you edit it. | A real text editor (CodeMirror) with live preview, and real typesetters (KaTeX, Typst WASM). |
| G3  | **Cheap to sync.** Editing a 1 GB notebook uploads kilobytes. Works with Dropbox, iCloud Drive, OneDrive, Syncthing, or a tiny self-hosted server.     | No monolithic notebook file. No file that two writers both write.                            |
| G4  | **Never lose or fork work.** Two devices editing the same page offline converge to the same result with both people's work intact.                     | A CRDT document model; no last-writer-wins on whole pages.                                   |
| G5  | **Local first.** Everything works offline, with no account.                                                                                            | All state lives in the notebook folder; the network is optional.                             |
| G6  | **PC first, one codebase.** The reference device is a PC with keyboard, mouse and a pen; the same code also runs in a browser and on tablets.          | Web platform in a desktop shell ([ADR 0008](../adr/0008-desktop-first.md)).                  |

G4 has one stated exception: when one device deletes an element (or a page) while another edits
it, the deletion wins. Deleted pages go through a trash first; deleted elements are one undo away
on the device that deleted them.

Non-goals for version 1: real-time multi-user cursors (the format allows it; no transport is
built), handwriting recognition (the `InkRecognizer` port is defined; no engine is bundled), page
version history (garbage collection and compaction discard it by design), end-to-end encryption
(the manifest reserves the field), and a native shell.

## 2. Vocabulary

These words mean exactly one thing everywhere: code, docs and UI.

| Term                | Meaning                                                                                                                                                     |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Notebook**        | The unit a user opens and syncs. On disk it is one folder.                                                                                                  |
| **Section**         | A folder-like grouping inside a notebook. Sections nest.                                                                                                    |
| **Page**            | A freeform, endlessly extensible canvas inside a section.                                                                                                   |
| **Element**         | Anything placed on a page: a **stroke**, a **text block** or an **image**.                                                                                  |
| **Stroke**          | One pen-down-to-pen-up trace: samples, a brush and a layer.                                                                                                 |
| **Brush**           | The rule that turns a stroke's samples into a shape (`pen/1`, `highlighter/1`).                                                                             |
| **Cut**             | An erased interval of a stroke, stored on the stroke; erasing never rewrites samples.                                                                       |
| **Text block**      | A positioned Markdown container (like a OneNote note container).                                                                                            |
| **Asset**           | An immutable binary blob (image, PDF) addressed by its SHA-256.                                                                                             |
| **Replica**         | One installation of Inkleaf (a browser profile on a device).                                                                                                |
| **Document**        | A CRDT state that syncs as a unit: each page is one, the notebook index is one.                                                                             |
| **Update**          | An opaque, idempotent, commutative change to a document.                                                                                                    |
| **Segment**         | One append-only file of updates. A **log segment** is written by one session; a **snapshot segment** is a compaction result that supersedes older segments. |
| **Document log**    | All segments of one document, from all replicas.                                                                                                            |
| **Replica journal** | A replica's private record of the segments it created; kept outside the notebook.                                                                           |

## 3. The three decisions everything else follows from

### 3.1 A page is a CRDT document; a notebook is a set of them

Each page is an independent Yjs document holding its elements. The notebook's structure (section
tree, page titles, ordering, trash) is one more Yjs document, the **notebook index**. Because every
change is a commutative, idempotent update, _merging is just reading everybody's updates_ — in any
order, any number of times. There is no merge step, no conflict dialog, no "conflicted copy".

Yjs is used rather than a hand-rolled log because text needs a real sequence CRDT, and using the
same substrate for strokes and structure gives one undo stack, one persistence path and one future
path to live collaboration. See [ADR 0002](../adr/0002-crdt-documents-with-yjs.md).

### 3.2 Every file has a unique path, one writer, and only ever grows

A session persists the updates it produces by appending them to segment files it created itself,
whose names contain a random nonce. Nobody else ever writes those files. Consequences:

- For any path, every store holds a prefix of the same bytes. A file-sync service never sees two
  versions of one file, so it never creates conflict copies — even if a folder is restored from a
  backup or a browser profile is cloned.
- A segment is capped (about 128 KiB) and then sealed. A save re-uploads at most one small active
  segment, however large the notebook is. Sealed segments and assets upload exactly once.
- Our own network sync is a symmetric set reconciliation: "which files, and how many bytes of
  each, does the other side lack?"
- Old segments are replaced by compaction only through a snapshot that names what it supersedes,
  so nothing is ever removed before its replacement has arrived.

See [ADR 0003](../adr/0003-single-writer-append-only-segments.md) and
[02-storage-format.md](02-storage-format.md).

### 3.3 A page is a freeform canvas, with text in Markdown containers

Ink can go anywhere. Text lives in positioned text blocks that render Markdown, math and Typst.
Clicking empty paper and typing creates a text block there, as in OneNote; an empty page invites
typing at the top-left margin, so someone who only types gets a plain document. Layering is fixed:
paper, images, under-text ink (highlighter), text, over-text ink (pen) — so a highlighter sits
_under_ text and a pen writes _over_ it. See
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
   lives in IndexedDB and the app reconciles its file set with a small HTTP server. A second
   device joins with the server URL, notebook id and access token.

## 5. Containers and layering

```mermaid
flowchart TB
  subgraph apps
    web["apps/web — React PWA<br/>shell, page view, sessions, wiring"]
    srv["apps/sync-server — Node HTTP file store"]
  end
  subgraph packages
    editor["@inkleaf/editor<br/>live-preview Markdown editor"]
    ink["@inkleaf/ink<br/>pen input, geometry, rendering, tools"]
    md["@inkleaf/markdown<br/>math scanning, KaTeX, Typst, HTML export"]
    sync["@inkleaf/sync<br/>file-set reconciliation engine"]
    storage["@inkleaf/storage<br/>segment logs, file-system adapters, assets"]
    core["@inkleaf/core<br/>domain model: ids, strokes, page and index documents"]
  end
  web --> editor & ink & md & sync & storage & core
  srv --> sync & storage
  editor --> core & md
  ink --> core
  sync --> storage
  storage --> core
```

Rules, enforced by ESLint `no-restricted-imports` and TypeScript project references:

- **Dependencies point down only.** `core` imports nothing from the workspace. `markdown` is a
  leaf with no workspace dependencies.
- **Yjs is confined to `core` and the editor binding.** `storage` and `sync` move opaque bytes;
  `ink` works on plain stroke data through `PageReader`/`PageEditor`; `apps/web` never imports
  Yjs. The one place the CRDT shows through is `@inkleaf/core/yjs-binding`, imported only by
  `@inkleaf/editor`.
- **Only `apps/web` knows React.** Every package is framework-free and headless-testable.
- **Ports and adapters at every I/O edge**, each with an in-memory adapter used by tests:

| Port                 | Defined in | Role                                                                                  | Adapters                                       |
| -------------------- | ---------- | ------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `NotebookFileSystem` | storage    | where notebook bytes live                                                             | memory, IndexedDB, directory handle, Node `fs` |
| `ReplicaJournal`     | storage    | the replica's private record of its segments                                          | memory, IndexedDB                              |
| `RemoteStore`        | sync       | the far side of a sync                                                                | memory, HTTP                                   |
| `SurfaceHost`        | ink        | what the ink engine asks of the page UI (hit target kind, element bounds, paper taps) | the app's `PageView`; a fake in tests          |
| `TypstCompiler`      | markdown   | compiling Typst                                                                       | WASM, fake                                     |
| `InkRecognizer`      | ink        | handwriting to text or math                                                           | none bundled                                   |

| Package             | Owns                                                                                                                             | Must not know about        |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| `@inkleaf/core`     | Ids, geometry primitives, stroke data and codec, brushes' data model, `PageDocument`, `NotebookIndex`, Markdown export of a page | Files, network, DOM, React |
| `@inkleaf/storage`  | Segment format, `DocumentLog`, file-system port and adapters, journal, `AssetStore`, notebook layout, archive export             | Yjs, what an update means  |
| `@inkleaf/sync`     | `SyncEngine`, `planSync`, `RemoteStore` port and adapters, wire protocol types                                                   | Yjs, the DOM               |
| `@inkleaf/ink`      | Pointer arbitration, stroke geometry, spatial index, canvas renderers, tools, shape recognition                                  | Storage, sync, React, Yjs  |
| `@inkleaf/markdown` | Math span scanning, KaTeX typesetting, Typst compile cache, Markdown → HTML for export                                           | Everything else            |
| `@inkleaf/editor`   | The live-preview Markdown editor bound to a text block                                                                           | Storage, sync, ink, React  |
| `apps/web`          | Sessions, UI, wiring adapters to ports                                                                                           | Yjs                        |

## 6. Runtime view

### 6.1 Drawing a stroke

```mermaid
sequenceDiagram
  participant Pen as Pointer events
  participant Arb as PointerArbiter (ink)
  participant Tool as PenTool (ink)
  participant Wet as Wet-ink canvas (ink)
  participant Page as PageDocument (core)
  participant Scene as InkScene + renderer (ink)
  participant Log as DocumentLog (storage)

  Pen->>Arb: pointerdown (pen)
  Arb->>Tool: begin (palm touches cancelled, pointer captured)
  loop each pointermove / pointerrawupdate
    Pen->>Tool: coalesced samples
    Tool->>Wet: paint the new capsules, synchronously in the handler
  end
  Pen->>Tool: pointerup
  Tool->>Page: addStroke(newStroke)   (one transaction, one undo step)
  Page-->>Scene: onChange { added: [id] }
  Scene->>Scene: index stroke, paint it on the committed canvas
  Note over Wet,Scene: wet canvas cleared one frame after the committed paint
  Page-->>Log: onLocalUpdate(bytes)
  Log->>Log: buffer, flush ≤ 400 ms later as one framed record
```

The wet stroke never waits on the document, the index or the disk. The capsules painted while wet
are the same geometry the committed stroke is built from, so nothing changes shape at pen-up.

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
  Log->>FS: list + read every non-superseded segment
  Log-->>Sess: update batches, one per segment
  Sess->>Page: applyUpdateBatches(batches)
  loop every few seconds, on focus, on sync completion
    Sess->>Log: readNew()
    Log->>FS: list; read only files whose size grew, from the known offset
    Log-->>Sess: new update batches
    Sess->>Page: applyUpdateBatches(...)
    Page-->>UI: onChange → repaint
  end
```

### 6.3 Syncing with a server

```mermaid
sequenceDiagram
  participant Eng as SyncEngine
  participant FS as NotebookFileSystem (local)
  participant Rem as RemoteStore

  Eng->>FS: list (path, size)
  Eng->>Rem: list (path, size)
  Eng->>Eng: planSync(local, remote, superseded, deletedPages)
  Eng->>Rem: append(path, offset, tail)       (whatever the remote lacks)
  Eng->>Rem: read(path, range)                (whatever we lack)
  Eng->>FS: append(path, tail, { expectedSize })
  Note over Eng: assets copy whole, verified against their hash
  Eng->>Rem: remove(superseded path)          (only after its snapshot is complete remotely)
```

## 7. Cross-cutting concerns

**Latency.** The wet stroke is painted synchronously inside the pointer handler, from coalesced
samples (and `pointerrawupdate` where the browser has it), with predicted samples drawn as a
provisional tail on a separate overlay. In Chromium the wet canvas is desynchronised when the
browser confirms it; Safari has no such mode, so on iPadOS the budget is the compositor's frame
(8 ms at 120 Hz) plus prediction. Committed layers repaint in one `requestAnimationFrame` pass.

**Performance budgets** (reference devices: an iPad Air M1 and a mid-range 2022 laptop; in CI,
headless Chromium with loose thresholds that catch complexity regressions): pan and zoom at the
display rate with 10 000 strokes; opening a 1 000-stroke page under 100 ms after bytes are read;
opening a page with 16 000 cross-dependent updates under 500 ms.

**Durability.** Updates are buffered at most 400 ms and flushed on `visibilitychange`/`pagehide`.
Every record carries a CRC; a torn tail is ignored, never fatal. The app asks the browser for
persistent storage when a notebook is created, shows a per-notebook save status
(`saved | pending | failed`), warns when a notebook exists only in this browser, and can export
and import a notebook as a single archive.

**Text metrics are part of the format's behaviour.** Ink written over text must line up on every
device, so text blocks use bundled fonts with fixed size and line height in page units, never
system fonts; zoom is a transform, not a font-size change.

**Concurrency on one device.** Two tabs may write the same notebook at once: each writes its own
uniquely named segments and reads the other's like any other replica's. Only compaction takes a
lock.

**Security.** The editor and the HTML export render with raw HTML disabled; KaTeX runs with
`trust: false`; Typst runs in WASM with no file or network access and its SVG output is shown
through `<img>`, never as inline markup; remote images are not loaded unless allowed. The sync
server authenticates with a bearer token and confines paths to the notebook root.

**Schema evolution.** Readers skip unknown element kinds, unknown keys, unknown sample channels and
unknown record types, and render unknown brushes with the default. A change old readers must not
ignore is announced by a `REQUIRES` record; a reader that does not know the feature opens that
document read-only.

**Search.** A per-replica index of page text (titles and text blocks), kept outside the notebook
and rebuilt from the document logs when missing.

**Export.** A page exports to Markdown (text blocks in reading order: top, then left) and prints
with vector ink; a notebook exports to a single archive of its folder.

**Accessibility.** Every pen action has a keyboard or mouse path; text blocks are real text in the
DOM; toolbars are labelled buttons.

## 8. What "better than OneNote" means, and how each claim is checked

| #   | Claim                                                                                                                                                     | Verified by                                                                                                                                                                                                              |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Sync cost is proportional to the change, never to the notebook size.                                                                                      | A byte-budget test: one stroke added to a 10 000-stroke notebook uploads under 2 KiB; an idle sync transfers nothing.                                                                                                    |
| 2   | Offline edits on two devices to the same page always merge.                                                                                               | A seeded multi-replica simulation with fault injection (reordered, duplicated, truncated and resurrected files; crashes mid-compaction; a rolled-back folder) asserting convergence and that no local operation is lost. |
| 3   | Math is typed as LaTeX or Typst and typeset live.                                                                                                         | Browser tests typing both and asserting rendered output next to the source.                                                                                                                                              |
| 4   | Text is plain Markdown and exports as such.                                                                                                               | `pageToMarkdown` round-trip tests.                                                                                                                                                                                       |
| 5   | Ink keeps full pressure data, erases precisely and non-destructively, snaps to shapes on hold; one undo history covers ink and text, one stroke per step. | Unit tests on the geometry and document model; browser tests driving a real pen pointer.                                                                                                                                 |
| 6   | The format is open: readable with this specification, a few hundred lines of code and any Yjs implementation.                                             | A standalone reader script with no workspace imports, run against a checked-in notebook fixture.                                                                                                                         |

WebKit on iPadOS, the Surface Pen and the S Pen cannot be driven in CI; they are covered by a
manual checklist in [04-ink-engine.md](04-ink-engine.md) §11.
