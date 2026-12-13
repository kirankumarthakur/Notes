# ADR 0008 — The PC is the primary target; ship a desktop app

**Status:** accepted · 2026-12-13 · amends [ADR 0001](0001-web-platform.md)

## Context

ADR 0001 justified the web platform largely by reach to tablets. That was an assumption, and it
was wrong for the person this is being built for: they work on a PC, with a pen (a graphics tablet
or pen display) alongside keyboard and mouse. Tablets are not a requirement.

What a PC user needs that a browser tab gives poorly: notebooks as ordinary folders on disk (so
any cloud-drive client can sync them, and nothing depends on browser storage that can be evicted),
a real window with its own icon, file associations, and no address bar.

## Decision

1. **The PC is the reference device.** Design, defaults and testing priority follow from that:
   keyboard and mouse are first-class, the pen is a Windows Ink / Wacom pen on a PC, and a notebook
   lives in a folder the user chooses. Touch and tablet behaviour stay in the design — they cost
   nothing to keep — but they do not drive decisions.
2. **Inkleaf ships as a desktop application**: `apps/desktop`, an Electron shell around the same
   web app. The shell is thin — a window, native menus and dialogs, and a `NotebookFileSystem`
   adapter that reaches the existing Node adapter over IPC. Everything else is the code that
   already exists.
3. **The same app still runs in a browser** (Chromium-based browsers can open a real folder too).
   That is a convenience and the test bed, not the product.

## Priorities

Three things are the priority, together and unranked: **pen latency**, **performance** (large
pages and notebooks stay fast; the app starts quickly), and **complete ink, Markdown and LaTeX
support**. None is traded against another. Low memory use is a standing
requirement alongside them ([04-ink-engine.md](../architecture/04-ink-engine.md) §13). Typst, the sync server and tablet behaviour are
secondary: kept, but never allowed to cost those three anything.

## Why keep TypeScript, now that tablets are out of the argument

- **The libraries.** Live-preview Markdown editing (CodeMirror), LaTeX (KaTeX), Typst (WASM) and
  merge-without-conflict sync (Yjs) are the strongest of their kind, and they are web
  libraries. A native Rust toolkit would mean writing a rich-text editor and a math renderer
  before writing a notes app.
- **Pen input on a PC is good in Chromium.** Windows Ink and Wacom drivers deliver pressure, tilt,
  the eraser end and barrel buttons through Pointer Events, with coalesced samples at the
  digitiser's rate and a desynchronised canvas for low latency.
- **What is tested is what ships.** Electron bundles Chromium, the engine every pen test in this
  repository runs against.

## Why Electron rather than Tauri

Tauri gives a far smaller download, but renders with the operating system's web view: WebView2 on
Windows, WebKitGTK on Linux. Tests run here would exercise a different engine from the one a
Windows user gets, and WebKitGTK's pen support is poor. Electron costs roughly 100 MB on disk and
buys identical behaviour everywhere and direct reuse of the Node file-system adapter. The shell is
small enough to replace with Tauri later without touching the packages.

## Costs accepted

- Download size, and a memory floor of a few hundred megabytes for the bundled browser engine
  before any notebook is open. A native application would sit well below that.
- Ink latency is bounded by Chromium's compositor: close to, but not equal to, a native ink
  layer.
- Installers must be built per operating system; a CI workflow builds them, since a Windows
  installer cannot be produced reliably from Linux.

## Alternative rejected

**Rewrite natively in Rust, like Quiet.** It would give the best possible latency and footprint.
It would also discard the editor, typesetting and sync foundations above, and pen input in a
native GUI cannot be driven or verified in the environment this is developed in.
