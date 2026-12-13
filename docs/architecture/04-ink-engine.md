# Ink engine

`@inkleaf/ink` turns pointer events into strokes on a page and paints them. It is framework-free:
it is handed a surface element, canvases, a page (`PageReader & PageEditor`) and a `SurfaceHost`,
and exposes one controller. Everything below the controller is independently testable, most of it
without a DOM.

## 1. What "first class" means, as requirements

| #   | Requirement                                                                            | Mechanism                                                                                                                                                     |
| --- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I1  | The wet stroke keeps up with the pen tip.                                              | Painted synchronously in the pointer handler on a dedicated accumulate-only canvas; coalesced samples for full rate; predicted samples as a provisional tail. |
| I2  | Ink never changes shape at pen-up.                                                     | One geometry: the wet stroke paints the same capsules the committed stroke is made of. No simplification or re-smoothing between wet and committed.           |
| I3  | Pressure shapes the line; a mouse or finger still looks good.                          | Brush width from measured pressure; speed-derived pressure for input without a sensor.                                                                        |
| I4  | The hand resting on the glass does nothing — whether it lands before or after the pen. | A pointer arbiter: a pen landing or hovering cancels and reverts every touch gesture in progress.                                                             |
| I5  | The pen's hardware works where the platform exposes it.                                | Eraser end and barrel button override the tool for one stroke; an on-screen "previous tool" swap covers pens without buttons (Apple Pencil).                  |
| I6  | Erasing is precise and safe.                                                           | Stroke eraser (whole strokes) and precise eraser (cuts stored on the stroke; nothing is rewritten).                                                           |
| I7  | Ink is editable matter.                                                                | Lasso selection; move, scale, rotate, recolour, restyle, duplicate, delete; copy and paste.                                                                   |
| I8  | Drawings tidy themselves on request.                                                   | Hold still at the end of a stroke to snap it to a line, arrow, rectangle, ellipse or triangle.                                                                |
| I9  | A page never runs out of room.                                                         | Infinite canvas; an _insert space_ tool.                                                                                                                      |
| I10 | Big pages stay fast and sharp.                                                         | Spatial grid; viewport culling; cached paths; damage rectangles; device-pixel-exact canvases with a total memory cap.                                         |
| I11 | One undo history, one stroke per step.                                                 | Every tool commits through `PageEditor` transactions.                                                                                                         |

## 2. Module map

```
src/
  viewport.ts                 Viewport and page↔surface transforms
  input/
    pointer-sample.ts         PointerSample; normalising PointerEvents
    pointer-arbiter.ts        who gets each pointer: ink tool, gesture, native text, nobody
    gesture-recognizer.ts     pan and pinch from touches; wheel and trackpad zoom
    stroke-stabilizer.ts      streaming smoothing of the incoming trace
    hold-detector.ts          "pen held still" timer for shape snapping
  geometry/
    polyline.ts               distances, lengths, resampling, point-to-segment
    brush.ts                  brush registry: samples → half-widths (format §4.4)
    stroke-shape.ts           samples + half-widths (+ cuts) → capsules; path building
    stroke-bounds.ts          bounds of a stroke including width, cuts and transform
    intersection.ts           segment/segment, segment/circle, point-in-polygon
    erase-intervals.ts        eraser path × stroke → cut intervals
  scene/
    ink-scene.ts              the page's strokes mirrored with derived data; provisional overlay
    spatial-grid.ts           uniform grid: query by rect, insert, remove
    hit-testing.ts            strokes near a point / crossed by a segment / inside a polygon
  render/
    canvas-surface.ts         device-pixel-exact sizing, memory budget, damage rects
    stroke-path-cache.ts      ElementId → Path2D (page space), LRU-bounded
    stroke-renderer.ts        paints the committed strokes of one layer
    wet-ink-layer.ts          accumulate-only painting of the stroke in progress
    overlay-layer.ts          predicted tail, selection frame, handles, eraser cursor
    paper-renderer.ts         ruled / grid / dots backgrounds
    stroke-svg.ts             strokes → SVG path data, for print and export
  recognition/
    shape-recognizer.ts       trace → Line | Arrow | Rectangle | Ellipse | Triangle | null
    shape-builder.ts          recognised shape → clean StrokeSamples
    ink-recognizer.ts         the InkRecognizer port (handwriting → text / LaTeX / Typst)
  tools/
    tool.ts                   Tool interface and ToolContext
    draw-tool.ts              pen and highlighter (one class, configured by a pen preset)
    eraser-tool.ts            stroke and precise modes
    lasso-tool.ts             select; move; scale; rotate
    insert-space-tool.ts      add or remove vertical space
    pan-tool.ts               hand tool
  surface-host.ts             the SurfaceHost port
  ink-settings.ts             tool selection, pen presets, input mode (observable state)
  ink-controller.ts           the façade: owns arbiter, scene, renderers, tools
  index.ts
```

