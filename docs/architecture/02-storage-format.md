# Storage and sync format (format version 1)

This is the normative description of what Inkleaf writes. All integers are little-endian unless
stated; `varuint` is unsigned LEB128; `varsint` is zig-zag LEB128. The payload of an `UPDATE` record
is a Yjs update in its v2 encoding, so an independent reader needs this document plus any Yjs
implementation (yjs, yrs, pycrdt).

## 1. Design rules

1. **Unique paths.** Every mutable file's name contains a random nonce chosen when the file is
   created. The same path can never be created twice with different contents — not by a restored
   backup, a duplicated folder, a cloned browser profile or two tabs.
2. **One writer, append only.** A file is appended to only by the session that created it, and
   only at its end. Bytes once written never change. A file is never truncated or renamed.
3. **Small and closed.** A log segment that reaches the segment target size is sealed and a new
   one is started; a session never appends to a file from an earlier session.
4. **Idempotent content.** Every record can be applied twice and in any order with the same
   result, so duplicates, replays and partial deliveries are harmless.
5. **Replace before remove.** Nothing is deleted until what replaces it is provably present: the
   instruction to drop old segments is carried _inside_ the segment that replaces them.
6. **Ids, not names, on disk.** Titles and hierarchy live inside the index document. Renaming or
   moving a page writes a few bytes and renames nothing on disk.

Together these give the property the format exists for: for any path, every store holds a prefix
of one byte sequence, so _the bytes a sync has to move are the bytes that were added_, and no sync
tool can manufacture a conflict.

## 2. Notebook layout

```
<notebook root>/
  inkleaf.json                                        notebook manifest, written once
  index/
    <replicaId>-<number>-<nonce>.ilog                 log segment of the notebook index document
    <replicaId>-<number>-<nonce>.isnap                snapshot segment (compaction result)
  pages/
    <pageId>/
      <replicaId>-<number>-<nonce>.ilog               log segment of that page's document
      <replicaId>-<number>-<nonce>.isnap
  assets/
    <aa>/<sha256>                                     immutable blob; <aa> = first two hex digits
```

- `replicaId`, `pageId`: 16 characters of lowercase Crockford base32 (80 random bits).
- `number`: decimal, zero-padded to 6 digits, increasing per replica per document. It only orders
  a replica's files for efficient loading; uniqueness comes from the nonce.
- `nonce`: 8 characters of lowercase Crockford base32, random per file.
- Files and directories a reader does not recognise must be left alone and are never transferred
  by Inkleaf sync. Names starting with `.` and names ending in `.tmp` are never part of the
  notebook (adapters use them for atomic writes).

A **replica** is one installation of Inkleaf (a browser profile on a device). Its id only groups
and orders its files; no correctness property depends on a replica id being unique.

### 2.1 `inkleaf.json`

```json
{
  "format": "inkleaf-notebook",
  "formatVersion": 1,
  "notebookId": "9x…16 chars",
  "createdAt": "2026-12-13T10:00:00.000Z",
  "encryption": null
}
```

Written once, atomically, when the notebook is created; never modified. `formatVersion` describes
the directory layout in this section and nothing else; a layout change is a new notebook folder.
`encryption` is reserved (always `null` in version 1) because the manifest can never be rewritten.
A reader must refuse a `formatVersion` or a non-null `encryption` it does not support. The
notebook's display name is in the index document.

## 3. Segment files

Log segments (`.ilog`) and snapshot segments (`.isnap`) share one container:

```
segment  := header record*
header   := magic(4) = "ILOG"  version(1) = 0x01  flags(1) = 0x00  reserved(2) = 0x0000
record   := type(1)  length(varuint)  payload(length bytes)  crc32c(4)
```

`crc32c` (Castagnoli) covers `type`, the encoded `length`, and `payload`.

| Type   | Name         | Payload                                                                                                                             |
| ------ | ------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `0x01` | `UPDATE`     | One document update (Yjs update, v2 encoding).                                                                                      |
| `0x02` | `SUPERSEDES` | UTF-8 text: file names in this directory, one per line, that this segment replaces. Only in snapshot segments, before any `UPDATE`. |
| `0x03` | `SEAL`       | Empty. Final record; nothing follows it.                                                                                            |
| `0x04` | `REQUIRES`   | One or more `varuint` feature ids a reader must understand to use this document. First record of any segment that uses the feature. |

