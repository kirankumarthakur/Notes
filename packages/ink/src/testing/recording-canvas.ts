import type { Affine, Rect } from '@inkleaf/core';
import { IDENTITY_AFFINE, transformRect } from '@inkleaf/core';
import type { PathCommand, PathSink } from '../geometry/path-sink';
import { RecordingPathSink } from '../geometry/path-sink';
import type { DrawingContext, SurfaceCanvas } from '../render/drawing-context';

/**
 * A canvas and 2D context that paint nothing and remember everything, so that renderers can be
 * tested in Node: what was painted, in what order, with which style, transform and clip.
 * Test support only; it is not part of the package's API.
 */

/** The drawing state an operation was performed under. */
export interface PaintState {
  /** The transform in force, user space to bitmap pixels. */
  readonly transform: Affine;
  /** The clip in bitmap pixels, or `null` when nothing is clipped. */
  readonly clip: Rect | null;
  readonly globalAlpha: number;
}

export type PaintOperation =
  | ({ readonly type: 'clearRect'; readonly rect: Rect } & PaintState)
  | ({ readonly type: 'fillRect'; readonly rect: Rect; readonly fillStyle: string } & PaintState)
  | ({
      readonly type: 'fill';
      /** The path object that was filled, or `null` for the context's current path. */
      readonly path: PathSink | null;
      /** What the filled path consisted of at the time. */
      readonly commands: readonly PathCommand[];
      readonly fillRule: CanvasFillRule;
      readonly fillStyle: string;
    } & PaintState)
  | ({
      readonly type: 'stroke';
      readonly path: PathSink | null;
      readonly commands: readonly PathCommand[];
      readonly strokeStyle: string;
      readonly lineWidth: number;
      readonly lineCap: CanvasLineCap;
      readonly lineJoin: CanvasLineJoin;
      readonly lineDash: readonly number[];
    } & PaintState)
  | ({
      readonly type: 'drawImage';
      readonly image: SurfaceCanvas | CanvasImageSource;
      readonly x: number;
      readonly y: number;
    } & PaintState)
  /** The bitmap was reallocated: everything painted before is gone. */
  | { readonly type: 'resize'; readonly width: number; readonly height: number };

export type PaintOperationOf<Type extends PaintOperation['type']> = Extract<
  PaintOperation,
  { type: Type }
>;

interface ContextState {
  transform: Affine;
  clip: Rect | null;
  globalAlpha: number;
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  lineDash: number[];
}

function initialState(): ContextState {
  return {
    transform: IDENTITY_AFFINE,
    clip: null,
    globalAlpha: 1,
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    lineDash: [],
  };
}

function intersectRects(first: Rect, second: Rect): Rect {
  const x = Math.max(first.x, second.x);
  const y = Math.max(first.y, second.y);
  const right = Math.min(first.x + first.width, second.x + second.width);
  const bottom = Math.min(first.y + first.height, second.y + second.height);
  return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}

function styleText(style: string | CanvasGradient | CanvasPattern): string {
  if (typeof style !== 'string') {
    throw new TypeError('The recording context only records colour strings');
  }
  return style;
}

/** A {@link DrawingContext} that records every painting call. */
export class RecordingContext implements DrawingContext {
  /** Every operation so far, oldest first. Shared with the canvas the context belongs to. */
  readonly operations: PaintOperation[];
  private state = initialState();
  private readonly stack: ContextState[] = [];
  private currentPath = new RecordingPathSink();
  /** The rectangles added to the current path with `rect`, for clipping. */
  private currentRects: Rect[] = [];

  constructor(operations: PaintOperation[] = []) {
    this.operations = operations;
  }

  get fillStyle(): string {
    return this.state.fillStyle;
  }
  set fillStyle(style: string | CanvasGradient | CanvasPattern) {
    this.state.fillStyle = styleText(style);
  }

  get strokeStyle(): string {
    return this.state.strokeStyle;
  }
  set strokeStyle(style: string | CanvasGradient | CanvasPattern) {
    this.state.strokeStyle = styleText(style);
  }

  get lineWidth(): number {
    return this.state.lineWidth;
  }
  set lineWidth(width: number) {
    this.state.lineWidth = width;
  }

  get lineCap(): CanvasLineCap {
    return this.state.lineCap;
  }
  set lineCap(cap: CanvasLineCap) {
    this.state.lineCap = cap;
  }

  get lineJoin(): CanvasLineJoin {
    return this.state.lineJoin;
  }
  set lineJoin(join: CanvasLineJoin) {
    this.state.lineJoin = join;
  }

  get globalAlpha(): number {
    return this.state.globalAlpha;
  }
  set globalAlpha(alpha: number) {
    this.state.globalAlpha = alpha;
  }

  /** Number of `save` calls not yet matched by a `restore`. */
  get saveDepth(): number {
    return this.stack.length;
  }

  /** Puts the context back in its initial state, as reallocating the bitmap does. */
  reset(): void {
    this.state = initialState();
    this.stack.length = 0;
    this.beginPath();
  }

  save(): void {
    this.stack.push({ ...this.state, lineDash: [...this.state.lineDash] });
  }