Dependencies inside the package point downward:
`ink-controller → tools → render, recognition → scene → geometry → (core)`; `input` is used by
`tools` and `ink-controller`. `geometry`, `scene`, `recognition` and the state machines in `input`
have no DOM dependency and are unit-tested in Node.

## 3. Pointer routing — who gets each pointer

The page surface is a stack of canvases and DOM layers (§6). **Every canvas is
`pointer-events: none`.** One set of capture-phase listeners sits on the surface container, which
has `touch-action: none`. `PointerArbiter` decides at `pointerdown`, from the pointer type, the
selected tool and what the host says is under the pointer
(`SurfaceHost.targetKindAt(event) → 'text-block' | 'interactive' | 'paper'`), and that decision
holds until the pointer lifts.

Tools: `text` (select and type — the default for mouse and keyboard users), `pen`, `highlighter`,
`eraser`, `lasso`, `insert-space`, `pan`.

| Pointer           | Situation                                                                 | Route                                                                                                                                                               |
| ----------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| pen               | eraser end (`buttons & 32`)                                               | eraser for this stroke                                                                                                                                              |
| pen               | barrel button (`buttons & 2`), or mouse secondary button with an ink tool | lasso for this stroke                                                                                                                                               |
| pen               | ink tool selected                                                         | that tool                                                                                                                                                           |
| pen               | `text` tool selected                                                      | drags draw with the last-used pen preset; a tap (< 6 px, < 300 ms) is delivered to the DOM as a click, so a pen can place a caret, tick a checkbox or follow a link |
| touch             | a pen is down, hovering, or lifted < 500 ms ago                           | ignored (palm)                                                                                                                                                      |
| touch             | input mode _pen draws, touch navigates_                                   | one finger pans, two pinch; a tap on a text block or interactive element is delivered natively                                                                      |
| touch             | input mode _touch draws_                                                  | one finger uses the selected tool; two fingers pan and pinch                                                                                                        |
| mouse             | `text` tool over a text block or interactive element                      | native handling (selection, caret, links)                                                                                                                           |
| mouse / touch tap | `text` tool on empty paper                                                | `SurfaceHost.onPaperTap(pagePoint)` — the app creates a text block there                                                                                            |
| mouse             | `text` tool, drag on empty paper                                          | pan                                                                                                                                                                 |
| mouse             | ink tool, primary button                                                  | that tool                                                                                                                                                           |
| mouse             | middle button, or space held                                              | pan                                                                                                                                                                 |
| any               | wheel; ctrl/⌘ + wheel; trackpad pinch                                     | scroll; zoom at the pointer                                                                                                                                         |

Rules that make the table hold:

- **A routed pointer is captured** (`setPointerCapture`, tolerant of failure) and its default
  prevented. A natively handled pointer is left completely alone.
- **A pen landing or hovering cancels every touch gesture in progress**, restores the viewport to
  its value when that gesture began, and blocks those touch ids until they lift. This is what
  makes a hand resting _before_ the pen arrives harmless.
- **Touches are tentative**: a touch does nothing until it has moved 10 px, and one whose contact
  area is larger than 40 px is treated as a palm. `pointercancel` on a touch reverts its gesture.
- **A second finger** arriving while a one-finger stroke is under 150 ms old _or_ under 20 px long
  discards the stroke and starts a pinch.
- **Input mode** is `pen draws, touch navigates` once a pen has ever been seen on this device
  (remembered across sessions), `touch draws` before that, and user-switchable.
- While an ink tool is active or a pen is in range, the text layer gets `user-select: none` and
  `-webkit-touch-callout: none`; `contextmenu`, `selectstart` and `dragstart` are prevented on the
  surface.
