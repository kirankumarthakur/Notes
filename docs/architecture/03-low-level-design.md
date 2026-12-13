# Low-level design

Module-by-module design: what each unit is responsible for, what it exposes, and the invariants it
keeps. The TypeScript contracts in each package's `src/` are the precise form of what is described
here; when the two disagree, fix whichever is wrong in the same change.

Lifecycle convention used throughout: `close()` is asynchronous and flushes; `destroy()` is
synchronous and only releases.

## 1. `@inkleaf/core` — domain model

```
src/
  ids.ts                       branded ids, generation, parsing
  geometry.ts                  Point, Rect, Affine and pure operations
  varint.ts                    LEB128 and zig-zag coding (also used by storage)
  fractional-order.ts          orderBetween(): total, tie-tolerant order keys
  stroke/
    stroke.ts                  StrokeStyle, StrokeSamples, Stroke, CutInterval, format constants
    stroke-codec.ts            encodeStrokeSamples / decodeStrokeSamples (format §4.3)
    stroke-samples.ts          StrokeSamplesBuilder, sampleAt(parameter), samplesBounds
    cuts.ts                    normalizeCuts, visibleIntervals, isFullyCut (format §4.5)
  replication/
    replicated-document.ts     ReplicatedDocument, ChangeOrigin
    yjs-replication.ts         shared Yjs plumbing: origins, batched apply, authored-state encoding
  page/
    page-document.ts           PageReader, PageEditor, PageHistory, PageDocument; element snapshots
    yjs-page-document.ts       createPageDocument(): the Yjs-backed implementation
    page-markdown.ts           pageToMarkdown(): text blocks in reading order
    page-text.ts               extractPageText(): plain text for the search index
  notebook/
    notebook-index.ts          NotebookIndex interface, tree read model
    yjs-notebook-index.ts      createNotebookIndex(): the Yjs-backed implementation
    tree-repair.ts             pure function: raw nodes → repaired NotebookTree
  yjs-binding.ts               separate entry point `@inkleaf/core/yjs-binding` (editor only)
```

### 1.1 Yjs plumbing (`yjs-replication.ts`)

One Yjs `Doc` per document, `gc: true`. Transaction origins:

| Origin                          | Used for                         | Persisted | Tracked by undo                    |
| ------------------------------- | -------------------------------- | --------- | ---------------------------------- |
| `LOCAL_ORIGIN`                  | API mutations                    | yes       | yes                                |
| `REMOTE_ORIGIN`                 | `applyUpdateBatches`             | no        | no                                 |
| the `UndoManager` instance      | undo/redo (Yjs sets this itself) | yes       | —                                  |
| the editor binding's own origin | typing                           | yes       | yes (the binding registers itself) |

`onLocalUpdate` listens to the doc's `updateV2` event and forwards every update whose transaction
origin is not `REMOTE_ORIGIN`.

**`applyUpdateBatches(batches)`** — each batch is the updates of one segment, in file order.
Applying raw updates one at a time is quadratic when an update arrives before what it depends on
(measured: 86 s for 16 000 cross-dependent updates). So each batch is first folded with
`mergeUpdatesV2` in chunks of at most 64 (repeatedly, until one blob remains), then all blobs are
applied inside a single `REMOTE_ORIGIN` transaction so observers fire once. The same measurement
then takes 270 ms.

**`encodeStateAuthoredIn(updates)`** — compaction's encoder. It reads the client ids that authored
structs in `updates` (`parseUpdateMetaV2`), builds a state vector that claims everything from every
_other_ client and nothing from those, and returns `encodeStateAsUpdateV2(doc, thatVector)`: all
structs of those authors (deleted ones as tombstones) plus the full delete set.
**`hasPendingUpdates`** is true while the doc holds updates waiting for dependencies.
**`isEquivalentTo(updates)`** builds a scratch doc from `updates` and compares state vector and
delete set with the live doc. All three were validated against Yjs 13.6 over randomised
three-replica histories before being adopted.

