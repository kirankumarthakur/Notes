import type { PathSink } from '../geometry/path-sink';

/**
 * The part of `CanvasRenderingContext2D` the ink renderers use, and nothing else. A real 2D
 * context satisfies it as it is; tests paint into a recording implementation instead, so what
 * is painted, in what order and under which clip can be asserted without a browser.
 *
 * Paths given to `fill` and `stroke` are whatever the renderer's path factory made: `Path2D`
 * objects in a browser. A context is only ever handed paths from the factory it is paired with.
 */
export interface DrawingContext extends PathSink {
  fillStyle: string | CanvasGradient | CanvasPattern;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  globalAlpha: number;

  save(): void;
  restore(): void;
  /** Replaces the current transform; arguments in the order of `Affine`. */
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  setLineDash(segments: number[]): void;

  clearRect(x: number, y: number, width: number, height: number): void;
  fillRect(x: number, y: number, width: number, height: number): void;

  beginPath(): void;
  rect(x: number, y: number, width: number, height: number): void;
  /** Intersects the clip with the current path. */
  clip(): void;

  /** Fills the current path. */
  fill(fillRule?: CanvasFillRule): void;
  /** Fills a path made by the paired path factory. */
  fill(path: PathSink, fillRule?: CanvasFillRule): void;
  /** Strokes the current path. */
  stroke(): void;
  /** Strokes a path made by the paired path factory. */
  stroke(path: PathSink): void;

  /**
   * Copies another canvas's bitmap, its top-left corner at (`x`, `y`) in the current
   * transform. The engine only ever passes the canvas of another surface.
   */
  drawImage(image: SurfaceCanvas | CanvasImageSource, x: number, y: number): void;
}

/**
 * The part of a canvas element the engine needs: a bitmap of a settable size and a 2D context
 * on it. `HTMLCanvasElement` and `OffscreenCanvas` both satisfy it.
 */
export interface SurfaceCanvas {
  /** Bitmap width in pixels. Assigning it reallocates and clears the bitmap. */
  width: number;
  /** Bitmap height in pixels. */
  height: number;
  getContext(contextId: '2d', settings?: CanvasRenderingContext2DSettings): DrawingContext | null;
}

/** Makes an empty path that a {@link DrawingContext} can fill: `() => new Path2D()` in a browser. */
export type PathFactory = () => PathSink;

/** The path factory for real canvases. */
export function createPath2D(): PathSink {
  return new Path2D();
}
