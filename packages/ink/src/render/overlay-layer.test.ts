import { rotationAffine, strokeSamplesFromPoints } from '@inkleaf/core';
import { describe, expect, it } from 'vitest';
import { RecordingPathSink } from '../geometry/path-sink';
import { addCapsuleToPath, segmentCapsule } from '../geometry/stroke-shape';
import { RecordingCanvas } from '../testing/recording-canvas';
import type { Viewport } from '../viewport';
import { CanvasSurface } from './canvas-surface';
import { darkThemeInkColor } from './ink-color';
import type { OverlayInk } from './overlay-layer';
import { DEFAULT_OVERLAY_THEME, OverlayLayer } from './overlay-layer';
import { SELECTION_FRAME_PADDING_PX, SELECTION_HANDLE_RADIUS_PX } from './selection-frame';

const VIEWPORT: Viewport = {
  pageOriginX: 100,
  pageOriginY: 50,
  zoom: 2,
  surfaceWidth: 400,
  surfaceHeight: 300,
};
const CANVAS_SIZE = { cssWidth: 400, cssHeight: 300, pixelWidth: 800, pixelHeight: 600 };
/** Surface space on a 2× display. */
const SURFACE_TRANSFORM = [2, 0, 0, 2, 0, 0];
const ACCENT = DEFAULT_OVERLAY_THEME.accentColor;

function createOverlay(): {
  canvas: RecordingCanvas;
  surface: CanvasSurface;
  overlay: OverlayLayer;
} {
  const canvas = new RecordingCanvas();
  const surface = new CanvasSurface(canvas);
  surface.resize(CANVAS_SIZE);
  canvas.takeOperations();
  const overlay = new OverlayLayer({ surface });
  overlay.setViewport(VIEWPORT);
  overlay.render();
  return { canvas, surface, overlay };
}

const TAIL: OverlayInk = {
  samples: strokeSamplesFromPoints([
    { x: 110, y: 60 },
    { x: 120, y: 60 },
    { x: 130, y: 64 },
    { x: 140, y: 70 },
  ]),
  halfWidths: new Float32Array([2, 2, 1.5, 1]),
  fromIndex: 1,
  color: '#1a1a1aff',
};