### 1.2 `YjsPageDocument`

State: the `Doc`; `elements: Y.Map<Y.Map>`; `meta: Y.Map`; one `Y.UndoManager` over both with
`trackedOrigins = {LOCAL_ORIGIN}`, `captureTimeout = 500` ms and `ignoreRemoteMapChanges: true`; a
snapshot cache `Map<ElementId, PageElement>`; a paint-order cache invalidated on any
add/remove/order change.

- **One mutation, one undo step.** Every `PageEditor` method, and `transact`, calls
  `undoManager.stopCapturing()` immediately before and after its transaction. Only consecutive
  keystrokes from the editor binding merge by `captureTimeout`. Ten strokes drawn 150 ms apart
  need ten undos; a stroke never merges with typing.
- **Snapshots are immutable, cached and stable.** `getElement` returns the cached snapshot until
  the element changes; `listElements()` returns the same array until the next change (so it is
  safe for `useSyncExternalStore`). Decoded `StrokeSamples` are cached separately by element id
  and survive changes to `transform`, style and cuts, so moving 500 strokes decodes nothing.
- **Change events.** A single `observeDeep` on `elements` classifies each transaction into
  `added` / `updated` / `removed` / `textEdited`; an id added and removed in the same transaction
  is reported in neither. An undo that re-creates a deleted element reports it as `added`; its
  text body is a new object, so views re-bind on `added`.
- **Validation at the boundary.** Reading tolerates anything a peer could have written: an element
  with a missing or ill-typed key, or an unknown `kind`, is skipped and left untouched in the
  CRDT. Writing validates arguments and throws `RangeError` on programmer error.
- **`order` assignment.** New elements get a key after the current maximum of their layer, with a
  short random suffix so two replicas appending offline rarely tie. `orderBetween(previous, next)`
  is total: given tied or inverted neighbours it generates a key after the tied run instead of
  throwing. `bringToFront`/`sendToBack` act within each element's own layer.
- **`transformElements`.** Strokes: `transform = compose(given, existing ?? identity)`. Images:
  the frame's centre is mapped and its size scaled by `affineScaleFactor`. Text blocks: the
  frame's top-left is translated by how the transform moves it; width is unchanged.
- **`eraseStrokeIntervals(id, intervals)`** adds cut entries; when the union of cuts covers the
  whole stroke, the stroke is removed in the same transaction.
- **`undo()`** returns whether anything changed (`applied | nothing-to-undo`), so the UI can say
  when a step was skipped because a remote change superseded it.

### 1.3 `YjsNotebookIndex` and `tree-repair.ts`

`repairTree(nodes): NotebookTree` is pure and total — any input yields a tree:

1. Drop nodes with invalid `kind`; hide tombstoned nodes (`deletedAt`); default missing `title` to
   `''` and missing `order` to `'a0'`.
2. Reparent to the root every node whose `parent` is absent, missing, tombstoned, or a page.
3. Break cycles: the member with the smallest id is reparented to the root.
4. Group by parent, sort siblings by `(order, id)`.
5. A node is _in the trash_ if it or any ancestor has `trashedAt`. `roots` holds the non-trashed
   forest; `trash` lists the topmost trashed node of each trashed subtree, newest first.

`deleteNodePermanently` is allowed only on trashed nodes and writes tombstones (format §4.2).
`listDeletedPageIds()` feeds the storage purge and the sync plan. `moveNode` rejects a move into
the node's own subtree; concurrent moves can still create a cycle, which step 3 handles.

### 1.4 `pageToMarkdown` and `extractPageText`

Pure functions over `PageReader`. Reading order is by text-block frame: top first, then left, with
blocks whose tops are within one line height treated as the same row. Images referenced by blocks
are emitted as `asset:` links. Strokes are not part of Markdown export.

## 2. `@inkleaf/storage` — bytes on disk