Reading rules:

- A header whose `version` is greater than 1, or whose `flags`/`reserved` are non-zero, or a
  `REQUIRES` record naming an unknown feature, makes the **document read-only** for this reader:
  it shows what it can, must not append to or compact that document, and tells the user to update.
- Read records in order until end of file. A record whose bytes are incomplete, whose length is
  implausible (> 64 MiB), or whose CRC does not match ends the readable prefix. If it is the last
  thing in the file it is a **torn tail**: keep everything before it and retry from that offset
  when the file grows. If a valid record could be parsed after it, or the file later grows
  without that record becoming valid, it is **corruption**: reported, with the prefix still used.
- A record with an unknown `type` is skipped using its length (its CRC is still verified).
- Applying an `UPDATE` twice, or before the updates it depends on have arrived, is safe.

Writing rules:

- A session creates its own segment for a document on its first write there and appends whole
  records only. It buffers changes for up to 400 ms and merges the buffered updates into one
  `UPDATE` record per flush.
- When the active segment's size reaches the segment target (default 128 KiB) after a flush, or
  the document is closed cleanly, the session appends `SEAL`. A later write opens a new segment.
  A single oversized update still goes into one record, so a segment may exceed the target.
- A segment without `SEAL` is still valid; it simply belonged to a session that ended abruptly.

## 4. Documents

A document is the result of applying every `UPDATE` in every segment of its directory that is not
superseded (§5). Both schemas are Yjs documents with garbage collection enabled.

### 4.1 Page document — `pages/<pageId>/`

```
meta      : Y.Map   { paper?: 'blank' | 'ruled' | 'grid' | 'dots' }
elements  : Y.Map<elementId, Y.Map>          elementId = 16-char base32
```

A page directory with no updates is a valid, empty, editable page: absent `meta` keys take their
defaults and no element is mandatory.

Every element map has `kind` and `order`. `order` is a fractional-index string; elements paint in
ascending `(order, elementId)` order **within their layer**. Layers, bottom to top: paper, images,
under-text ink, text blocks, over-text ink.

| `kind`     | Keys                                                                                                                                                                                                                                                                                                                                                             |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stroke`   | `layer`: `'under-text' \| 'over-text'`; `brush`: string (§4.4); `color`: `#rrggbbaa`; `width`: number (page units); `samples`: `Uint8Array` (§4.3); `input`: `'pen' \| 'touch' \| 'mouse'`; `startedAt`: epoch milliseconds of the first sample; `transform`?: `[a, b, c, d, e, f]`; `cuts`?: `Y.Map<cutId, [from, to]>` (§4.5); `anchor`?: elementId (reserved) |
| `text`     | `x`, `y`, `width`: numbers (page units); `body`: `Y.Text` (Markdown source); `mathSyntax`: `'latex' \| 'typst'`                                                                                                                                                                                                                                                  |
| `image`    | `x`, `y`, `width`, `height`: numbers; `assetHash`: sha256 hex; `mime`: string; `locked`?: boolean                                                                                                                                                                                                                                                                |
| `pdf-page` | reserved: `assetHash`, `pageIndex`, frame, `locked`                                                                                                                                                                                                                                                                                                              |

Page units are CSS pixels at 100 % zoom (1/96 inch). The origin is the page's top-left; x grows
right, y grows down; coordinates may be negative. Writers keep coordinates within ±500 000 units,
the range in which a 32-bit float holds the sample quantum exactly.

Rules:

- A stroke's `samples` are immutable. Moving, scaling or rotating a stroke writes only
  `transform`, a 2-D affine matrix in canvas `setTransform` order. **Rendered centreline =
  transform · samples; rendered width = `width` × √|det transform|.** Writers produce only
  similarity transforms (translate, rotate, uniform scale, mirror); readers accept any affine.
- Text blocks and images do not rotate. A transform applied to them moves their frame; images
  also scale.
- A reader skips, and leaves untouched, any element whose `kind` it does not know or whose keys
  are missing or ill-typed, and ignores keys it does not know.
- Deleting an element deletes its key from `elements`. Concurrent edits to different keys of one
  element both survive; concurrent writes to the same key resolve by Yjs's map rule (one wins,
  identically on every replica). A concurrent delete and edit of one element resolves to deleted.
- A text block's `mathSyntax` is stamped at creation from the notebook default and decides how
  `$…$` and `$$…$$` in that block are typeset, so changing the default never reinterprets
  existing text.