describe('OverlayLayer', () => {
  it('paints nothing while there is nothing to show', () => {
    const { canvas, overlay } = createOverlay();
    expect(canvas.operations).toEqual([]);
    expect(overlay.needsRender).toBe(false);
  });

  it('paints the ink tail from the given sample, as the capsules a stroke is made of', () => {
    const { canvas, overlay } = createOverlay();
    overlay.setInkTail(TAIL);
    expect(overlay.needsRender).toBe(true);
    overlay.render();

    const fills = canvas.operationsOf('fill');
    expect(fills).toHaveLength(1);
    expect(fills[0]).toMatchObject({
      fillStyle: '#1a1a1aff',
      fillRule: 'nonzero',
      transform: [4, 0, 0, 4, -400, -200],
    });
    const expected = new RecordingPathSink();
    addCapsuleToPath(expected, segmentCapsule(TAIL.samples, TAIL.halfWidths, 1));
    addCapsuleToPath(expected, segmentCapsule(TAIL.samples, TAIL.halfWidths, 2));
    expect(fills[0]?.commands).toEqual(expected.commands);
    expect(overlay.needsRender).toBe(false);
    expect(canvas.context.saveDepth).toBe(0);
  });

  it('paints a tail of one sample as its dot and maps its colour', () => {
    const { canvas, surface } = createOverlay();
    const overlay = new OverlayLayer({ surface, colorMap: darkThemeInkColor });
    overlay.setViewport(VIEWPORT);
    overlay.setInkTail({
      samples: strokeSamplesFromPoints([{ x: 110, y: 60 }]),
      halfWidths: new Float32Array([3]),
      fromIndex: 0,
      color: '#1a1a1aff',
    });
    overlay.render();
    const [fill] = canvas.operationsOf('fill');
    expect(fill?.fillStyle).toBe('#e5e5e5ff');
    expect(fill?.commands[1]).toMatchObject({ type: 'arc', centerX: 110, centerY: 60, radius: 3 });
  });

  it('redraws from a clean canvas whenever something changes, and not otherwise', () => {
    const { canvas, overlay } = createOverlay();
    overlay.setInkTail(TAIL);
    overlay.render();
    canvas.takeOperations();

    overlay.render();
    expect(canvas.operations).toEqual([]);

    overlay.setShapePreview({ ...TAIL, fromIndex: 0, color: '#ff0000ff' });
    overlay.render();
    const operations = canvas.takeOperations();
    expect(operations.map((operation) => operation.type)).toEqual(['clearRect', 'fill', 'fill']);
    expect(operations[0]).toMatchObject({ rect: { x: 0, y: 0, width: 800, height: 600 } });
    // The preview is under the tail.
    expect(canvas.operations).toEqual([]);
    const fills = operations.filter((operation) => operation.type === 'fill');
    expect(fills.map((fill) => fill.fillStyle)).toEqual(['#ff0000ff', '#1a1a1aff']);

    overlay.setInkTail(null);
    overlay.setShapePreview(null);
    overlay.render();
    expect(canvas.takeOperations().map((operation) => operation.type)).toEqual(['clearRect']);
    overlay.setInkTail(null);
    overlay.render();
    expect(canvas.operations).toEqual([]);
  });

  it('draws an upright selection frame on pixel centres, with its handles', () => {
    const { canvas, overlay } = createOverlay();
    overlay.setSelectionFrame({
      rect: { x: 150, y: 100, width: 100, height: 50 },
      transform: null,
      hasHandles: true,
    });
    overlay.render();

    const strokes = canvas.operationsOf('stroke');
    const pad = SELECTION_FRAME_PADDING_PX;
    expect(strokes[0]).toMatchObject({
      strokeStyle: ACCENT,
      lineWidth: 1,
      lineDash: [],
      transform: SURFACE_TRANSFORM,
    });
    expect(strokes[0]?.commands).toEqual([
      { type: 'moveTo', x: 100 - pad + 0.5, y: 100 - pad + 0.5 },
      { type: 'lineTo', x: 300 + pad + 0.5, y: 100 - pad + 0.5 },
      { type: 'lineTo', x: 300 + pad + 0.5, y: 200 + pad + 0.5 },
      { type: 'lineTo', x: 100 - pad + 0.5, y: 200 + pad + 0.5 },
      { type: 'closePath' },
    ]);
    // The frame, the stem of the rotation handle, and five handle outlines.
    expect(strokes).toHaveLength(7);
    const handleFills = canvas.operationsOf('fill');
    expect(handleFills).toHaveLength(5);
    for (const fill of handleFills) {
      expect(fill.fillStyle).toBe(DEFAULT_OVERLAY_THEME.handleColor);
      expect(fill.commands[1]).toMatchObject({ type: 'arc', radius: SELECTION_HANDLE_RADIUS_PX });
    }
  });

  it('leaves a rotated selection frame where it is: it has no pixel grid to sit on', () => {
    const { canvas, overlay } = createOverlay();
    overlay.setSelectionFrame({
      rect: { x: 150, y: 100, width: 100, height: 50 },
      transform: rotationAffine(Math.PI / 6, { x: 200, y: 125 }),
      hasHandles: false,
    });
    overlay.render();

    const [outline] = canvas.operationsOf('stroke');
    const corners = (outline?.commands ?? []).flatMap((command) =>
      command.type === 'moveTo' || command.type === 'lineTo' ? [command] : [],
    );
    expect(corners).toHaveLength(4);
    const [first, second, third, fourth] = corners;
    // Still a rectangle of the padded size; snapping its corners would bend it.
    const pad = SELECTION_FRAME_PADDING_PX;
    const side = (from: typeof first, to: typeof first): number =>
      Math.hypot((to?.x ?? 0) - (from?.x ?? 0), (to?.y ?? 0) - (from?.y ?? 0));
    expect(side(first, second)).toBeCloseTo(200 + 2 * pad, 9);
    expect(side(second, third)).toBeCloseTo(100 + 2 * pad, 9);
    expect(side(third, fourth)).toBeCloseTo(200 + 2 * pad, 9);
    expect(side(first, third)).toBeCloseTo(Math.hypot(200 + 2 * pad, 100 + 2 * pad), 9);
  });

  it('draws a move-only selection frame without handles', () => {
    const { canvas, overlay } = createOverlay();
    overlay.setSelectionFrame({
      rect: { x: 150, y: 100, width: 100, height: 50 },
      transform: null,
      hasHandles: false,
    });
    overlay.render();
    expect(canvas.operationsOf('stroke')).toHaveLength(1);
    expect(canvas.operationsOf('fill')).toEqual([]);
  });

  it('draws the eraser ring at its page position and size', () => {
    const { canvas, overlay } = createOverlay();
    overlay.setEraserCursor({ center: { x: 150, y: 100 }, radius: 8 });
    overlay.render();
    const [ring] = canvas.operationsOf('stroke');
    expect(ring).toMatchObject({
      strokeStyle: DEFAULT_OVERLAY_THEME.cursorColor,
      transform: SURFACE_TRANSFORM,
    });
    expect(ring?.commands[1]).toEqual({
      type: 'arc',
      centerX: 100,
      centerY: 100,
      radius: 16,
      startAngle: 0,
      endAngle: 2 * Math.PI,
    });
  });

  it('draws the lasso dashed, and shaded once it is closed', () => {
    const { canvas, overlay } = createOverlay();
    const points = [
      { x: 110, y: 60 },
      { x: 160, y: 60 },
      { x: 160, y: 110 },
    ];
    overlay.setLassoPath({ points, isClosed: false });
    overlay.render();
    let [outline] = canvas.operationsOf('stroke');
    expect(outline).toMatchObject({ strokeStyle: ACCENT, lineDash: [6, 4] });
    expect(outline?.commands.filter((command) => command.type === 'closePath')).toEqual([]);
    expect(outline?.commands.at(-1)).toEqual({ type: 'lineTo', x: 120, y: 120 });
    expect(canvas.operationsOf('fill')).toEqual([]);

    canvas.takeOperations();
    overlay.setLassoPath({ points, isClosed: true });
    overlay.render();
    [outline] = canvas.operationsOf('stroke');
    expect(outline?.commands.at(-1)).toEqual({ type: 'closePath' });
    const [shade] = canvas.operationsOf('fill');
    expect(shade).toMatchObject({ fillStyle: ACCENT });
    expect(shade?.globalAlpha).toBeLessThan(0.2);
    expect(outline?.globalAlpha).toBe(1);
  });

  it('draws the insert-space guide: the split line, the moved line and the band between', () => {
    const { canvas, overlay } = createOverlay();
    overlay.setSpaceGuide({ lineY: 100, offsetY: 30 });
    overlay.render();
    const [band] = canvas.operationsOf('fillRect');
    expect(band).toMatchObject({ rect: { x: 0, y: 100.5, width: 400, height: 60 } });
    const strokes = canvas.operationsOf('stroke');
    expect(strokes.map((stroke) => stroke.lineDash)).toEqual([[4, 4], []]);
    expect(strokes[0]?.commands).toEqual([
      { type: 'moveTo', x: 0, y: 160.5 },
      { type: 'lineTo', x: 400, y: 160.5 },
    ]);
    expect(strokes[1]?.commands).toEqual([
      { type: 'moveTo', x: 0, y: 100.5 },
      { type: 'lineTo', x: 400, y: 100.5 },
    ]);

    canvas.takeOperations();
    overlay.setSpaceGuide({ lineY: 100, offsetY: 0 });
    overlay.render();
    expect(canvas.operationsOf('fillRect')).toEqual([]);
    expect(canvas.operationsOf('stroke')).toHaveLength(1);
  });

  it('shades the band above the split line when space is being removed', () => {
    const { canvas, overlay } = createOverlay();
    overlay.setSpaceGuide({ lineY: 100, offsetY: -20 });
    overlay.render();
    const [band] = canvas.operationsOf('fillRect');
    expect(band).toMatchObject({ rect: { x: 0, y: 60.5, width: 400, height: 40 } });
  });

  it('follows the viewport and the theme', () => {
    const { canvas, overlay } = createOverlay();
    overlay.setEraserCursor({ center: { x: 150, y: 100 }, radius: 8 });
    overlay.render();
    canvas.takeOperations();

    overlay.setViewport({ ...VIEWPORT, zoom: 1 });
    overlay.setTheme({ ...DEFAULT_OVERLAY_THEME, cursorColor: '#ff00ff' });
    overlay.render();
    const [ring] = canvas.operationsOf('stroke');
    expect(ring?.strokeStyle).toBe('#ff00ff');
    expect(ring?.commands[1]).toMatchObject({ centerX: 50, centerY: 50, radius: 8 });
  });

  it('keeps the ring of a very small eraser a pixel across', () => {
    const { canvas, overlay } = createOverlay();
    overlay.setEraserCursor({ center: { x: 150, y: 100 }, radius: 0.1 });
    overlay.render();
    expect(canvas.operationsOf('stroke')[0]?.commands[1]).toMatchObject({
      type: 'arc',
      radius: 0.5,
    });
  });

  it('wipes the feedback of a gesture when nothing else is shown', () => {
    const { canvas, overlay } = createOverlay();
    overlay.setEraserCursor({ center: { x: 150, y: 100 }, radius: 8 });
    overlay.render();
    canvas.takeOperations();

    overlay.clearGestureFeedback();
    expect(overlay.needsRender).toBe(true);
    overlay.render();
    expect(canvas.operations.map((operation) => operation.type)).toEqual(['clearRect']);
  });

  it('clears the feedback of a gesture and keeps the selection frame', () => {
    const { canvas, overlay } = createOverlay();
    overlay.setInkTail(TAIL);
    overlay.setEraserCursor({ center: { x: 150, y: 100 }, radius: 8 });
    overlay.setLassoPath({ points: [{ x: 110, y: 60 }], isClosed: false });
    overlay.setSpaceGuide({ lineY: 100, offsetY: 30 });
    overlay.setSelectionFrame({
      rect: { x: 150, y: 100, width: 100, height: 50 },
      transform: null,
      hasHandles: false,
    });
    overlay.clearGestureFeedback();
    overlay.render();
    expect(canvas.operationsOf('stroke')).toHaveLength(1);
    expect(canvas.operationsOf('fill')).toEqual([]);
    expect(canvas.operationsOf('fillRect')).toEqual([]);
  });

  it('redraws after the bitmap was resized, without being told', () => {
    const { canvas, surface, overlay } = createOverlay();
    overlay.setEraserCursor({ center: { x: 150, y: 100 }, radius: 8 });
    overlay.render();
    surface.resize({ ...CANVAS_SIZE, pixelWidth: 1_200, pixelHeight: 900 });
    canvas.takeOperations();

    expect(overlay.needsRender).toBe(true);
    overlay.render();
    // The fresh bitmap is already blank: no clear, just the ring at the new scale.
    expect(canvas.operations.map((operation) => operation.type)).toEqual(['fill', 'stroke']);
    expect(canvas.operationsOf('stroke')[0]?.transform).toEqual([3, 0, 0, 3, 0, 0]);
  });

  it('shows nothing after destroy', () => {
    const { canvas, overlay } = createOverlay();
    overlay.setInkTail(TAIL);
    overlay.destroy();
    overlay.render();
    expect(canvas.operations).toEqual([]);
    expect(overlay.needsRender).toBe(false);
  });
});