```
src/
  file-system/
    notebook-file-system.ts        the port, path validation, NotebookStorageError
    memory-file-system.ts          Map-backed; tests and ephemeral notebooks
    indexed-db-file-system.ts      default in browsers (works on iPadOS)
    directory-file-system.ts       File System Access API: a real, syncable folder
    node-file-system.ts            Node `fs/promises`: the sync server and tooling
    file-system-contract.ts        one behavioural suite, run against every adapter
  journal/
    replica-journal.ts             the port
    memory-replica-journal.ts, indexed-db-replica-journal.ts
  log/
    crc32c.ts                      table-driven CRC-32C
    segment-codec.ts               header and record framing, tolerant resumable decoder
    supersession.ts                which segments are superseded by which complete snapshots
    document-log.ts                DocumentLog: read, tail, append, seal, compact, prune
  layout.ts                        path conventions
  notebook-manifest.ts             read/create `inkleaf.json`
  asset-store.ts                   content-addressed put/get with SHA-256 verification
  page-purge.ts                    delete the directories of tombstoned pages
  notebook-archive.ts              export/import a notebook as one archive file
```

### 2.1 The file-system port

```ts
interface NotebookFileSystem {
  list(prefix: string): Promise<FileEntry[]>;
  read(path: string, range?: { offset?: number; length?: number }): Promise<Uint8Array | null>;
  append(path: string, bytes: Uint8Array, options?: { expectedSize?: number }): Promise<number>;
  writeAtomic(path: string, bytes: Uint8Array): Promise<void>;
  remove(path: string): Promise<void>;
}
```

`append` with `expectedSize` is compare-and-append: it rejects with `SizeMismatchError` (carrying
the actual size) unless the file is exactly that long. The sync engine always passes it, so a
retried download can never append the same tail twice. Failures surface as
`NotebookStorageError` with a `reason` of `quota-exceeded`, `permission-required`, `not-found` or
`unavailable`; adapters map platform errors (`DOMException` names, `errno`) to those.

| Adapter          | `append`                                                                                                                                                                                | `writeAtomic`                                                                       | Notes                                                      |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Memory           | concatenate                                                                                                                                                                             | replace                                                                             | Reference implementation of the contract.                  |
| IndexedDB        | Stores `files` (`path → { size, chunkCount }`) and `chunks` (`[path, index] → bytes`). Append adds a chunk in one readwrite transaction; a range read touches only the chunks it spans. | Replace all chunks in one transaction.                                              | Appends cost O(appended bytes). One database per notebook. |
| Directory handle | `createWritable({ keepExistingData: true })`, seek to end, write, close.                                                                                                                | Write `name.tmp`, then `move` over the target where supported, else write in place. | A lost permission maps to `permission-required`.           |
| Node             | `open` + `write` + `datasync`                                                                                                                                                           | write temp, `rename`                                                                | Rejects paths that escape the root after resolution.       |

Every adapter serialises operations per path, hides `*.tmp` and dot-files from `list`, and passes
the shared contract suite.

### 2.2 `segment-codec.ts`

`encodeSegmentHeader()`, `encodeRecord(type, payload)`, and a resumable, non-throwing
`decodeSegment(bytes, state) → { records, state }` where `state` carries the consumed offset,
whether a `SEAL` was seen, any `REQUIRES` features, and the torn-tail or corruption position.

### 2.3 `ReplicaJournal`

The replica's private, local record (format §8): its `replicaId` for a notebook and, per segment
it created, `{ path, createdAt, isClosed, supersededAt? }`. `DocumentLog` records a segment in the
journal _before_ creating the file, so a crash can leave a journal entry without a file (harmless)
but never a file the journal does not know. Segments from earlier sessions are closed on open.

### 2.4 `DocumentLog`

One instance per open document. Constructed with a `NotebookFileSystem`, a `ReplicaJournal`, the
document's directory and options (`segmentTargetBytes`, `flushDelayMs`, `now`).