- `pointercancel` or lost capture during a stroke commits what was drawn if it is longer than a
  few pixels; gestures revert.
- Hardware buttons are read at `pointerdown`; a button change mid-stroke is ignored.

## 4. The input pipeline

```
PointerEvent ─▶ arbiter ─▶ coalesced samples ─▶ page space ─▶ stabilise ─▶ tool ─▶ wet canvas
                                                                 predicted samples ─▶ overlay only
```

**`PointerSample`** is the engine's own record: `{ x, y, pressure, tiltX, tiltY, timeMs,
pointerType, buttons }` in page space. Nothing past `pointer-sample.ts` touches a DOM event.

- Samples with no button down (hover) never enter a stroke. The final sample takes its position
  from `pointerup` and its pressure from the last move, because `pointerup` reports pressure 0.
- **Does this device measure pressure?** Decided from the data, not the pointer type: if every
  sample of the stroke reports exactly 0.5 (or 0 or 1), the stroke is stored without a pressure
  channel and the brush simulates it from speed.
- **Stabilisation** pulls each sample toward the raw input by a factor that grows with speed:
  slow movement is smoothed more, fast movement follows the pen. Its output is final as soon as
  it is emitted — the stored trace _is_ what was shown.
- **Sample spacing** is in device pixels: a sample closer than half a device pixel
  (`0.5 / (zoom × devicePixelRatio)` page units) to the previous kept one is dropped unless its
  pressure differs. No simplification pass runs at commit.
- `getCoalescedEvents()` and `getPredictedEvents()` are feature-detected; tools accept empty
  lists. In Chromium, `pointerrawupdate` feeds the wet canvas ahead of the frame-aligned
  `pointermove`.

## 5. Stroke geometry — one shape, wet and dry

A stroke's shape is **the union of capsules along its centreline**: for consecutive samples
`i`, `i + 1` with half-widths `r_i`, `r_i+1` (from the brush, format §4.4), the capsule is the
convex hull of the two discs. A single-sample stroke is one disc.

- `brushHalfWidths(brush, samples, width, input) → Float32Array`. Simulated pressure for
  sensor-less strokes is a pure function of the stored positions and times, causal except for the
  ramp-out over the last few samples, which the wet layer applies to the provisional tail only.
- `strokeCapsules(samples, halfWidths, visibleIntervals)` yields capsules; fractional interval
  ends interpolate position and half-width, and a cut end is capped flat with the capsule's own
  round end clipped — no taper is ever added at a cut.
- `buildStrokePath(...) → Path2D` adds every capsule as a sub-path with the same winding and the
  path is filled **once** with the non-zero rule. Overlap inside one stroke never double-darkens,
  which is what makes the translucent highlighter correct.
- The wet layer paints capsule _k_ when sample _k + 1_ arrives; the committed path contains the
  identical capsule. Painting opaque ink twice is invisible, so the hand-off needs no flicker
  management.

**Transforms** (format §4.1): rendered centreline = `transform · samples`; half-widths scale by
`√|det transform|`. Hit tests run in the stroke's local space when the transform is a similarity
(the query radius divided by the scale) and against transformed samples otherwise.
`strokeBounds` = bounds of the visible, transformed centreline expanded by the largest scaled
half-width.

**Level of detail.** When a stroke's width on screen is under one device pixel, it is drawn as a
hairline polyline instead of a filled path.

## 6. Layers and rendering

Bottom to top, all the same size as the surface:

```
  overlay canvas        predicted tail, selection frame and handles, eraser cursor (redrawn per frame)
  wet-ink canvas        the over-text stroke in progress (accumulate-only)
  ink canvas            committed over-text strokes
  ── text layer (DOM) ──  text blocks; transparent backgrounds
  wet-under canvas      the under-text stroke in progress, element opacity = stroke alpha
  under-ink canvas      committed under-text strokes (highlighter)
  ── image layer (DOM) ── images
  paper                 CSS background or canvas