### 4.2 Notebook index document — `index/`

```
meta   : Y.Map   { name, defaultPaper, defaultMathSyntax, latexMacros, typstPreamble }
nodes  : Y.Map<nodeId, Y.Map>                nodeId = 16-char base32; a page's nodeId is its pageId
```

Node keys: `kind`: `'section' | 'page'`; `title`: string; `parent`: nodeId or `''` for the root;
`order`: fractional-index string among siblings; `createdAt`: ISO string; `trashedAt`?: ISO string
(present while the node is in the trash); `deletedAt`?: ISO string (a permanent tombstone).

Reading the tree must tolerate what concurrent edits can produce:

- **Cycles** (A moved into B while B moved into A): walk `parent` links from each node; a cycle is
  broken by attaching its member with the smallest `nodeId` to the root.
- **Orphans** (`parent` names a node that does not exist, is tombstoned, or is a page): attach to
  the root.
- **Equal `order`** among siblings: break ties by `nodeId`.

Readers never write these repairs back; they are a pure function of the state, so every replica
derives the same tree.

**Deleting a page for good** sets `deletedAt` on its node (and on every descendant of a deleted
section) and blanks `title`; the entry stays in `nodes` forever as a tombstone. A tombstoned
page's directory may be deleted, whole, by any store, and is never transferred or written to
again. This is the one case where a store deletes files it did not create.

A page directory that holds updates but has no node at all (its node has not synced yet, or was
lost) is surfaced to the user as a _recovered page_, never hidden and never deleted.

### 4.3 Stroke samples encoding

```
samples  := version(1) = 0x01  count(varuint)  quantum(1)  channel*
channel  := channelId(1)  byteLength(varuint)  data(byteLength bytes)
```

Channels are columnar and self-delimiting: a reader skips channel ids it does not know and still
renders the stroke. Each channel holds `count` values (or `2 × count` where noted), delta-coded.

| Id   | Channel               | Data                                                                                                                                                    |
| ---- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | `POSITION` (required) | `2 × count` `varsint` deltas, interleaved x, y, of positions quantised to `1 / quantum` page units (writers use quantum 32). The first delta is from 0. |
| 2    | `PRESSURE`            | `count` `varsint` deltas of pressure quantised to 0–1023, **as reported by the device**. Absent when the device has no pressure sensor.                 |
| 3    | `TIME`                | `count` `varuint` deltas: milliseconds since the previous sample (first is 0).                                                                          |
| 4    | `TILT`                | `2 × count` `varsint` deltas, interleaved tiltX, tiltY in degrees (−90…90).                                                                             |
| 5–15 | reserved              | twist, altitude/azimuth, finer time.                                                                                                                    |

What is stored is the trace after input stabilisation (the positions the user saw while drawing),
with pressure exactly as measured. Every rendering decision — pressure response, simulated
pressure for sensor-less input, width — belongs to the brush (§4.4) and is applied at render time,
so it can improve without touching stored strokes.

### 4.4 Brushes

`brush` is an open string, `<name>/<version>`. A reader that does not know a brush renders it as
`pen/1`. A brush is a pure function from (samples, width, input) to a filled shape:

| Brush           | Half-width at a sample                                                                                                                                                                                                                             |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pen/1`         | `width/2 × (0.35 + 1.3 · p′)` where `p′ = p^0.7` for measured pressure `p`; for strokes without a `PRESSURE` channel, `p′` is simulated from speed (slower is heavier, low-pass filtered, ramped in over the first samples and out over the last). |
| `highlighter/1` | `width/2`, constant.                                                                                                                                                                                                                               |

The shape is the union of the discs at every sample and the convex hulls of consecutive discs
(capsules) along the centreline, filled once. Changing these constants requires a new brush
version.

### 4.5 Cuts — erasing part of a stroke

Erasing part of a stroke never rewrites it. `cuts` maps a random cut id to an interval
`[from, to]` in **sample parameter** space: a real number `i + f` means the point a fraction `f`
of the way from sample `i` to sample `i + 1`. The visible stroke is its samples minus the union of
all cut intervals. A stroke whose cuts cover it entirely may be deleted by any writer.

Because union is commutative, two replicas erasing different parts of the same stroke converge on
ink with both parts gone; a concurrent move or recolour still applies to the one element; undoing
an erase removes one cut entry.

## 5. Compaction and supersession

A long-lived notebook accumulates many small segments, including bytes for content that was later
deleted. A replica may compact segments **it created** for one document. It knows which those are
from its own journal (§8), never from file names alone.

1. Flush, seal the active segment, and let further writes go to a new segment.
2. Choose the set `S` of this replica's closed segments (sealed, or from an earlier session) for
   the document, including its own earlier snapshots. Abort if any of them shows corruption, or if
   the loaded document has updates still waiting for missing dependencies.
3. Let `A` be the CRDT client ids that authored structs in the updates of `S` (derived from the
   update bytes themselves). Encode the current document state restricted to the structs of `A`,
   which drops deleted content, plus the document's full delete set.
4. Verify: a scratch document built from that encoding plus every update outside `S` must equal
   the live document (same state vector, same delete set). Abort on any difference.
5. Write a snapshot segment: `SUPERSEDES` listing the file names in `S`, one `UPDATE` with the
   encoding, `SEAL`.

A segment is **superseded** once a snapshot segment in the same directory that names it is
_complete_ (it ends in a valid `SEAL`). From then on:

- readers skip the superseded segment;
- any store that holds the complete snapshot may delete it, and Inkleaf sync never transfers it;
- the replica that created the snapshot deletes its superseded files only after a grace period
  (7 days by default), because under plain folder sync a local delete can reach other devices
  before the snapshot has finished uploading.

Until a store holds the complete snapshot, it keeps reading and relaying the old segments. Both
generations coexisting is a normal state, and harmless by rule 4. If the process dies at any step,
nothing is lost: either the snapshot is incomplete (ignored) or both generations exist.

Compaction is triggered when a replica has more than 16 closed segments or more than 2 000
`UPDATE` records for a document, or on explicit request.

## 6. Assets

An asset is stored at `assets/<first two hex digits>/<sha256 hex>` and never changes. It is
written whole and atomically, and only after its bytes have been verified against the hash in its
name; a store never exposes a partial asset under its final path. Elements reference assets by
hash. Version 1 never deletes assets automatically.

In Markdown, `![alt](asset:<sha256>)` refers to an asset and `[text](inkleaf:page/<pageId>)` to a
page. Remote image URLs are not loaded unless the user allows it.

## 7. Synchronisation semantics

By rules 1 and 2, two stores holding the same path hold prefixes of the same bytes. Sync between
any two stores is therefore symmetric and needs no notion of ownership:

| Situation                                                          | Action                                                                                                                                           |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Segment missing or shorter on one side                             | Send the missing tail, appended at an explicit offset (compare-and-append: the receiver rejects an append whose offset is not its current size). |
| Segment superseded (§5), and this side holds the complete snapshot | Do not transfer; delete it on this side.                                                                                                         |
| Asset or manifest missing on one side                              | Copy whole: download to a temporary name, verify, publish atomically.                                                                            |
| Anything under a tombstoned page's directory (§4.2)                | Do not transfer; delete on both sides.                                                                                                           |
| Same length                                                        | Nothing.                                                                                                                                         |

A snapshot segment is uploaded before anything it supersedes is removed remotely.

File-sync services need no special handling: they copy files, and every state they can produce —
partial file sets, a segment arriving before the one it depends on, a deleted file reappearing, a
half-uploaded file — is one the reader already tolerates.

The cost of a sync that has nothing to do is one listing of each side.

## 8. What a replica keeps outside the notebook

Per notebook, in local storage that is never synced:

- **The replica journal**: the replica id, and for every segment this installation created, its
  path, creation time and whether it is closed. This is what entitles the replica to compact a
  segment. If the journal is lost the replica takes a new id; the old segments stay valid and are
  simply never compacted.
- Read offsets per segment and the search index: caches, safe to lose.
- UI state, pen presets, and sync server credentials.

## 9. Known costs

- Inserting vertical space rewrites the `transform` (or frame) of every element below the line:
  about 26 bytes per stroke, so roughly 250 KB on a 10 000-stroke page. A concurrent move of one
  of those elements on another device resolves to one of the two positions.
- Deleted pages leave a tombstone entry in the index forever (tens of bytes each).
- Permanently deleted content remains in already-written segments until every replica that wrote
  it has compacted. The format does not provide secure erasure.
- Page history is not recoverable: garbage collection and compaction discard it by design.