```ts
class DocumentLog {
  readAll(): Promise<UpdateBatch[]>; // one batch per non-superseded segment, ordered by (replicaId, number)
  readNew(): Promise<UpdateBatch[]>; // only bytes past the offsets already consumed
  append(update: Uint8Array): void; // buffers; schedules a flush
  flush(): Promise<void>; // writes buffered updates as one record; seals when over target
  compact(document: CompactableDocument): Promise<CompactionResult>;
  pruneSuperseded(): Promise<string[]>; // deletes own superseded segments past the grace period
  readonly status: LogStatus; // saved | pending | failed, with onStatusChange
  readonly isReadOnly: boolean; // an unknown REQUIRES feature or header version was seen
  close(): Promise<void>; // flush, seal, stop timers
}
```

Invariants:

- **Reader state** is `path → { consumedOffset, isSealed, decoderState }`. `readNew` lists the
  directory and reads only files that are new or whose listed size exceeds `consumedOffset`.
- **Supersession** is recomputed on every read: the `SUPERSEDES` records of complete snapshots
  decide which segments are skipped. A snapshot that is not yet complete supersedes nothing.
- **Writer state** is the active segment's path and size. The first write of a session creates a
  new segment (journal first, then file with header). The log never appends to a file from an
  earlier session, so a torn tail left by a crash is never followed by valid records.
- **Flush is serialised**; `append` during a flush lands in the next one. A failed flush keeps the
  buffer, sets `status` to `failed` with the `NotebookStorageError`, and retries with capped
  back-off; nothing is dropped while the page stays open.
- **`compact`** follows format §5 exactly: flush and seal; pick this replica's closed, clean
  segments from the journal; refuse if `document.hasPendingUpdates`; ask the document for
  `encodeStateAuthoredIn(their updates)`; verify with `document.isEquivalentTo(replacement + all
other updates)`; write the snapshot (journal first); mark the superseded entries in the journal.
  It deletes nothing. `pruneSuperseded` deletes later, after the grace period.

The log knows nothing about Yjs: `CompactableDocument` is the three methods named above.

### 2.5 `AssetStore`, `page-purge`, `notebook-archive`

`AssetStore.put(bytes, mime) → AssetHash` hashes with `crypto.subtle`, and writes
`assets/aa/hash` atomically if absent. `get(hash)` returns the bytes only if they hash to the
name. `purgeDeletedPages(fileSystem, deletedPageIds)` removes those page directories.
`exportNotebookArchive` / `importNotebookArchive` pack and unpack the folder as a single zip — the
backup path for a notebook that exists only in one browser.

## 3. `@inkleaf/sync` — file-set reconciliation

```
src/
  remote-store.ts              the port and its errors
  memory-remote-store.ts       in-process adapter for tests
  http-remote-store.ts         adapter for apps/sync-server
  protocol.ts                  wire types shared with the server
  sync-plan.ts                 pure: planSync(input) → SyncStep[]
  sync-engine.ts               executes plans, reports progress
  simulation.test.ts           multi-replica convergence under injected faults
```

`planSync` is a pure function and holds all the policy (format §7). It needs no notion of who
owns a file:

| Local                                                 | Remote             | Step                                              |
| ----------------------------------------------------- | ------------------ | ------------------------------------------------- |
| segment longer, or only local                         | shorter or missing | `upload(path, fromOffset)`                        |
| segment shorter or missing                            | longer             | `download(path, fromOffset)`                      |
| asset or manifest only on one side                    | —                  | `copyWhole` in that direction                     |
| superseded, and that side holds the complete snapshot |                    | `removeLocal` / `removeRemote`; never transferred |
| under a tombstoned page's directory                   |                    | `removeLocal` / `removeRemote`; never transferred |
| equal sizes                                           |                    | nothing                                           |

`SyncEngine.syncOnce({ deletedPageIds })` lists both sides, reads the `SUPERSEDES` prefix of any
snapshot it has not seen (cached), plans, then runs steps in this order: downloads, uploads of
snapshots, other uploads, asset copies, removals. Transfers are chunked (1 MiB range reads) with
bounded concurrency (4). Every local append passes `expectedSize`; every remote append passes its
offset; on a mismatch the path is re-planned from the reported size. Assets are downloaded to a
`.tmp` name, verified against their hash, then published atomically; the server verifies uploaded
assets the same way. The report lists transferred bytes and the directories that changed, so open
pages know to `readNew()`.

