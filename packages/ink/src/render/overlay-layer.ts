import type { Point, StrokeSamples } from '@inkleaf/core';
import type { Viewport } from '../viewport';
import { pageToSurface } from '../viewport';
import type { CanvasSurface } from './canvas-surface';
import type { DrawingContext } from './drawing-context';
import type { InkColorMap } from './ink-color';
import { STORED_INK_COLORS } from './ink-color';
import type { SelectionFrame } from './selection-frame';
import { SELECTION_HANDLE_RADIUS_PX, selectionFrameOutline } from './selection-frame';
import { addTraceCapsulesToPath } from './wet-ink-layer';

/**
 * Ink shown on the overlay rather than on a wet or committed canvas, because it may change or
 * vanish at the next event: the provisional tail of the stroke in progress, or the preview of
 * a recognised shape.
 */
export interface OverlayInk {
  /** The trace in page space. */
  readonly samples: StrokeSamples;
  /** One half-width per sample, in page units. */
  readonly halfWidths: Float32Array;
  /**
   * The first sample to draw from. For a tail this is the last sample whose capsule is already
   * on the wet canvas, so that the tail joins it without a gap.
   */
  readonly fromIndex: number;
  /** The stroke's stored colour, `#rrggbbaa`. */
  readonly color: string;
}

/** The eraser's footprint, in page space. */
export interface EraserCursor {
  readonly center: Point;
  /** In page units. */
  readonly radius: number;
}

/** The lasso being drawn, in page space. */
export interface LassoPath {
  readonly points: readonly Point[];
  /** True once the lasso is to be read as a closed region; it is then shaded. */
  readonly isClosed: boolean;
}

/** The insert-space tool's guide: where the page is split and how far the lower part moves. */
export interface SpaceGuide {
  /** The page y of the line the drag started from. */
  readonly lineY: number;
  /** How far everything below the line is being moved, in page units; negative removes space. */
  readonly offsetY: number;
}

/** Colours of the overlay's own marks. Ink keeps its own colour. */
export interface OverlayTheme {
  /** Selection frame, lasso and guides. */
  readonly accentColor: string;
  /** The inside of a handle. */
  readonly handleColor: string;
  /** The eraser's ring. */
  readonly cursorColor: string;
}

export const DEFAULT_OVERLAY_THEME: OverlayTheme = {
  accentColor: '#2f6fed',
  handleColor: '#ffffff',
  cursorColor: '#5f6672',
};

export interface OverlayLayerOptions {
  /** The overlay canvas, topmost of the stack. */
  readonly surface: CanvasSurface;
  readonly theme?: OverlayTheme;
  /** Maps stored ink colours to displayed ones, e.g. for a dark page. */
  readonly colorMap?: InkColorMap;
}

const LASSO_DASH_PX = [6, 4];
const GUIDE_DASH_PX = [4, 4];
/** Opacity of the shading inside a closed lasso and of the band of inserted space. */
const SHADE_ALPHA = 0.08;

/** Centres a one-pixel line on a pixel so that it is drawn sharp. */
function crispCoordinate(value: number): number {
  return Math.round(value - 0.5) + 0.5;
}

/**
 * The topmost canvas: everything that is feedback rather than ink on the page — the
 * provisional tail of the wet stroke, a recognised shape before it is committed, the lasso,
 * the selection frame and its handles, the eraser's ring, the insert-space guide.
 *
 * Tools set what should be shown; nothing is painted until {@link render}, which redraws the
 * whole canvas if anything changed. The controller calls it once per frame, or straight away
 * from a pointer handler when the tail has to keep up with the pen.
 */
export class OverlayLayer {
  private readonly surface: CanvasSurface;
  private theme: OverlayTheme;
  private colorMap: InkColorMap;
  private viewport: Viewport | null = null;
  private inkTail: OverlayInk | null = null;
  private shapePreview: OverlayInk | null = null;
  private selectionFrame: SelectionFrame | null = null;
  private eraserCursor: EraserCursor | null = null;
  private lassoPath: LassoPath | null = null;
  private spaceGuide: SpaceGuide | null = null;
  private isDirty = false;
  /** Whether the canvas has anything on it, so that an empty overlay is not cleared again. */
  private hasContent = false;
  private paintedGeneration = -1;

  constructor(options: OverlayLayerOptions) {
    this.surface = options.surface;
    this.theme = options.theme ?? DEFAULT_OVERLAY_THEME;
    this.colorMap = options.colorMap ?? STORED_INK_COLORS;
  }