```

A highlighter is therefore under the text both while wet and after commit. The wet-under canvas
is drawn at full opacity with the element's CSS `opacity` set to the stroke's alpha, so overlap
within the wet stroke does not show; it is a normal (not desynchronised) canvas.

**Canvas sizing** (`canvas-surface.ts`): the backing store matches device pixels exactly, using
`ResizeObserver` with `device-pixel-content-box` where available and `round(cssSize × dpr)`
otherwise, with the context scale derived from the actual ratio — so ink is sharp at fractional
display scaling. The engine keeps the sum of its canvases under a memory budget (24 megapixels) by
lowering the resolution scale when needed, and zeroes canvas sizes on `destroy()`.

**Committed strokes** (`StrokeRenderer`): for a damage rectangle — snapped outward to whole
device pixels — clear, clip, query the grid, and fill each stroke's cached `Path2D` in
`(order, id)` order under the viewport transform. The path cache is LRU-bounded by vertex count.

**Pan and zoom.** During a gesture the committed canvases and the DOM layers get the _same_ CSS
transform, so they move together with no per-frame repaint. When the gesture settles (120 ms
without change) the canvases repaint at the new zoom, time-sliced to about 8 ms per frame, while
the transformed bitmap stays visible until the repaint completes.

**Hand-off at pen-up.** The tool commits; the scene's change event paints the stroke on the
committed canvas in the next frame; the wet canvas is cleared in the frame after that.

**Provisional state.** `InkScene` has an overlay of provisional changes that tools drive during a
gesture — hidden ids, pending cuts, a preview transform — so erasing and moving preview on the
committed canvases without touching the document. Commit applies them in one transaction.

## 7. Scene and hit-testing

`InkScene` mirrors the strokes of the page and adds bounds, layer and a spatial-grid entry. It
subscribes to `PageReader.onChange` and applies changes incrementally, emitting the damaged page
rectangle. Locked elements are never returned to tools.

`SpatialGrid` buckets ids by 256-unit cells; strokes spanning more than 64 cells go in an overflow
list. Queries return candidates; callers confirm against exact geometry.

- `strokesTouchingCircle(center, radius)` — stroke eraser, tap-select.
- `strokesCrossingSegment(from, to, radius)` — eraser drag between two samples.
- `strokesInsidePolygon(polygon)` — lasso: selected when at least 70 % of the visible samples are
  inside (for tiny strokes, the centre).

All respect cuts: erased ink cannot be hit.

## 8. Tools

```ts
interface Tool {
  readonly id: ToolId;
  readonly cursor: string;
  onPointerDown(sample: PointerSample, context: ToolContext): void;
  onPointerMove(
    samples: readonly PointerSample[],
    predicted: readonly PointerSample[],
    context: ToolContext,
  ): void;
  onPointerUp(sample: PointerSample, context: ToolContext): void;
  onCancel(context: ToolContext): void;
}
```

`ToolContext` gives a tool the page (`PageReader & PageEditor`), the scene, the wet and overlay
layers, the viewport, the selection, the settings and the host. Tools hold only per-gesture state.

| Tool                  | Behaviour                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Pen / highlighter** | Feeds the wet layer; one `addStroke` on pen-up. If the pen is then held within 3 px for 500 ms before lifting, the shape recogniser runs; a match is previewed on the overlay and, on lift, committed as a _second_ step (`replaceStrokes`), so the first undo returns the raw stroke and the second removes it.                                                                                                                            |
| **Eraser — stroke**   | Strokes the eraser circle crosses are hidden provisionally and removed in one transaction on lift.                                                                                                                                                                                                                                                                                                                                          |
| **Eraser — precise**  | `eraseIntervals(stroke, eraserPath, radius)` gives cut intervals, previewed provisionally; lift commits one transaction of `eraseStrokeIntervals`.                                                                                                                                                                                                                                                                                          |
| **Lasso**             | Drag a closed path to select; tap a stroke to select it; tap paper to clear. Drag inside to move; corner handles scale uniformly; the top handle rotates. Text blocks and images inside the lasso are selected too (bounds from the host), and a selection containing a text block can only be moved. The preview is a provisional transform; lift commits one `transformElements`. A filter limits selection to ink or to text and images. |
| **Insert space**      | Drag vertically from a horizontal line: everything whose top is below the line moves by the drag distance (down to add; up to remove, never past content above the line). One `transformElements` on lift.                                                                                                                                                                                                                                  |
| **Pan**               | Drags the viewport.                                                                                                                                                                                                                                                                                                                                                                                                                         |

Controller actions on the selection: delete, duplicate, restyle, bring to front, send to back,
copy, paste, select all, and `convertSelection(target)` through an `InkRecognizer` when one is
installed.

## 9. Shape recognition

`recognizeShape(samples) → RecognizedShape | null`, pure:

1. Resample the trace to 64 points; compute bounds, length and closedness.
2. **Line**: open, and the maximum deviation from the chord is under 4 % of its length. **Arrow**:
   a line followed by a short back-and-forth head.
3. Closed traces: corners by turn-angle peaks. Three → **triangle**; four with near-right angles →
   **rectangle** (axis-aligned if within 8°); otherwise compare with the best-fit **ellipse**.
4. `null` when no candidate fits well: a wrong snap is worse than none.

`buildShapeSamples(shape)` returns clean samples with constant pressure; closed shapes close
exactly, so the capsule union has no notch.

## 10. `InkController` — the public face

```ts
const controller = createInkController({
  surface, // the element that receives pointer events
  canvases: { underInk, wetUnder, ink, wetInk, overlay },
  page, // PageReader & PageEditor
  host, // SurfaceHost: targetKindAt, elementBounds, onPaperTap
  settings, // InkSettings
  history, // optional PageHistory, for the undo/redo shortcuts
});