  restore(): void {
    const saved = this.stack.pop();
    if (saved !== undefined) {
      this.state = saved;
    }
  }

  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.state.transform = [a, b, c, d, e, f];
  }

  setLineDash(segments: number[]): void {
    this.state.lineDash = [...segments];
  }

  clearRect(x: number, y: number, width: number, height: number): void {
    this.operations.push({
      type: 'clearRect',
      rect: { x, y, width, height },
      ...this.paintState(),
    });
  }

  fillRect(x: number, y: number, width: number, height: number): void {
    this.operations.push({
      type: 'fillRect',
      rect: { x, y, width, height },
      fillStyle: this.state.fillStyle,
      ...this.paintState(),
    });
  }

  beginPath(): void {
    this.currentPath = new RecordingPathSink();
    this.currentRects = [];
  }

  moveTo(x: number, y: number): void {
    this.currentPath.moveTo(x, y);
  }

  lineTo(x: number, y: number): void {
    this.currentPath.lineTo(x, y);
  }

  arc(
    centerX: number,
    centerY: number,
    radius: number,
    startAngle: number,
    endAngle: number,
  ): void {
    this.currentPath.arc(centerX, centerY, radius, startAngle, endAngle);
  }

  closePath(): void {
    this.currentPath.closePath();
  }

  rect(x: number, y: number, width: number, height: number): void {
    this.currentRects.push({ x, y, width, height });
    this.currentPath.moveTo(x, y);
    this.currentPath.lineTo(x + width, y);
    this.currentPath.lineTo(x + width, y + height);
    this.currentPath.lineTo(x, y + height);
    this.currentPath.closePath();
  }

  clip(): void {
    const onlyRect = this.currentRects[0];
    if (onlyRect === undefined || this.currentRects.length !== 1) {
      throw new TypeError('The recording context only clips to a single rectangle');
    }
    const clip = transformRect(this.state.transform, onlyRect);
    this.state.clip = this.state.clip === null ? clip : intersectRects(this.state.clip, clip);
  }

  fill(pathOrRule?: PathSink | CanvasFillRule, fillRule?: CanvasFillRule): void {
    const path = typeof pathOrRule === 'object' ? pathOrRule : null;
    const rule = typeof pathOrRule === 'string' ? pathOrRule : fillRule;
    this.operations.push({
      type: 'fill',
      path,
      commands: this.commandsOf(path),
      fillRule: rule ?? 'nonzero',
      fillStyle: this.state.fillStyle,
      ...this.paintState(),
    });
  }

  stroke(path?: PathSink): void {
    this.operations.push({
      type: 'stroke',
      path: path ?? null,
      commands: this.commandsOf(path ?? null),
      strokeStyle: this.state.strokeStyle,
      lineWidth: this.state.lineWidth,
      lineCap: this.state.lineCap,
      lineJoin: this.state.lineJoin,
      lineDash: [...this.state.lineDash],
      ...this.paintState(),
    });
  }

  drawImage(image: SurfaceCanvas | CanvasImageSource, x: number, y: number): void {
    this.operations.push({ type: 'drawImage', image, x, y, ...this.paintState() });
  }

  private paintState(): PaintState {
    return {
      transform: this.state.transform,
      clip: this.state.clip,
      globalAlpha: this.state.globalAlpha,
    };
  }

  private commandsOf(path: PathSink | null): readonly PathCommand[] {
    if (path === null) {
      return [...this.currentPath.commands];
    }
    if (!(path instanceof RecordingPathSink)) {
      throw new TypeError('The recording context only paints paths from createRecordingPath');
    }
    return [...path.commands];
  }
}

/** A {@link SurfaceCanvas} whose context is a {@link RecordingContext}. */
export class RecordingCanvas implements SurfaceCanvas {
  /** Every operation on this canvas, oldest first, including reallocations of its bitmap. */
  readonly operations: PaintOperation[] = [];
  readonly context = new RecordingContext(this.operations);
  /** Stands in for the element's inline style. */
  readonly style = { opacity: '' };
  /** The settings `getContext` was last called with. */
  contextSettings: CanvasRenderingContext2DSettings | undefined;
  private bitmapWidth = 300;
  private bitmapHeight = 150;

  get width(): number {
    return this.bitmapWidth;
  }
  set width(width: number) {
    this.bitmapWidth = width;
    this.reallocate();
  }

  get height(): number {
    return this.bitmapHeight;
  }
  set height(height: number) {
    this.bitmapHeight = height;
    this.reallocate();
  }

  getContext(_contextId: '2d', settings?: CanvasRenderingContext2DSettings): RecordingContext {
    this.contextSettings = settings;
    return this.context;
  }

  /** Returns the operations recorded so far and forgets them. */
  takeOperations(): PaintOperation[] {
    return this.operations.splice(0);
  }

  /** The recorded operations of one type, oldest first. */
  operationsOf<Type extends PaintOperation['type']>(type: Type): PaintOperationOf<Type>[] {
    return this.operations.filter(
      (operation): operation is PaintOperationOf<Type> => operation.type === type,
    );
  }

  private reallocate(): void {
    this.context.reset();
    this.operations.push({ type: 'resize', width: this.bitmapWidth, height: this.bitmapHeight });
  }
}

/** The path factory to pair with a {@link RecordingContext}. */
export function createRecordingPath(): RecordingPathSink {
  return new RecordingPathSink();
}
