# Low-level design

Module-by-module design: what each unit is responsible for, what it exposes, and the invariants it
keeps. The TypeScript contracts in each package's `src/` are the precise form of what is described
here; when the two disagree, fix whichever is wrong in the same change.

## 1. `@inkleaf/core` — domain model

```
src/
  ids.ts                       branded ids, generation, parsing
  geometry.ts                  Point, Rect, Affine and pure operations
  fractional-order.ts          order keys between two neighbours (wraps `fractional-indexing`)
  stroke/
    stroke.ts                  StrokeStyle, StrokeSamples, Stroke, format constants
    stroke-codec.ts            encodeStrokeSamples / decodeStrokeSamples (format §4.3)
    stroke-samples.ts          builders and helpers: StrokeSamplesBuilder, sliceSamples, sampleBounds
  replication/
    replicated-document.ts     ReplicatedDocument, ChangeOrigin
    yjs-replication.ts         shared Yjs plumbing: origins, update listeners, authored-state encoding
  page/
    page-document.ts           PageDocument interface, element snapshot types
    yjs-page-document.ts       createPageDocument(): the Yjs-backed implementation
  notebook/
    notebook-index.ts          NotebookIndex interface, tree read model
    yjs-notebook-index.ts      createNotebookIndex(): the Yjs-backed implementation
    tree-repair.ts             pure function: raw nodes → repaired NotebookTree
```

### 1.1 Yjs plumbing (`yjs-replication.ts`)

One Yjs `Doc` per document, `gc: true`. Three transaction origins, as module-level constants:

| Constant                   | Used for                         | Persisted | Tracked by undo |
| -------------------------- | -------------------------------- | --------- | --------------- |
| `LOCAL_ORIGIN`             | API mutations                    | yes       | yes             |
| `REMOTE_ORIGIN`            | `applyUpdates`                   | no        | no              |
| the `UndoManager` instance | undo/redo (Yjs sets this itself) | yes       | —               |

