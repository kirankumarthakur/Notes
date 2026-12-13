# ADR 0001 — Build on the web platform, in TypeScript

**Status:** accepted · 2026-12-13

## Context

The reference point for this project, Quiet, is a native Rust + GPUI application. Our defining
requirement is different: first-class pen input. The devices people own with good pens are iPads,
Surface tablets, Android tablets and Wacom displays — four operating systems and three browser
engines.

## Decision

Inkleaf is a web application (TypeScript, a PWA), structured so that all domain, storage, sync and
ink logic lives in framework-free packages. A native shell (Tauri or Capacitor) can wrap it later
without changing them.

## Why

- **Reach.** Pointer Events give pressure, tilt, coalesced and predicted samples on every pen
  platform from one code path. A GPUI application does not run on iPadOS or Android.
- **The ecosystem we need exists here.** CodeMirror, KaTeX, Typst-in-WASM and Yjs are the
  strongest implementations of their kind in any language.
- **Verifiability.** The whole product, including pen input, can be driven end to end in headless
  Chromium in CI.

## Costs accepted

- Ink latency is bounded by the browser's compositor. Mitigated with a desynchronised live canvas
  and predicted points; a native ink layer can replace `LiveStrokeLayer` behind the same interface
  if a shell is added.
- A browser cannot open an arbitrary folder on iPadOS. Mitigated by the IndexedDB adapter plus
  Inkleaf sync; the format is identical.

## Alternatives rejected

- **Rust + GPUI, like Quiet.** Excellent on desktop; no path to the tablets where pens live.
- **Rust core compiled to WASM with a TypeScript UI.** Attractive for a later native reuse, but the
  hot paths (canvas drawing, input) are browser APIs either way, and it doubles the toolchain.
- **Flutter / React Native.** Stylus support and text-editing depth are both weaker than the web's.