  /** True when {@link render} would repaint. */
  get needsRender(): boolean {
    return (
      this.isDirty ||
      (this.hasAnythingToShow() && this.surface.bitmapGeneration !== this.paintedGeneration)
    );
  }

  setViewport(viewport: Viewport): void {
    this.viewport = viewport;
    this.isDirty = true;
  }

  setTheme(theme: OverlayTheme): void {
    this.theme = theme;
    this.isDirty = true;
  }

  setColorMap(colorMap: InkColorMap): void {
    this.colorMap = colorMap;
    this.isDirty = true;
  }

  /**
   * Shows the provisional end of the stroke in progress: samples whose width is not final yet,
   * and predicted samples. It is drawn in the stroke's own colour on top of everything, so a
   * translucent tail darkens where it overlaps the wet stroke, and one for the under-text layer
   * covers text; tools may prefer to show no tail for such ink.
   */
  setInkTail(tail: OverlayInk | null): void {
    this.inkTail = tail;
    this.isDirty = true;
  }

  /** Shows a recognised shape before it replaces the stroke. */
  setShapePreview(preview: OverlayInk | null): void {
    this.shapePreview = preview;
    this.isDirty = true;
  }

  setSelectionFrame(frame: SelectionFrame | null): void {
    this.selectionFrame = frame;
    this.isDirty = true;
  }

  setEraserCursor(cursor: EraserCursor | null): void {
    this.eraserCursor = cursor;
    this.isDirty = true;
  }

  setLassoPath(path: LassoPath | null): void {
    this.lassoPath = path;
    this.isDirty = true;
  }

  setSpaceGuide(guide: SpaceGuide | null): void {
    this.spaceGuide = guide;
    this.isDirty = true;
  }

  /** Removes everything a gesture put on the overlay. The selection frame stays. */
  clearGestureFeedback(): void {
    this.inkTail = null;
    this.shapePreview = null;
    this.eraserCursor = null;
    this.lassoPath = null;
    this.spaceGuide = null;
    this.isDirty = true;
  }

  /** Redraws the overlay if anything changed since it was last drawn. */
  render(): void {
    if (!this.needsRender) {
      return;
    }
    this.isDirty = false;
    const isBitmapFresh = this.surface.bitmapGeneration !== this.paintedGeneration;
    this.paintedGeneration = this.surface.bitmapGeneration;
    const viewport = this.viewport;
    const { pixelWidth, pixelHeight } = this.surface.size;
    if (this.hasContent && !isBitmapFresh) {
      this.surface.clear();
    }
    this.hasContent = false;
    if (viewport === null || pixelWidth === 0 || pixelHeight === 0 || !this.hasAnythingToShow()) {
      return;
    }
    this.hasContent = true;
    const context = this.surface.context;
    context.save();
    this.paintInk(context, viewport, this.shapePreview);
    this.paintInk(context, viewport, this.inkTail);
    this.surface.applySurfaceTransform();
    context.lineWidth = 1;
    context.lineJoin = 'round';
    context.lineCap = 'butt';
    this.paintLasso(context, viewport);
    this.paintSpaceGuide(context, viewport);
    this.paintSelectionFrame(context, viewport);
    this.paintEraserCursor(context, viewport);
    context.restore();
  }

  /** Forgets everything. The canvas is left to its owner. */
  destroy(): void {
    this.clearGestureFeedback();
    this.selectionFrame = null;
    this.viewport = null;
    this.isDirty = false;
  }

  private hasAnythingToShow(): boolean {
    return (
      this.inkTail !== null ||
      this.shapePreview !== null ||
      this.selectionFrame !== null ||
      this.eraserCursor !== null ||
      this.lassoPath !== null ||
      this.spaceGuide !== null
    );
  }

  private paintInk(context: DrawingContext, viewport: Viewport, ink: OverlayInk | null): void {
    if (ink === null || ink.samples.count === 0) {
      return;
    }
    this.surface.applyViewportTransform(viewport);
    context.fillStyle = this.colorMap(ink.color);
    context.beginPath();
    addTraceCapsulesToPath(
      context,
      ink.samples,
      ink.halfWidths,
      ink.fromIndex,
      // A trace of one sample has one capsule, its disc.
      Math.max(0, ink.samples.count - 2),
    );
    context.fill('nonzero');
  }