controller.viewport;
controller.setViewport(viewport);
controller.onViewportChange(listener); // the engine pans and zooms; the app's DOM layers follow
controller.selection;
controller.onSelectionChange(listener);
controller.deleteSelection(); /* …other selection actions… */
controller.destroy();
```

The controller attaches and removes its own listeners, and owns the frame loop that repaints
committed layers and the overlay. It is the only class the app constructs.

## 11. Testing

- **Pure units** (Node): brush widths; capsule coverage against a swept-disc ground truth on
  random traces with noisy pressure; cut-interval algebra; erase intervals (erased region empty,
  the rest untouched); hit-testing against brute force on random scenes; shape recogniser on
  synthetic and jittered shapes; the arbiter as state-machine tables, including hand-before-pen,
  palm between words, cancelled touches and the second-finger rule.
- **Interaction** (Playwright, Chromium): trusted pen, touch and mouse events through the DevTools
  protocol — pressure, barrel button, eraser end, pinch. Assertions on document contents and on
  canvas pixels: ink exists where drawn, is gone where erased, wet and committed rasters agree
  within half a device pixel, N strokes need N undos.
- **Performance** (Playwright): a 10 000-stroke page — first paint, pan frame cost, zoom-out and
  settle — with thresholds loose enough for CI and tight enough to catch an O(n²).
- **Manual device matrix** (cannot be automated): iPad + Apple Pencil in Safari, Surface Pen in
  Edge, S Pen in Chrome, Wacom on desktop. For each: hand-first writing does not pan or mark;
  palm between words; eraser end and barrel button where present; hover; pinch while a pen is in
  range; latency overlay reading (`performance.now() − event.timeStamp` at paint).

## 12. Latency

Pen-to-ink delay is what a person feels before anything else. Together with performance and
completeness of ink, Markdown and LaTeX it is one of the project's three equal priorities
([ADR 0008](../adr/0008-desktop-first.md)). The engine stacks five measures; each is
feature-detected and each works without the others.

| #   | Measure                                                                                                                                                                                                                                                                                                                                            | Removes                                          |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| 1   | **Raw input.** `pointerrawupdate` delivers each digitiser report as it arrives instead of once per frame; the wet canvas is painted inside that handler.                                                                                                                                                                                           | Up to one frame of input batching                |
| 2   | **Low-latency canvas.** The wet-ink canvas is created `desynchronized`, so its pixels go to the screen without waiting for the page compositor.                                                                                                                                                                                                    | About one frame of compositing                   |
| 3   | **Delegated ink trail.** Where `navigator.ink` exists (Chromium on Windows), the operating system's compositor draws the last few millimetres of the stroke itself, ahead of the app, from the freshest pen position. The app calls `updateInkTrailStartPoint(event, { color, diameter })` with the last point it has painted.                     | The remaining app-to-compositor gap              |
| 4   | **Prediction.** Predicted samples are drawn as a provisional tail on the overlay and never stored. Used only where measure 3 is unavailable — the two would overlap.                                                                                                                                                                               | Perceived gap when 3 is absent                   |
| 5   | **A quiet main thread while the pen is down.** No React render, no layout, no allocation per sample (typed arrays, reused paths), no repaint of committed layers, no document transaction until pen-up. Text editors are inert. Anything that must run (autosave, sync, search indexing) is deferred until the stroke ends or runs off the thread. | Jank: the occasional long frame that feels worst |

The delegated trail is a solid line of one diameter, so it is enabled for pen brushes and disabled
for the highlighter and the eraser.

**Budgets**, measured on the reference PC and asserted (loosely) in CI:

- Handler entry to wet pixels issued: median under 1 ms, 99th percentile under 4 ms, on a page
  holding 10 000 strokes.
- No frame over 8 ms while a stroke is in progress.
- Pen-up to the committed stroke painted, with the wet stroke still showing until then: under
  one frame, so ink never blinks.

**Measurement.** A diagnostics overlay (off by default; `Ctrl+Shift+L`) shows, live: input rate,
`performance.now() − event.timeStamp` at paint (input-to-paint), handler duration, frame time
percentiles, and which of measures 1–4 are active on this machine. The same counters are read by
the performance tests. True photon latency needs a high-speed camera and is part of the manual
device checks.

## 13. Memory

Low memory use is a requirement, not a by-product. The rule throughout: **memory follows what is
on screen, not what is in the notebook.** Nothing below may add pen latency; where the two
conflict, the wet-ink path keeps what it needs and everything else gives way.

**Pixels** are the largest cost — a full-window canvas on a 4K display is about 30 MB.

- Only two canvases exist for an ordinary page: committed ink and wet ink. The wet-ink canvas
  stays allocated, because allocating at pen-down would cost latency.
- Everything else is created on demand and released when idle: the under-text ink canvas only
  while the page has under-text strokes in view, the wet-under canvas only while a highlighter is
  the active tool, the overlay only while there is a selection, lasso or eraser cursor to show.
- Paper lines are a CSS background that follows the viewport, not a canvas.
- Zooming and panning reuse the pixels already there (a CSS transform on the existing canvas) and
  then repaint in place. There is no bitmap tile cache and no second copy of the page at another
  scale; zoomed-out views are made cheap by level of detail instead (below).
- A total pixel budget still applies (§6); when the window is very large the committed-ink canvas
  drops resolution before the wet canvas does.

**Geometry.**

- _Chunking._ The scene keeps strokes in spatial grid cells. Decoded samples, half-widths and
  paths are held only for strokes in or near the viewport; for the rest the scene keeps bounds and
  style (about 100 bytes a stroke) and the compact encoded bytes already in the document. Moving
  the viewport decodes the cells that come into view and drops those that left, in idle time.
- _One bounded cache._ Decoded samples and `Path2D` objects share a least-recently-used cache
  limited by bytes, not by entry count, so one enormous stroke cannot blow it.
- _Level of detail._ When zoomed out, a stroke's path is built from samples at least half a
  device pixel apart — at 25 % zoom that is a fraction of the points — and strokes smaller than a
  device pixel are drawn as dots. Paths are keyed by detail level; zooming replaces them rather
  than accumulating them.
- _No per-sample objects._ Samples live in typed arrays from the pointer handler to the document.

**Around the ink** (the app's side of the same rule):

- Only the open page's document is in memory. Other pages exist as files; search uses a text
  index, not open documents.
- Text-block editors are mounted only for blocks near the viewport; the rest are placeholders of
  the measured size.
- Images are decoded at the size they are displayed and released when off screen.
- The Typst compiler (tens of megabytes once loaded) runs in a worker that starts when a page with
  Typst math is shown and is terminated when none is. LaTeX needs no such machinery.
- The undo history is capped (200 steps).

**Budgets**, measured in the performance tests and reported per release:

- Renderer heap plus canvas memory for a 10 000-stroke page at 1920 × 1080: under 120 MB.
- Opening, scrolling through and closing ten large pages returns memory to within 10 % of where
  it started (no leak).
- The diagnostics overlay (§12) also shows canvas megabytes, cache bytes and JS heap.

The floor is the embedded browser engine itself: an Electron or WebView2 application uses a few
hundred megabytes across its processes before any notebook is open. That floor is the cost of the
platform choice ([ADR 0008](../adr/0008-desktop-first.md)); everything above it is ours to keep
small.