The app runs a sync after each flush (debounced 2 s), on window focus, when coming online, and on
a 30 s timer with exponential back-off after failures. Two tabs syncing at once are safe: every
append on both sides is offset-checked.

### 3.1 `apps/sync-server`

A small Node HTTP server over `NodeFileSystem`, one directory per notebook:

```
PUT    /v1/notebooks/:notebookId                        create (idempotent)
GET    /v1/notebooks/:notebookId/files                  → [{ path, size }]
GET    /v1/notebooks/:notebookId/files/<path>           bytes; honours Range (404 if missing)
POST   /v1/notebooks/:notebookId/files/<path>?offset=N  append at N; 409 { size } on mismatch
PUT    /v1/notebooks/:notebookId/files/<path>           whole-file write (assets, manifest); verifies asset hashes
DELETE /v1/notebooks/:notebookId/files/<path>
```

`Authorization: Bearer <token>` on every request, compared in constant time; CORS for the
configured origin; paths validated with `assertValidPath`; request bodies capped. Appends are
serialised per path, and the server never truncates. It cannot show notebook names: they live in
the index document, which it does not interpret.

## 4. `@inkleaf/ink` — see [04-ink-engine.md](04-ink-engine.md)

## 5. `@inkleaf/markdown` — typesetting

```
src/
  math/math-scanner.ts         scanMathSpans(source): inline and display math spans
  math/latex-typesetter.ts     typesetLatex(source, { displayMode, macros }) → HTML (KaTeX)
  typst/typst-compiler.ts      the TypstCompiler port, TypstFragment, TypstResult
  typst/typst-cache.ts         memoising wrapper keyed on every input
  typst/wasm-typst-compiler.ts adapter over @myriaddreamin/typst.ts (lazy)
  html/markdown-html-renderer.ts   markdown-it based Markdown → HTML, for export and print
  html/highlight.ts            highlight.js with a curated language subset
```

The editor and the HTML export share the same math scanner and typesetters, so a formula looks the
same in both. KaTeX is synchronous (`throwOnError: false`, `trust: false`). Typst is asynchronous:
`compile(fragments, { textColor, fontSizePx, preamble })` returns, per fragment, an SVG plus its
size and baseline in em — so inline Typst math can sit on the text baseline — or the compiler's
diagnostics. The HTML renderer takes `resolveAssetUrl`, `resolvePageLink` and `allowRemoteImages`.

## 6. `@inkleaf/editor` — live-preview Markdown

```
src/
  markdown-editor.ts           createMarkdownEditor({ parent, text, … }) → MarkdownEditor
  markdown-language.ts         lezer-markdown with math (`$…$`, `$$…$$`) and task-list nodes
  live-preview/
    live-preview.ts            the decoration set: which syntax hides, which nodes become widgets
    inline-marks.ts            emphasis, strong, code, strikethrough, links: marks hidden off-cursor
    block-styles.ts            headings, quotes, lists, rules, code blocks: line decorations
    math-widgets.ts            KaTeX and Typst widgets; source shown while the cursor is inside
    task-widgets.ts, image-widgets.ts
  editor-theme.ts              fixed metrics in page units; colours from CSS variables
  commands.ts                  bold/italic/link/heading toggles, list continuation, tab indent
  collaboration.ts             binds CodeMirror to the block's Y.Text and the page's undo history
```

One CodeMirror 6 view renders a text block **both** when it is being edited and when it is not —
there is no separate "rendered" mode, so focusing a block changes no geometry and ink written over
text stays aligned (see [ADR 0006](../adr/0006-live-preview-editor.md)). Syntax marks are hidden
except in the node under the cursor; math renders as a widget, with its source shown and a live
preview beside it while the cursor is inside. Unfocused editors are read-only and inert.

