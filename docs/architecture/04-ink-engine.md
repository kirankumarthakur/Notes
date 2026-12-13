# Ink engine

`@inkleaf/ink` turns pointer events into strokes on a page and paints them. It is framework-free:
it is handed canvases, a `PageDocument` and a way to ask for element bounds, and exposes one
controller. Everything below the controller is independently testable, most of it without a DOM.

## 1. What "first class" means, as requirements

| #   | Requirement                                                   | Mechanism                                                                                                                                                                                  |
| --- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| I1  | The wet stroke keeps up with the pen tip.                     | A dedicated live canvas (`desynchronized` hint); only the new segment is drawn per event; `getCoalescedEvents()` for full sample rate; `getPredictedEvents()` drawn as a provisional tail. |
| I2  | Pressure shapes the line; a mouse or finger still looks good. | Variable-width outline from pressure; speed-derived pressure for devices that report none.                                                                                                 |
| I3  | The hand resting on the glass does nothing.                   | Once a pen has been seen, touch pans and zooms but never draws, unless "draw with touch" is on. Touches that begin while the pen is down or within 500 ms after are ignored entirely.      |
| I4  | The pen's hardware works.                                     | Eraser end (`buttons & 32`) erases; barrel button (`buttons & 2`) lassos; both override the selected tool for that stroke only.                                                            |
| I5  | Erasing is precise.                                           | Stroke eraser (whole strokes) and precise eraser (cuts strokes where the eraser passes).                                                                                                   |
| I6  | Ink is editable matter.                                       | Lasso selection; move, scale, rotate, recolour, restyle, duplicate, delete; copy and paste.                                                                                                |
| I7  | Drawings tidy themselves on request.                          | Hold still at the end of a stroke to snap it to a line, arrow, rectangle, ellipse or triangle.                                                                                             |
| I8  | A page never runs out of room.                                | Infinite canvas; an _insert space_ tool that pushes everything below a line down (or pulls it up).                                                                                         |
| I9  | Big pages stay fast.                                          | Spatial grid index; viewport culling; cached `Path2D` per stroke; dirty-rectangle repaint; bitmap reuse while panning.                                                                     |
| I10 | One undo history.                                             | Every tool commits through `PageDocument` transactions, so ink and text share the page's undo stack.                                                                                       |

## 2. Module map

```
src/
  viewport.ts                 Viewport and page↔surface transforms
  input/
    pointer-sample.ts         PointerSample; normalising PointerEvents (pressure, tilt, time)
    pointer-classifier.ts     pen / touch / mouse policy, palm rejection, hardware buttons
    pressure-simulator.ts     speed → pressure for devices without a sensor
    stroke-stabilizer.ts      streaming smoothing of the incoming trace
    gesture-recognizer.ts     one-finger pan, two-finger pinch/pan, wheel and trackpad zoom
  geometry/
    polyline.ts               distances, resampling, length, point-to-segment
    simplify.ts               Ramer–Douglas–Peucker with pressure awareness
    stroke-outline.ts         samples + style → outline polygon (the look of the ink)
    stroke-bounds.ts          bounds of a stroke including its width and transform
    intersection.ts           segment/segment, segment/circle, point-in-polygon
    stroke-splitter.ts        cut a stroke by an eraser path → remaining pieces
  scene/
    ink-scene.ts              the strokes of a page mirrored from PageDocument, with derived data
    spatial-grid.ts           uniform grid: query by rect, insert, remove
    hit-testing.ts            strokes near a point / crossed by a segment / inside a polygon
  render/
    stroke-path-cache.ts      ElementId → Path2D (page space), invalidated on change
    stroke-renderer.ts        paints committed strokes of one layer into a canvas
    live-stroke-layer.ts      paints the wet stroke incrementally
    canvas-surface.ts         canvas sizing for devicePixelRatio, clearing, dirty rects
    paper-renderer.ts         ruled / grid / dots backgrounds
    selection-overlay.ts      lasso path, selection frame and handles
  recognition/
    shape-recognizer.ts       trace → Line | Arrow | Rectangle | Ellipse | Triangle | null
    shape-builder.ts          recognised shape → clean StrokeSamples
  tools/
    tool.ts                   Tool interface and ToolContext
    pen-tool.ts               pen and highlighter (one class, two configurations)
    eraser-tool.ts            stroke and precise modes
    lasso-tool.ts             select; drag to move; handles to scale and rotate
    insert-space-tool.ts      add or remove vertical space
    pan-tool.ts               hand tool
  ink-controller.ts           the façade: owns scene, renderers, tools, input routing
  ink-settings.ts             tool selection and pen presets (plain observable state)
  index.ts
```

