# App design

How `apps/web` presents a notebook: the screens, what each control does, and how the React code is
organised around the packages. The packages own behaviour; the app owns arrangement, wording and
wiring. Vocabulary is that of [01-high-level-design.md](01-high-level-design.md) §2.

## 1. Principles

1. **The page is the interface.** Chrome is thin and gets out of the way: one top bar, one
   collapsible sidebar, one floating toolbar. Nothing modal while writing.
2. **Pen, keyboard and touch are equals.** Every action is reachable by each of them that can
   sensibly perform it. Controls are at least 44 px on coarse pointers; every command has a
   keyboard path; nothing depends on hover.
3. **Never lose work, never hide its state.** Save state and sync state are always visible, in
   words. Destructive actions go to the trash or are undoable; the only confirmation dialogs are
   for the two things that cannot be undone (emptying the trash, removing a notebook from this
   device).
4. **No dead ends.** Every empty state says what to do next and offers the control to do it.
5. **Text reads like a document.** Text blocks use the bundled document font at fixed metrics; the
   interface font is the system's.

## 2. Layout

```
┌───────────────┬──────────────────────────────────────────────────────────┐
│ Notebook ▾    │ ☰  Section › Page title            Saved · Synced   ⋯   │  top bar (48 px)
│ ─────────────  ├──────────────────────────────────────────────────────────┤
│ 🔍 Search      │              ┌──────────────────────────────┐            │
│                │              │ T ✒ ✒ ✒ ▮ ◫ ⌒ ⇕ ✋ │ ↶ ↷ │ ☝ │            │  floating toolbar
│ ▾ Section      │              └──────────────────────────────┘            │
│     Page       │                                                          │
│     Page       │                       the page                           │
│ ▸ Section      │                  (infinite canvas)                       │
│   Page         │                                                          │
│                │                                                          │
│ ─────────────  │                                              ┌─────────┐ │
│ Trash · ⚙      │                                              │ − 100% +│ │  zoom control
└───────────────┴──────────────────────────────────────────────┴─────────┴─┘
```