Any other origin (notably the CodeMirror binding's own origin object) counts as local: it is
persisted, and the binding registers itself with the shared `UndoManager`.

`onLocalUpdate` listens to the doc's `updateV2` event and forwards every update whose transaction
origin is not `REMOTE_ORIGIN`. `applyUpdates` applies all updates inside one transaction with
`REMOTE_ORIGIN` so observers fire once.

`encodeAuthoredState(authorClientIds)` builds a state vector that claims everything from every
client _not_ in `authorClientIds` (clock = that client's current clock) and nothing from those in
it (clock 0), then calls `encodeStateAsUpdateV2(doc, thatVector)`. The result contains exactly the
live structs of the given authors plus the full delete set.

### 1.2 `YjsPageDocument`

State: the `Doc`; `elements: Y.Map<Y.Map>`; `meta: Y.Map`; one `Y.UndoManager` over `elements` and
`meta` with `trackedOrigins = {LOCAL_ORIGIN}` and `captureTimeout = 400` ms; a snapshot cache
`Map<ElementId, PageElement>`; a sorted-order cache invalidated on any add/remove/z change.

- **Snapshots are immutable and cached.** `getElement` returns the cached snapshot; an observed
  change to an element evicts it. Decoded `StrokeSamples` are cached separately by element id and
  survive changes to `transform`/style (samples are immutable), so moving 500 strokes decodes
  nothing.
- **Change events.** A single `observeDeep` on `elements` classifies each transaction's events into
  `added` / `updated` / `removed` / `textEdited`; an id that was added and removed in the same
  transaction is reported in neither. `origin` is `remote` for `REMOTE_ORIGIN`, `history` when the
  origin is the undo manager, otherwise `local`.
- **Validation at the boundary.** Reading tolerates anything a peer could have written: an element
  with a missing or ill-typed key is skipped (not thrown on) and left untouched in the CRDT;
  unknown `kind`s are preserved and ignored. Writing validates arguments (`width > 0`, finite
  numbers, well-formed colour) and throws `RangeError` on programmer error.
- **`z` assignment.** New elements get a key after the current maximum; `replaceStrokes` gives the
  added strokes keys between the first removed stroke and its successor so a partially erased
  stroke does not jump to the front.
- **`transformElements`.** Strokes: `transform = compose(given, existing ?? identity)`. Text blocks
  and images: map the top-left through the transform, multiply width (and height) by
  `affineScaleFactor`.

### 1.3 `YjsNotebookIndex` and `tree-repair.ts`

`repairTree(nodes: IndexNode[]): NotebookTree` is pure and total — any input yields a tree:

1. Drop nodes with invalid `kind`; default missing `title` to `''`, missing `order` to `'a0'`.
2. Reparent to the root every node whose `parent` is absent, missing from the set, or a page.
3. Break cycles: for each node, walk parents with a visited set; on a cycle, the member with the
   smallest id is reparented to the root.
4. Group by parent, sort siblings by `(order, id)`.
5. A node is _in the trash_ if it or any ancestor has `trashedAt`. `roots` holds the non-trashed
   forest; `trash` lists the topmost trashed node of each trashed subtree, newest first.

`moveNode` computes the new `order` with `orderBetween(previousSibling, nextSibling)` and rejects a
move into the node's own subtree (checked against the repaired tree). Concurrent moves can still
create a cycle; that is what step 3 is for.

## 2. `@inkleaf/storage` — bytes on disk

```
src/
  file-system/
    notebook-file-system.ts        the port, path validation
    memory-file-system.ts          Map-backed; tests and ephemeral notebooks
    indexed-db-file-system.ts      default in browsers (works on iPadOS)
    directory-file-system.ts       File System Access API: a real, syncable folder
    node-file-system.ts            Node `fs/promises`: the sync server and tooling
    file-system-contract.test.ts   one behavioural suite run against every adapter
  log/
    crc32c.ts                      table-driven CRC-32C
    varint.ts                      LEB128 read/write (shared with nothing; core has its own copy)
    segment-codec.ts               header and record framing, tolerant decoder
    document-log.ts                DocumentLog: read, tail, append, seal, compact
  layout.ts                        path conventions
  notebook-manifest.ts             read/create `inkleaf.json`
  asset-store.ts                   content-addressed put/get with SHA-256
```

### 2.1 Adapters

| Adapter          | `append`                                                                                                                                                                                                                 | `writeAtomic`                                                                      | Notes                                                                                    |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Memory           | concatenate                                                                                                                                                                                                              | replace                                                                            | Reference implementation of the contract.                                                |
| IndexedDB        | One object store `files` keyed by path, value `{ path, size, chunks: number }`, plus `chunks` keyed by `[path, chunkIndex]`. Append adds a chunk in one readwrite transaction; read concatenates chunks from the offset. | Replace all chunks in one transaction.                                             | Appends are O(appended bytes), never rewriting existing data. One database per notebook. |
| Directory handle | `createWritable({ keepExistingData: true })`, seek to end, write, close.                                                                                                                                                 | Write `name.tmp`, then `move` over the target when supported, else write directly. | Per-path promise queue keeps appends ordered.                                            |
| Node             | `fs.appendFile` then `fsync`                                                                                                                                                                                             | write temp, `rename`                                                               | Rejects paths escaping the root after resolution.                                        |

Every adapter serialises operations per path, hides `*.tmp` and dot-files from `list`, and passes
the shared contract suite.

### 2.2 `segment-codec.ts`

`encodeSegmentHeader()`, `encodeRecord(type, payload)`, and
`decodeSegment(bytes, fromOffset) → { records, nextOffset, isSealed, tornAt, corruption }`.
The decoder never throws on bad data: it returns the valid prefix and where it stopped. Decoding is
resumable — `nextOffset` is where to continue when the file has grown.

### 2.3 `DocumentLog`

One instance per open document. Constructed with a `NotebookFileSystem`, the document's directory,
this replica's id, and options (`segmentTargetBytes`, `flushDelayMs`).

```ts
class DocumentLog {
  readAll(): Promise<LogSnapshot>; // every valid UPDATE from every replica's segments
  readNew(): Promise<Uint8Array[]>; // only updates past the offsets already consumed
  declareAuthor(clientId: number): void; // queues an AUTHOR record ahead of the next update
  append(update: Uint8Array): void; // buffers; schedules a flush
  flush(): Promise<void>; // writes buffered records as one append; seals if over target
  compact(encodeAuthoredState): Promise<CompactionResult>;
  close(): Promise<void>; // flush, stop timers
}
```

Invariants:

- **Reader state** is a map `path → { consumedOffset, isSealed }`. `readNew` lists the directory,
  reads each unsealed or new file from its `consumedOffset`, decodes, and advances. Sealed files
  that are fully consumed are never read again.
- **Own files are read too**, on `readAll`, because a previous session of this replica wrote them.
  Within a session the log skips re-reading bytes it has just written by advancing its own
  `consumedOffset` on flush.
- **Writer state** is the active segment number and size. On first write the log picks
  `max(own segment numbers) + 1` — it never appends to a segment from an earlier session, so a
  torn tail left by a crash can never be followed by valid records.
- **Flush is serialised**; `append` during a flush lands in the next one. A failed flush keeps the
  buffer and surfaces the error to `onError`; the next flush retries.
- **Deletion markers.** `readAll`/`readNew` parse every `*.gone` file and remove (and never read)
  the segments named in them. `compact` appends to this replica's marker _after_ the compacted
  segment is durable and _before_ deleting the old files.

The log knows nothing about Yjs: `compact` is handed a function that turns author ids into bytes.

### 2.4 `AssetStore`

`put(bytes, mime) → AssetHash` hashes with `crypto.subtle.digest('SHA-256')`, writes
`assets/aa/hash` atomically if absent. `get(hash) → Uint8Array | null`. `has(hash)`.

## 3. `@inkleaf/sync` — file-set reconciliation

```
src/
  remote-store.ts              the port and its errors
  memory-remote-store.ts       in-process adapter for tests
  http-remote-store.ts         adapter for apps/sync-server
  sync-plan.ts                 pure: (localEntries, remoteEntries, replicaId, gone) → SyncPlan
  sync-engine.ts               executes plans, reports progress, retries offsets
```

`planSync` is a pure function and holds all the policy:

| Local                                    | Remote  | Owner                              | Step                                                          |
| ---------------------------------------- | ------- | ---------------------------------- | ------------------------------------------------------------- |
| longer or only local                     | —       | this replica, or an asset/manifest | `upload(path, fromOffset)`                                    |
| shorter or missing                       | longer  | anyone                             | `download(path, fromOffset)`                                  |
| only local                               | missing | another replica                    | `upload` — we are relaying a file that reached us another way |
| named in a `.gone` marker on either side | any     | —                                  | `removeLocal` / `removeRemote`; never transferred             |
| equal sizes                              |         |                                    | nothing                                                       |

Relaying other replicas' files is safe because of the prefix rule: whoever holds more bytes of a
file holds a longer prefix of the same sequence.

`SyncEngine.syncOnce()` lists both sides, plans, runs downloads and uploads with bounded
concurrency (4) and chunked transfers (1 MiB), and returns a `SyncReport { uploadedBytes,
downloadedBytes, filesChanged, changedDirectories }`. On `OffsetMismatchError` it re-plans that one
path from the size the error carries. It processes `.gone` markers first so a compaction's
deletions and its replacement segment travel in the same round.

### 3.1 `apps/sync-server`

A dependency-free Node HTTP server over `NodeFileSystem`, one directory per notebook:

```
GET    /v1/notebooks/:notebookId/files                 → [{ path, size }]
GET    /v1/notebooks/:notebookId/files/<path>?offset=N → bytes from N (404 if missing)
POST   /v1/notebooks/:notebookId/files/<path>?offset=N → append at N; 409 { size } on mismatch
DELETE /v1/notebooks/:notebookId/files/<path>
```

`Authorization: Bearer <token>` on every request, compared in constant time; CORS for the
configured origin; paths validated with `assertValidPath`; request bodies capped. Appends are
serialised per path. The server enforces the append-only rule itself: it never truncates.

## 4. `@inkleaf/ink` — see [04-ink-engine.md](04-ink-engine.md)

## 5. `@inkleaf/markdown`

````
src/
  markdown-renderer.ts         contracts
  markdown-it-renderer.ts      createMarkdownRenderer(): markdown-it + plugins
  plugins/math-plugin.ts       `$…$` and `$$…$$` tokenisers (shared by both math syntaxes)
  plugins/task-list-plugin.ts  `- [ ]` checkboxes with source line attributes
  plugins/typst-fence.ts       ```typst fences → placeholders
  highlight.ts                 highlight.js with a curated language subset
  typst/
    typst-hydration.ts         hydrateTypst(container, compiler): placeholders → <img> SVG
    wasm-typst-compiler.ts     TypstCompiler over @myriaddreamin/typst.ts (lazy, cached)
````

`render` is synchronous. LaTeX is typeset during render with `katex.renderToString`
(`throwOnError: false`, `trust: false`); errors render as a highlighted source span. Typst is
asynchronous, so render emits placeholders and `hydrateTypst` replaces each with an
`<img src="data:image/svg+xml,…">`, caching by `(source, display)` so re-renders are instant. Block
tokens carry `data-source-line` so a click on rendered output can place the caret in the source.

## 6. `apps/web`

```
src/
  main.tsx, app.tsx
  design/                      tokens.css (colour, type, spacing, radius, shadow), base.css
  platform/                    adapters chosen at runtime: file system, writer lease, clipboard
  session/
    notebook-session.ts        opens a notebook: manifest, replica id, index log, lease
    page-session.ts            one open page: PageDocument + DocumentLog + poller + flush on hide
    replica-identity.ts        replica id per notebook, kept outside the notebook
    notebook-registry.ts       the notebooks this device knows about
  state/                       small observable stores (active page, tool, pen presets, theme)
  shell/                       AppShell, Sidebar (tree), top bar, command palette, dialogs
  page/
    page-view.tsx              the surface: paper, highlighter canvas, text layer, ink canvas
    pointer-router.ts          decides per pointer: ink tool, text interaction, pan, pinch
    text-block-view.tsx        rendered Markdown ↔ CodeMirror on focus
    markdown-editor.ts         CodeMirror setup bound to Y.Text
    toolbar/                   tool, colour and width pickers
  sync/                        sync settings and status over SyncEngine
e2e/                           Playwright specs, including synthetic pen input
```

- **Sessions are plain classes**, not hooks. React subscribes with `useSyncExternalStore`. A
  session owns its resources and has an explicit `close()`.
- **`PageSession`** wires `page.onLocalUpdate → log.append`, declares the author id first, polls
  `log.readNew()` every 3 s and on window focus, and flushes on `visibilitychange`.
- **`PageView`** owns one `InkController` (from `@inkleaf/ink`) for the page's lifetime and never
  re-creates canvases on React re-render.
- **Text blocks** render HTML from `@inkleaf/markdown` when not focused and mount CodeMirror only
  for the focused block; the block's measured height is reported to the ink controller so lasso
  and "insert space" see real bounds.