Dependencies inside the package point downward in this order:
`ink-controller → tools → render, recognition → scene → geometry → (core)`; `input` is used only
by `tools` and `ink-controller`. `geometry`, `scene`, `recognition` and `input`'s pure parts have no
DOM dependency and are unit-tested in Node.

## 3. The input pipeline

```
PointerEvent ─▶ classify ─▶ expand coalesced ─▶ to page space ─▶ pressure ─▶ stabilise ─▶ tool
                  │                                                                         │
                  └── touch while pen active → drop                    predicted events ────┘ (provisional tail only)
```

**`PointerSample`** is the engine's own input record: `{ x, y, pressure, tiltX, tiltY, timeMs,
pointerType, buttons }` in page space. Nothing past `pointer-sample.ts` touches a DOM event.

**Classification** (`pointer-classifier.ts`, a pure state machine over pointer-down/up records):

| Pointer | Condition                                       | Action                                                                    |
| ------- | ----------------------------------------------- | ------------------------------------------------------------------------- |
| pen     | eraser end or eraser button                     | eraser tool for this stroke                                               |
| pen     | barrel button                                   | lasso for this stroke                                                     |
| pen     | otherwise                                       | the selected ink tool; with the _text_ tool selected, the pen still draws |
| touch   | pen is down, or lifted < 500 ms ago             | ignored (palm)                                                            |
| touch   | pen seen this session and "draw with touch" off | pan / pinch                                                               |
| touch   | no pen seen, or "draw with touch" on            | selected tool with one finger; pinch with two                             |
| mouse   | primary button                                  | selected tool                                                             |
| mouse   | middle button, or space held                    | pan                                                                       |

When a second touch lands during a one-finger stroke that began under 150 ms ago, the stroke is
cancelled and the gesture becomes a pinch.

**Pressure.** Real pressure is used as reported, through a gentle response curve
(`pressure^0.7`) so light strokes are not invisible. Without a sensor (mouse, most touch), pressure
is derived from speed: slower is heavier, low-pass filtered so width changes smoothly.

**Stabilisation.** A streaming filter pulls each sample toward the raw input by a factor that
grows with speed: slow, deliberate movement is smoothed more (removing jitter), fast movement
follows the pen (no lag). The final sample always snaps to the true pen-up position.

**Samples kept.** A sample closer than 0.3 page units to the previous kept sample (at the current
zoom, a fraction of a device pixel) is dropped unless its pressure differs noticeably. On commit
the trace is simplified with a small tolerance (0.1 page units) that also preserves pressure
changes — typically removing 30–60 % of samples with no visible difference.

## 4. Stroke geometry — the look of the ink

A stroke is rendered as a **filled outline**, not a stroked path, so width can vary along it.

`buildStrokeOutline(samples, style) → Float32Array` (a closed polygon in page space):

1. Width at sample _i_: `style.width × widthFactor(pressure_i)`; for `pen`,
   `widthFactor(p) = 0.35 + 1.3·p` (so 0.5 → 1.0); for `highlighter`, constant 1.
2. Smooth the centreline with Catmull-Rom subdivision where the turn angle or the gap warrants it.
3. Offset each point by ±half-width along the normal; at sharp turns insert a round join; cap both
   ends with semicircles; taper pen strokes at start and end over a short distance.
4. A single-sample stroke (a dot) is a circle.

The outline is filled with the non-zero winding rule, so self-overlap inside one stroke never
double-darkens — essential for the translucent highlighter.

`strokeBounds` is the samples' bounds expanded by half the maximum width, mapped through the
stroke's transform.

**Layers and blending.** Highlighter strokes are painted on the canvas _beneath_ the text layer;
pen strokes on the canvas _above_ it. Highlighter colour is applied with normal alpha per stroke;
overlap between different highlighter strokes darkens, as on paper.

## 5. Scene and hit-testing

`InkScene` mirrors the strokes of a `PageDocument` and adds what tools and renderers need:
bounds, layer, and a spatial index entry. It subscribes to `PageDocument.onChange` and applies
`added`/`updated`/`removed` incrementally, emitting the damaged page rectangle for the renderer.

`SpatialGrid` buckets element ids by 256-unit cells. `query(rect)` returns candidates; callers
confirm against exact bounds. Strokes spanning more than 64 cells go in an overflow list.

Hit tests work in the stroke's local space (the query is mapped through the inverse transform), so
samples never need transforming:

- `strokesTouchingCircle(center, radius)` — stroke eraser, tap-select.
- `strokesCrossingSegment(from, to, radius)` — eraser drag between two samples.
- `strokesInsidePolygon(polygon, mode)` — lasso; a stroke is selected when at least 70 % of its
  samples are inside (or, for tiny strokes, its centre is).

## 6. Rendering

Three canvases, stacked by the app with the text layer between them:

```
  ┌────────────────────────────┐
  │ live canvas  (wet stroke, selection overlay)       pointer-events: none
  │ ink canvas   (committed pen strokes)
  │ ── DOM text layer and images (owned by the app) ──
  │ highlighter canvas (committed highlighter strokes)
  │ paper (CSS background or canvas)
  └────────────────────────────┘