- **Sidebar** (`--size-sidebar`): notebook switcher; search field; the tree of sections and pages
  with drag-and-drop reordering and nesting; at the bottom _Trash_, _Recovered pages_ (only when
  there are any) and _Settings_. Below 900 px of window width the sidebar is an overlay that
  closes after navigation. `Ctrl/⌘ + \` toggles it.
- **Top bar**: sidebar toggle; breadcrumb with the page title editable in place; the status
  cluster (§6); a _More_ menu with page actions (paper style, export, print, move to trash).
- **Floating toolbar**: centred at the top of the page area; on windows narrower than 600 px it
  moves to the bottom edge, where thumbs are. It never covers the top bar.
- **Zoom control**: bottom right. Shows the zoom percentage; tapping it resets to 100 %.

## 3. The toolbar

Left to right: **Text**, the **pen presets** (three pens and one highlighter by default),
**Eraser**, **Lasso**, **Insert space**, **Hand**; a divider; **Undo**, **Redo**; a divider;
**Finger draws** toggle (shown only on devices with touch).

- Selecting a tool is one tap. Tapping the _active_ tool opens its options popover: for a pen,
  colour swatches (eight defaults plus a custom colour), a width slider with a live stroke preview,
  and _Draw under text_; for the eraser, _Stroke_ / _Precise_ and a size; for the lasso nothing.
- The active pen shows its own colour and relative width in its icon, so the toolbar is also the
  palette.
- `InkSettings` (from `@inkleaf/ink`) is the single source of truth for all of this; the toolbar
  is a view of it and persists it per device.
- Keyboard, when focus is not in a text block: `T` text, `P` pen (repeated presses cycle the
  presets), `H` highlighter, `E` eraser, `L` lasso, `S` insert space, hold `Space` to pan.
- **Selection bar.** While the lasso holds a selection, a small bar appears beside it: colour,
  width, _Duplicate_, _Bring to front_, _Send to back_, _Delete_. `Delete`/`Backspace` deletes,
  `Ctrl/⌘ + D` duplicates, `Ctrl/⌘ + C/X/V` copy, cut and paste, arrow keys nudge.

## 4. The page

- **Freeform.** With the Text tool (or a mouse click with any tool on empty paper where the tool
  does not consume clicks), tapping paper creates a text block there and puts the caret in it.
  Tapping existing text places the caret. An empty text block that loses focus is removed.
- **A new page** opens with its title focused in the top bar; pressing `Enter` moves to a first
  text block at the page's top-left margin, so a keyboard user can simply type.
- **Text blocks** show a grip at the top-left while hovered or focused (drag to move) and a handle
  on the right edge (drag to change width). The block menu on the grip offers _Math: LaTeX /
  Typst_, _Duplicate_, _Delete_. The same CodeMirror editor renders a block focused and unfocused,
  so nothing moves when focus changes.
- **Images** arrive by paste, drop, or _Insert image_; they are stored as assets and placed at the
  drop point (or the centre of the view). Selected images have resize handles; _Lock_ pins an
  image so the pen draws over it without moving it.
- **Viewport.** Two-finger pan and pinch, wheel to scroll, `Ctrl/⌘ + wheel` and trackpad pinch to
  zoom, `Ctrl/⌘ + 0` to reset. Each page remembers its viewport on this device.
- **Paper** (plain, ruled, grid, dots) is a page property set from the _More_ menu; new pages take
  the notebook default.
- **Dark theme.** The page is dark in the dark theme. Ink is stored as drawn; at display time
  near-black and near-white inks swap lightness so that ordinary writing stays legible in both
  themes, and coloured inks are left alone. Export and print always use the light rendering.

### 4.1 Layer structure of `PageView`

```
div.page-view                      position: relative; overflow: hidden; touch-action: none
├─ canvas.paper                    pointer-events: none
├─ div.page-content.images         transform: viewport; images (pointer-events as the host decides)
├─ canvas.under-ink
├─ canvas.wet-under
├─ div.page-content.text           transform: viewport; one TextBlockView per text block
├─ canvas.ink
├─ canvas.wet-ink
├─ canvas.overlay
└─ div.page-chrome                 selection bar, block grips — in surface space, not transformed
```

The two `.page-content` layers are positioned in page units and carry the viewport as a CSS
transform, updated imperatively from `controller.onViewportChange` — a pan never re-renders React.
`PageView` implements `SurfaceHost`: `targetKindAt` reads the event target's `data-surface-target`
attribute (`text`, `image`, `chrome`, default `paper`); `elementBounds` returns measured text-block
and image frames in page units; `onPaperTap` creates a text block.

## 5. Notebooks

- **First run** (no notebook known to this device): a single welcoming screen with four choices —
  _Create a notebook_ (stored in this browser), _Open or create in a folder_ (where the File System
  Access API exists), _Join from a sync server_, _Import an archive_. Creating one opens it with
  a short welcome page that demonstrates Markdown, math and ink.
- **Notebook switcher** (sidebar header): the known notebooks with where each lives (this browser,
  a folder, plus "synced" if a server is configured), the same four actions, and _Remove from this
  device_.
- **Settings** (dialog with sections): _Notebook_ (name, default paper, default math syntax, LaTeX
  macros, Typst preamble), _Sync_ (server URL, access token, _Sync now_, last result), _Storage_
  (where the notebook lives, whether the browser granted persistent storage, _Export archive_),
  _Appearance_ (theme: system, light, dark), _About_ (format version, replica id).
- **Tree operations**: new page, new section, rename (in place, `F2`), move by drag-and-drop,
  move to trash. The trash lists what it holds, newest first, with _Restore_ and _Delete
  permanently_; _Empty trash_ asks once.
- **Recovered pages**: page directories present on disk but not named in the index (the result of
  a deletion racing an edit, or an interrupted import) are listed so they can be opened and
  re-attached to the tree or deleted.
- **Search**: the sidebar field searches page titles and text across the notebook as you type,
  with highlighted snippets; `Enter` opens the first result. `Ctrl/⌘ + K` opens the command
  palette: go to page, and every command with its shortcut.
- **Export**: a page as Markdown (`.md`), a page as PDF through the browser's print dialog (text
  as HTML, strokes as SVG, paper lines included), the notebook as one archive file.

## 6. Status and failure

The status cluster in the top bar has two parts, both in words with an icon:

| Save state                           | Shown as                                 | Action offered            |
| ------------------------------------ | ---------------------------------------- | ------------------------- |
| everything written                   | _Saved_                                  | —                         |
| edits buffered or being written      | _Saving…_ (only if it lasts over 400 ms) | —                         |
| a write failed: out of space         | _Couldn't save — storage is full_        | _Export archive_, _Retry_ |
| a write failed: folder access lapsed | _Couldn't save — folder access needed_   | _Reconnect folder_        |
| the document needs a newer app       | _Read-only — made with a newer version_  | _Reload to update_        |

| Sync state     | Shown as                                                   |
| -------------- | ---------------------------------------------------------- |
| not configured | nothing (see the notice below)                             |
| in progress    | _Syncing…_                                                 |
| up to date     | _Synced_ (tooltip: when, and bytes moved)                  |
| offline        | _Offline — will sync when connected_                       |
| failed         | _Sync failed — &lt;reason&gt;_ with _Retry_ and _Settings_ |

A notebook that lives only in this browser and has no sync configured shows a quiet standing
notice in the sidebar: _"The only copy of this notebook is in this browser."_ with _Export_ and
_Set up sync_ ([ADR 0007](../adr/0007-browser-storage-is-not-a-safe.md)). It can be collapsed, not
dismissed forever.

Leaving while edits are unwritten triggers the browser's own "unsaved changes" prompt. Errors that
are not about saving or syncing appear as toasts that state what happened and what to do, never a
raw exception.

## 7. Code organisation

```
src/
  main.tsx, app.tsx              composition root: builds the AppModel, renders AppShell
  design/                        tokens.css, base.css, fonts.css
  ui/                            primitives with no app knowledge: Button, IconButton, Tooltip,
                                 Popover, Menu, Dialog, TextField, Slider, Toggle, Toast, Icon
  state/
    store.ts                     createStore<T>(): get, set, update, subscribe
    use-store.ts                 useStore(store, selector?) over useSyncExternalStore
  platform/                      what differs between browsers: storage adapters, persistence,
                                 folder pickers, typst loader, clipboard, downloads
  session/
    notebook-registry.ts         the notebooks this device knows and where each lives
    notebook-session.ts          one open notebook: manifest, journal, index + log, sync engine
    page-session.ts              one open page: PageDocument + DocumentLog + poller
    save-status.ts               aggregate of every open log's status
    sync-scheduler.ts            when to sync: after flush, on focus, online, timer with back-off
    search-index.ts              derived page-text index (a rebuildable cache)
    asset-urls.ts                asset hash → object URL, reference-counted
    app-model.ts                 AppModel: the registry, the open notebook, the open page, commands
  shell/                         AppShell, Sidebar, NotebookSwitcher, PageTree, TrashView, TopBar,
                                 StatusCluster, CommandPalette, FirstRun, dialogs/
  page/                          PageView, TextBlockView, ImageView, toolbar/, SelectionBar,
                                 ZoomControl, page export (Markdown, print)
