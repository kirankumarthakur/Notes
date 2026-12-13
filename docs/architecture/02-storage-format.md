# Storage and sync format (format version 1)

This is the normative description of what Inkleaf writes. An independent reader should be able to
open a notebook from this document alone. All integers are little-endian unless stated; `varuint`
is unsigned LEB128.

## 1. Design rules

1. **Single writer.** Every mutable file's name starts with the id of the one replica allowed to
   write it. Nobody else ever writes, truncates or renames it.
2. **Append only.** A mutable file only grows. Bytes once written never change.
3. **Small and sealed.** A segment that reaches the segment target size is sealed and a new one is
   started. Sealed segments are immutable.
4. **Idempotent content.** Every record can be applied twice and in any order with the same
   result, so duplicates, replays and partial deliveries are harmless.
5. **Ids, not names, on disk.** Titles and hierarchy live inside the index document. Renaming or
   moving a page writes a few bytes and renames nothing on disk.

Together these give the property the format exists for: _the bytes a sync has to move are the bytes
that were added_, and no sync tool can manufacture a conflict.

## 2. Notebook layout

```
<notebook root>/
  inkleaf.json                                   notebook manifest, written once
  index/
    <replicaId>-<segmentNumber>.ilog             notebook index document log
  pages/
    <pageId>/
      <replicaId>-<segmentNumber>.ilog           page document log
  assets/
    <aa>/<sha256>                                immutable blob; <aa> = first two hex digits
```

- `replicaId`, `pageId`: 16 characters of Crockford base32 (80 random bits), lowercase.
- `segmentNumber`: decimal, zero-padded to 6 digits, starting at `000001`, strictly increasing per
  replica per document. Gaps are allowed (compaction removes files).
- Files and directories a reader does not recognise must be left alone. Names starting with `.`
  and names ending in `.tmp` are never part of the notebook (adapters use them for atomic writes).

### 2.1 `inkleaf.json`

```json
{
  "format": "inkleaf-notebook",
  "formatVersion": 1,
  "notebookId": "9x…16 chars",
  "createdAt": "2026-12-13T10:00:00.000Z"
}
```

Written once when the notebook is created and never modified. A reader must refuse a
`formatVersion` greater than it supports. The notebook's display name is in the index document.

## 3. Segment files (`.ilog`)

```
segment  := header record*
header   := magic(4) = "ILOG"  version(1) = 0x01  flags(1) = 0x00  reserved(2) = 0x0000
record   := type(1)  length(varuint)  payload(length bytes)  crc32c(4)
```

`crc32c` (Castagnoli) covers `type`, the encoded `length`, and `payload`.

| Type   | Name     | Payload                                                               |
| ------ | -------- | --------------------------------------------------------------------- |
| `0x01` | `UPDATE` | One document update (Yjs update, v2 encoding).                        |
| `0x02` | `AUTHOR` | `varuint` — a CRDT client id this replica has authored updates under. |
| `0x03` | `SEAL`   | Empty. Final record of a sealed segment; nothing follows it.          |

Reading rules:

- Read records in order until end of file. A record whose bytes are incomplete, whose length is
  implausible (> 64 MiB), or whose CRC does not match is a **torn tail**: stop, keep everything
  before it, remember the offset of the torn record, and retry from that offset when the file
  grows. A torn tail in a file that carries a `SEAL` earlier cannot occur; a mismatch _before_ the
  end of a sealed file is corruption and is reported, with the readable prefix still used.
- A record with an unknown `type` is skipped using its length (its CRC is still verified).
- Applying an `UPDATE` twice, or before the updates it depends on have arrived, is safe: the CRDT
  holds out-of-order updates as pending and applies them when their dependencies arrive.

Writing rules:

- A replica appends whole records only. It buffers changes for up to 400 ms and merges the
  buffered updates into one `UPDATE` record per flush.
- Before the first `UPDATE` a replica writes under a new CRDT client id, it appends an `AUTHOR`
  record for that id to the same document log (needed for compaction, §5).
- When the active segment's size reaches the segment target (default 128 KiB) after a flush, the
  replica appends `SEAL` and opens the next segment number. A single oversized update still goes
  into one record; segments may exceed the target.

## 4. Documents

A document is the result of applying every `UPDATE` in every segment of its log. Two document
schemas exist. Both are Yjs documents with garbage collection enabled; the shared types are listed
with their Yjs names.

### 4.1 Page document — `pages/<pageId>/`

```
meta      : Y.Map   { schemaVersion: 1, paper: 'blank' | 'ruled' | 'grid' | 'dots' }
elements  : Y.Map<elementId, Y.Map>          elementId = 16-char base32
```

Every element map has `kind` and `z`. `z` is a fractional-index string; elements paint in
ascending `(z, elementId)` order within their layer.

| `kind`   | Keys                                                                                                                                                     |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stroke` | `tool`: `'pen' \| 'highlighter'`; `color`: `#rrggbbaa`; `width`: number (page units); `samples`: `Uint8Array` (§4.3); `transform`?: `[a, b, c, d, e, f]` |
| `text`   | `x`, `y`, `width`: numbers (page units); `body`: `Y.Text` (Markdown source)                                                                              |
| `image`  | `x`, `y`, `width`, `height`: numbers; `asset`: sha256 hex; `mime`: string                                                                                |

Page units are CSS pixels at 100 % zoom (1/96 inch). The origin is the page's top-left; x grows
right, y grows down; coordinates may be negative.