  private paintLasso(context: DrawingContext, viewport: Viewport): void {
    const lasso = this.lassoPath;
    const first = lasso?.points[0];
    if (lasso === null || first === undefined) {
      return;
    }
    context.beginPath();
    const start = pageToSurface(viewport, first);
    context.moveTo(start.x, start.y);
    for (const point of lasso.points) {
      const surfacePoint = pageToSurface(viewport, point);
      context.lineTo(surfacePoint.x, surfacePoint.y);
    }
    if (lasso.isClosed) {
      context.closePath();
      context.fillStyle = this.theme.accentColor;
      context.globalAlpha = SHADE_ALPHA;
      context.fill('nonzero');
      context.globalAlpha = 1;
    }
    context.strokeStyle = this.theme.accentColor;
    context.setLineDash(LASSO_DASH_PX);
    context.stroke();
    context.setLineDash([]);
  }

  private paintSpaceGuide(context: DrawingContext, viewport: Viewport): void {
    const guide = this.spaceGuide;
    if (guide === null) {
      return;
    }
    const width = this.surface.size.cssWidth;
    const lineY = crispCoordinate(pageToSurface(viewport, { x: 0, y: guide.lineY }).y);
    const movedY = crispCoordinate(
      pageToSurface(viewport, { x: 0, y: guide.lineY + guide.offsetY }).y,
    );
    if (movedY !== lineY) {
      context.fillStyle = this.theme.accentColor;
      context.globalAlpha = SHADE_ALPHA;
      context.fillRect(0, Math.min(lineY, movedY), width, Math.abs(movedY - lineY));
      context.globalAlpha = 1;
      context.strokeStyle = this.theme.accentColor;
      context.setLineDash(GUIDE_DASH_PX);
      context.beginPath();
      context.moveTo(0, movedY);
      context.lineTo(width, movedY);
      context.stroke();
      context.setLineDash([]);
    }
    context.strokeStyle = this.theme.accentColor;
    context.beginPath();
    context.moveTo(0, lineY);
    context.lineTo(width, lineY);
    context.stroke();
  }

  private paintSelectionFrame(context: DrawingContext, viewport: Viewport): void {
    const frame = this.selectionFrame;
    if (frame === null) {
      return;
    }
    const outline = selectionFrameOutline(frame, viewport);
    const [topLeft, topRight, bottomRight, bottomLeft] = outline.corners;
    // An upright frame is put on pixel centres so that its lines are sharp; a rotated one
    // cannot be.
    const isUpright =
      Math.abs(topLeft.y - topRight.y) < 1e-6 && Math.abs(topLeft.x - bottomLeft.x) < 1e-6;
    const snap = (point: Point): Point =>
      isUpright ? { x: crispCoordinate(point.x), y: crispCoordinate(point.y) } : point;
    const corners = [topLeft, topRight, bottomRight, bottomLeft].map(snap);

    context.strokeStyle = this.theme.accentColor;
    context.beginPath();
    corners.forEach((corner, index) => {
      if (index === 0) {
        context.moveTo(corner.x, corner.y);
      } else {
        context.lineTo(corner.x, corner.y);
      }
    });
    context.closePath();
    context.stroke();
    if (!frame.hasHandles) {
      return;
    }

    const topCenter = snap(outline.topCenter);
    const rotateHandle = snap(outline.rotateHandle);
    context.beginPath();
    context.moveTo(topCenter.x, topCenter.y);
    context.lineTo(rotateHandle.x, rotateHandle.y);
    context.stroke();
    for (const handle of [...corners, rotateHandle]) {
      context.beginPath();
      context.moveTo(handle.x + SELECTION_HANDLE_RADIUS_PX, handle.y);
      context.arc(handle.x, handle.y, SELECTION_HANDLE_RADIUS_PX, 0, 2 * Math.PI);
      context.closePath();
      context.fillStyle = this.theme.handleColor;
      context.fill('nonzero');
      context.stroke();
    }
  }

  private paintEraserCursor(context: DrawingContext, viewport: Viewport): void {
    const cursor = this.eraserCursor;
    if (cursor === null) {
      return;
    }
    const center = pageToSurface(viewport, cursor.center);
    // Never smaller than a pixel across, or a tiny eraser would have no visible ring.
    const radius = Math.max(0.5, cursor.radius * viewport.zoom);
    context.beginPath();
    context.moveTo(center.x + radius, center.y);
    context.arc(center.x, center.y, radius, 0, 2 * Math.PI);
    context.closePath();
    context.fillStyle = this.theme.cursorColor;
    context.globalAlpha = SHADE_ALPHA;
    context.fill('nonzero');
    context.globalAlpha = 1;
    context.strokeStyle = this.theme.cursorColor;
    context.stroke();
  }
}