```

**Committed strokes** (`StrokeRenderer`): on a damage rectangle, clear it, clip to it, query the
grid, and fill the cached `Path2D` of each stroke in `(z, id)` order under the viewport transform.
`Path2D` objects are in page space and survive pan and zoom.

**Pan and zoom.** During a gesture the existing bitmap is re-drawn translated and scaled (one
`drawImage`), and newly exposed strips are painted properly; when the gesture settles (120 ms
without change) the canvas is repainted crisply at the new zoom.

**The wet stroke** (`LiveStrokeLayer`): the live canvas is cleared only at stroke start and end.
Each input batch draws just the outline of the newest few samples as an independent convex piece
(overlapping the previous piece, which for opaque ink is invisible). A translucent highlighter
instead draws the whole wet stroke each frame into the cleared live canvas at full opacity, with
the canvas element's CSS `opacity` set to the highlighter's alpha, so overlap within the stroke
never shows. The predicted tail is drawn last and erased by the next batch.

**Commit without a flicker.** On pen-up the tool commits to the document; the scene's change
event paints the final stroke on the ink canvas in the same task, and the live canvas is cleared
after that paint.

**Resolution.** Canvases are sized `cssSize × devicePixelRatio`, capped so the backing store never
exceeds 16 megapixels.

## 7. Tools

```ts
interface Tool {
  readonly id: ToolId;
  onPointerDown(sample: PointerSample, context: ToolContext): void;
  onPointerMove(
    samples: readonly PointerSample[],
    predicted: readonly PointerSample[],
    context: ToolContext,
  ): void;
  onPointerUp(sample: PointerSample, context: ToolContext): void;
  onCancel(context: ToolContext): void;
  /** Cursor to show over the surface. */
  readonly cursor: string;
}
```

`ToolContext` gives a tool the `PageDocument`, the `InkScene`, the live layer, the current
viewport, the selection, the settings, and `requestRender()`. Tools hold only per-gesture state
and reset it in `onPointerUp`/`onCancel`.

| Tool                  | Behaviour                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Pen / highlighter** | Collects stabilised samples, feeds the live layer, commits one `addStroke` on pen-up. Hold still ≥ 500 ms before lifting: run the shape recogniser; on a match, replace the wet stroke with the clean shape (still one undo step; undo once returns the raw stroke).                                                                                                                                                 |
| **Eraser — stroke**   | Removes every stroke the eraser circle crosses during the drag; one transaction per gesture. Erased strokes dim immediately and disappear on commit.                                                                                                                                                                                                                                                                 |
| **Eraser — precise**  | Cuts strokes where the eraser circle passes: `splitStroke(stroke, eraserPath, radius)` returns the surviving pieces; commit is one `replaceStrokes`.                                                                                                                                                                                                                                                                 |
| **Lasso**             | Drag to draw a closed selection path; tap a stroke to select it; tap empty paper to clear. With a selection: drag inside to move, corner handles scale, the top handle rotates. Transforms preview by drawing the selection through a temporary transform and commit once on release via `transformElements`. Text blocks and images whose bounds fall inside the lasso are selected too (bounds come from the app). |
| **Insert space**      | Drag vertically from a horizontal line: everything whose top is below the line moves by the drag distance (down to add, up to remove, never overlapping content above the line). One `transformElements` on release.                                                                                                                                                                                                 |
| **Pan**               | Drags the viewport.                                                                                                                                                                                                                                                                                                                                                                                                  |

Selection actions exposed on the controller: `deleteSelection`, `duplicateSelection`,
`setSelectionStyle`, `bringSelectionToFront`, `sendSelectionToBack`, `copySelection`,
`pasteStrokes`, `selectAll`.

## 8. Shape recognition

`recognizeShape(samples) → RecognizedShape | null`, pure:

1. Resample the trace to 64 points; compute its bounds, length and closedness (end-to-start gap
   relative to length).
2. **Line**: open, and the maximum deviation from the chord is under 4 % of its length. **Arrow**:
   a line followed by a short back-and-forth head.
3. Closed traces: find corners by turn-angle peaks. Three → **triangle**; four with near-right
   angles → **rectangle** (axis-aligned if within 8°); otherwise compare to the best-fit
   **ellipse** by mean radial error.
4. Return `null` when no candidate fits well: a wrong snap is worse than none.

`buildShapeSamples(shape)` returns clean samples with constant pressure, densely enough sampled
for the renderer, so a recognised shape is an ordinary stroke in the document.

## 9. `InkController` — the public face

```ts
const controller = createInkController({
  page, // PageDocument
  canvases: { highlighter, ink, live },
  getElementBounds, // (id) => Rect | null — for text blocks and images
  settings, // InkSettings (tool, pen presets, draw-with-touch)
});

controller.setViewport(viewport);
controller.handlePointerEvent(event); // down / move / up / cancel, from the app's router
controller.handleWheel(event);
controller.onViewportChange(listener); // the engine pans and zooms; the app follows
controller.onSelectionChange(listener);
controller.selection; // ids + bounds, for the app's contextual toolbar
controller.destroy();
```

The controller is the only class the app constructs. It owns the scene, the renderers, the tools
and a `requestAnimationFrame` loop that coalesces all painting into one pass per frame.

## 10. Testing strategy

- **Pure units** (Node): codec round-trips, outline invariants (closed, finite, encloses the
  centreline), simplification error bounds, splitter (pieces ⊂ original, erased region empty),
  hit-testing against brute force on random scenes, shape recogniser on synthetic and jittered
  shapes, classifier state machine tables.
- **Rendering and interaction** (Playwright, real Chromium): dispatch synthetic `PointerEvent`s
  with `pointerType: 'pen'` and varying pressure; assert on document contents and on canvas pixels
  (ink exists where drawn, is gone where erased); pan, zoom and reload persistence.
- **Performance checks** (Playwright): 10 000-stroke page — time to first paint and per-frame cost
  while panning, with thresholds loose enough for CI and tight enough to catch an O(n²).