The editor is the only code outside `core` that touches Yjs, through
`@inkleaf/core/yjs-binding`. It joins the page's single undo history, and commits an undo step on
caret jumps and blur.

## 7. `apps/web`

```
src/
  main.tsx, app.tsx
  design/                      tokens.css, base.css, fonts.css (bundled text fonts)
  platform/                    runtime choices: file system adapter, storage persistence, share/install
  session/
    notebook-registry.ts       the notebooks this device knows, and where each lives
    notebook-session.ts        an open notebook: manifest, journal, index document + log, sync
    page-session.ts            an open page: PageDocument + DocumentLog + poller
    save-status.ts             aggregate of every open log's status
    search-index.ts            derived page-text index (rebuildable cache)
  state/                       small observable stores; React reads them with useSyncExternalStore
  shell/                       AppShell, Sidebar (tree, trash, recovered pages), top bar,
                               command palette, dialogs (new/open/join notebook, settings, export)
  page/
    page-view.tsx              the surface and its layers; implements SurfaceHost
    text-block-view.tsx        positions one MarkdownEditor; reports its measured bounds
    image-view.tsx
    toolbar/                   tools, pen presets, colours, widths, selection actions
  sync/                        sync settings and status over SyncEngine
e2e/                           Playwright specs, including trusted pen input
```

- **Startup.** The registry lists known notebooks. With none, a first-run screen offers: create a
  notebook in this browser, open or create one in a folder (where the browser supports it), join
  one from a sync server, or import an archive. A folder notebook whose permission has lapsed
  shows a "Reconnect folder" button, because re-granting needs a user gesture.
- **Storage safety.** Creating a notebook calls `navigator.storage.persist()` and records the
  answer. A notebook stored only in this browser, with no sync configured, shows a standing
  "only copy is in this browser" notice with _Export_ and _Set up sync_ actions.
- **Sessions are plain classes** with explicit `close()`. `PageSession` wires
  `page.onLocalUpdate → log.append`, polls `log.readNew()` every 3 s and on focus, flushes on
  `visibilitychange`, and guards `beforeunload` while anything is pending.
- **Save status** (`saved | pending | failed`) is always visible; a failure names the reason and
  the remedy (free space, reconnect folder).
- **`PageView`** owns one `InkController` for the page's lifetime and never re-creates canvases on
  re-render. `InkSettings` (in `@inkleaf/ink`) is the single owner of tool and pen-preset state;
  the app persists it per device.
- **Offline.** A service worker precaches the app shell, fonts and KaTeX assets; the Typst
  compiler and its fonts are cached on first use.

## 8. Verification

Each claim in the high-level design §8 maps to a test that lives with the package that owns it:

| Property                                                                                                    | Where                                  | Form                                                                                                                                               |
| ----------------------------------------------------------------------------------------------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Convergence under any delivery order, duplication, truncation, resurrection, rollback, crash mid-compaction | `packages/sync/src/simulation.test.ts` | Seeded property test over several replicas on `MemoryFileSystem` with fault injection; asserts equal documents and that no local operation is lost |
| Compaction equivalence                                                                                      | `packages/storage`, `packages/core`    | Random histories: document before = document after, loaded from any mix of old and new files                                                       |
| Sync byte budget                                                                                            | `packages/sync`                        | One stroke on a large notebook uploads < 2 KiB; idle sync transfers 0 bytes                                                                        |
| Load-time budget                                                                                            | `packages/core`                        | 2 × 8 000 cross-dependent updates apply in < 500 ms                                                                                                |
| One stroke, one undo step                                                                                   | `packages/core`                        | N strokes at any spacing need N undos                                                                                                              |
| Wet ink equals committed ink                                                                                | `packages/ink` + e2e                   | Same capsule geometry; raster comparison within 0.5 device pixel                                                                                   |
| Open format                                                                                                 | `tools/read-notebook.mjs`              | Standalone reader (imports only `yjs`) run against a checked-in fixture notebook                                                                   |