A stroke's `samples` are immutable. Moving, scaling or rotating a stroke writes only `transform`
(a 2-D affine matrix in the canvas `setTransform` order), never the samples. Erasing part of a
stroke deletes it and adds the remaining pieces as new strokes in one transaction.

Deleting an element deletes its key from `elements`. Concurrent edits to different keys of one
element both survive; concurrent writes to the same key resolve by Yjs's map rule (one wins,
deterministically, on every replica). A concurrent "delete element" and "edit element" resolves to
deleted.

### 4.2 Notebook index document — `index/`

```
meta   : Y.Map   { schemaVersion: 1, name: string, defaultPaper: …, mathSyntax: 'latex' | 'typst' }
nodes  : Y.Map<nodeId, Y.Map>                nodeId = 16-char base32; a page's nodeId is its pageId
```

Node keys: `kind`: `'section' | 'page'`; `title`: string; `parent`: nodeId or `''` for the root;
`order`: fractional-index string among siblings; `createdAt`: ISO string; `trashedAt`?: ISO string
(present while the node is in the trash).

Reading the tree must tolerate what concurrent edits can produce:

- **Cycles** (A moved into B while B moved into A): walk `parent` links from each node; a node that
  reaches itself has its cycle broken by attaching the cycle's smallest `nodeId` to the root.
- **Orphans** (`parent` names a node that does not exist or is a page): attach to the root.
- **Equal `order`** among siblings: break ties by `nodeId`.

Readers never write these repairs back; they are a pure function of the state, so every replica
derives the same tree.

A page listed in the index whose directory has no readable updates yet is shown as "not yet
synced", not as empty.

### 4.3 Stroke samples encoding

```
samples  := version(1) = 0x01  channels(1)  count(varuint)  quantum(1)  sample*
channels := bit 0 PRESSURE, bit 1 TIME, bit 2 TILT; other bits must be 0 on write, and a reader
            that sees an unknown bit must treat the stroke as opaque (keep, do not render)
sample   := dx(varsint) dy(varsint) [dp(varsint)] [dt(varuint)] [dtiltX(varsint) dtiltY(varsint)]
```

- `quantum`: positions are stored as integers in units of `1 / quantum` page units. Writers use
  `32`.
- `dx`, `dy`: zig-zag varint delta from the previous sample's quantised position (the first is a
  delta from 0).
- `dp`: zig-zag delta of pressure quantised to 0–1023.
- `dt`: milliseconds since the previous sample (the first is 0), saturating at 65 535.
- Tilt: degrees, −90…90, delta-coded.

A stroke without `PRESSURE` has pressure 0.5 at every sample. Typical cost is 3–5 bytes per sample.

## 5. Compaction

A long-lived replica accumulates many small segments, including bytes for content that was later
deleted. It may compact **its own** files for one document:

1. Load the document fully (all replicas' segments).
2. Collect `A`, the set of client ids in this replica's `AUTHOR` records for the document.
3. Encode the current document state restricted to structs authored by `A` (a state-as-update
   against a state vector that already "has" every other client), which is free of deleted content
   and includes the document's full delete set.
4. Write a new sealed segment with the next segment number: `AUTHOR` records for all of `A`, one
   `UPDATE` with the encoding from step 3, `SEAL`. Flush it durably.
5. Delete this replica's older segments for that document.

The result is equivalent because other replicas' structs are still in their own segments, and this
replica's structs plus every deletion it knew of are in the new one. If the process dies between 4
and 5, both exist; that is harmless (rule 4). A replica that never returns keeps its segments
forever; nobody else may compact them.

Compaction is triggered when a replica has more than 16 sealed segments for a document or on
explicit request, and never while another tab holds the writer lease.

## 6. Assets

An asset is stored at `assets/<first two hex digits>/<sha256 hex>` and never changes. Writers
create it with an atomic write if it does not already exist. Elements reference assets by hash.
Unreferenced assets are removed only by an explicit clean-up that checks every page.

## 7. Synchronisation semantics

For any two stores holding the same notebook, define for each path the **longest valid prefix**
rule: both sides hold a prefix of the same byte sequence, because only one replica writes it and it
only appends. Sync is therefore:

| Situation                                                           | Action                                                                                                                       |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Path missing on one side                                            | Copy it.                                                                                                                     |
| Path shorter on one side                                            | Send the missing tail (`append(path, offset = shorter length, bytes)`).                                                      |
| Same length                                                         | Nothing.                                                                                                                     |
| A replica's own segment is missing on the remote but exists locally | The owner uploads it. A non-owner deletes its local copy only if the remote advertises a deletion marker for it (see below). |

Deletions happen only through compaction and only by the owner. The owner records them in
`index/<replicaId>.gone` and `pages/<pageId>/<replicaId>.gone`: append-only text files, one deleted
segment file name per line. A store that sees a name in a `.gone` file deletes that segment and
never re-creates it. `.gone` files follow rules 1 and 2 themselves.

File-sync services need no special handling: they copy files, and every state they can produce —
partial file sets, a segment arriving before the one it depends on, a deleted file reappearing — is
one the reader already tolerates.

## 8. What a replica keeps outside the notebook

Stored locally, never in the notebook folder: its `replicaId` for each notebook, the read offset
and torn-tail position per segment (a cache; safe to lose), UI state, and sync server credentials.