```

- **One model, plain classes.** `AppModel` and the sessions are ordinary classes with explicit
  `close()`; they expose state through stores and behaviour through methods. Components read
  stores with `useStore` and call methods; they hold no domain state of their own. There is no
  global mutable singleton: `app.tsx` creates the model and passes it down through one context.
- **Imperative islands.** `PageView` owns an `InkController` and the editors for the lifetime of a
  page and never re-creates them on re-render; React renders the chrome around them.
- **Dependency direction** inside the app: `shell`, `page` → `session` → `platform`; `ui` and
  `state` depend on nothing else in the app.
- **Styling.** One CSS file beside each component (`sidebar.tsx`, `sidebar.css`), class names
  prefixed by the component (`.sidebar-item`), values only from design tokens.
- **Testing.** Sessions and the model are unit-tested in Node with the in-memory adapters. The
  app as a whole is tested through Playwright with trusted pen, touch and keyboard input — the
  flows in §8.

## 8. End-to-end flows that must pass

1. First run → create a notebook → the welcome page shows typeset math and ink.
2. Type Markdown with inline LaTeX; the formula typesets; reload; it is still there.
3. Switch a block to Typst; a Typst formula typesets.
4. Draw with the pen (pressure varies the width); undo removes exactly the last stroke; reload
   preserves the ink.
5. Erase part of a stroke precisely; lasso and move ink; a finger pans without marking; a resting
   palm does nothing.
6. Create sections and pages, rename, reorder, trash, restore.
7. Search finds text on another page and opens it.
8. Two browser contexts joined to the same sync server converge after concurrent text and ink
   edits to the same page, and the bytes uploaded for one stroke stay under the budget.
9. Export an archive, remove the notebook, import the archive: identical content.
10. The app shell loads offline after one visit.
