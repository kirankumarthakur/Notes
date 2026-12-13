import type { Affine, ElementId, Rect, StrokeLayer, Unsubscribe } from '@inkleaf/core';
import { affineScaleFactor, composeAffine } from '@inkleaf/core';
import type { InkScene, SceneChange, SceneStroke } from '../scene/ink-scene';
import type { Viewport } from '../viewport';
import { visiblePageRect } from '../viewport';
import type { CanvasSurface } from './canvas-surface';
import { DamageRegion } from './damage-region';
import type { DrawingContext } from './drawing-context';
import type { InkColorMap } from './ink-color';
import { STORED_INK_COLORS } from './ink-color';
import type { StrokePathCache } from './stroke-path-cache';

/** How long one slice of a full repaint may paint before yielding the frame. */
export const REPAINT_SLICE_MS = 8;
/**
 * A damage rectangle is grown by this many bitmap pixels, because anti-aliasing lets a shape
 * colour pixels its geometric bounds only touch.
 */
export const DAMAGE_PADDING_PIXELS = 1;
/** A stroke narrower than this many bitmap pixels is drawn as a hairline instead of filled. */
export const HAIRLINE_MAX_WIDTH_PIXELS = 1;
/**
 * Damage covering more than this fraction of the bitmap is repainted as a time-sliced full
 * repaint rather than in one go.
 */
const FULL_REPAINT_DAMAGE_FRACTION = 0.5;

export interface StrokeRendererOptions {
  /** The canvas this renderer paints: the ink canvas or the under-ink canvas. */
  readonly surface: CanvasSurface;
  readonly scene: InkScene;
  /** Which strokes belong on this canvas. */
  readonly layer: StrokeLayer;
  /** May be shared with the other layer's renderer: a stroke is only ever on one layer. */
  readonly pathCache: StrokePathCache;
  /**
   * A spare surface for full repaints. With one, a repaint that takes several frames is
   * painted off screen and shown all at once, so the previous bitmap — moved into place by a
   * CSS transform — stays visible until then. Without one the canvas is cleared and fills in
   * progressively. It holds a bitmap only while a repaint is in progress and must not be shared
   * with another renderer.
   */
  readonly backBuffer?: CanvasSurface;
  /** Maps stored ink colours to displayed ones, e.g. for a dark page. */
  readonly colorMap?: InkColorMap;
  /** A millisecond clock for time-slicing. Defaults to `performance.now`. */
  readonly now?: () => number;
  /** Default {@link REPAINT_SLICE_MS}. */
  readonly sliceMs?: number;
}

interface FullRepaint {
  readonly viewport: Viewport;
  /** The strokes to paint, in paint order, as they were when the repaint began. */
  readonly ids: readonly ElementId[];
  nextIndex: number;
  /** The surface being painted: the back buffer, or the visible surface itself. */
  readonly target: CanvasSurface;
}

function isSameViewport(first: Viewport | null, second: Viewport | null): boolean {
  if (first === null || second === null) {
    return first === second;
  }
  return (
    first.pageOriginX === second.pageOriginX &&
    first.pageOriginY === second.pageOriginY &&
    first.zoom === second.zoom &&
    first.surfaceWidth === second.surfaceWidth &&
    first.surfaceHeight === second.surfaceHeight
  );
}

/**
 * Paints one stroke under `pageToPixels`. A stroke at least a pixel wide is its cached shape
 * filled once with the non-zero rule, so overlap within the stroke never darkens — which is
 * what keeps a translucent highlighter even. A thinner one is its centreline, one pixel wide.
 */
function paintStroke(
  context: DrawingContext,
  sceneStroke: SceneStroke,
  pathCache: StrokePathCache,
  colorMap: InkColorMap,
  pageToPixels: Affine,
): void {
  const pixelsPerPageUnit = affineScaleFactor(pageToPixels);
  const color = colorMap(sceneStroke.stroke.style.color);
  const isHairline = 2 * sceneStroke.maxHalfWidth * pixelsPerPageUnit < HAIRLINE_MAX_WIDTH_PIXELS;
  const placed = isHairline ? pathCache.hairlinePath(sceneStroke) : pathCache.fillPath(sceneStroke);
  const [a, b, c, d, e, f] =
    placed.transform === null ? pageToPixels : composeAffine(pageToPixels, placed.transform);
  context.setTransform(a, b, c, d, e, f);
  if (isHairline) {
    const pathScale = placed.transform === null ? 1 : affineScaleFactor(placed.transform);
    context.strokeStyle = color;
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.lineWidth = 1 / (pixelsPerPageUnit * pathScale);
    context.stroke(placed.path);
  } else {
    context.fillStyle = color;
    context.fill(placed.path, 'nonzero');
  }
}

/**
 * Paints the committed strokes of one layer onto its canvas and keeps the canvas up to date.
 *
 * It listens to the scene and collects damage; the controller's frame loop calls
 * {@link render} while {@link needsRender} is true. There are two kinds of work:
 *
 * - **Damage.** Each damaged rectangle is snapped outward to whole bitmap pixels, cleared, and
 *   every stroke touching it is repainted in paint order, clipped to it. Done within the call.
 * - **Full repaint** after the viewport, the bitmap or the colour mapping changed: every
 *   visible stroke, in paint order, in slices of about {@link REPAINT_SLICE_MS} so that a big
 *   page never blocks a frame for long.
 *
 * During a pan or zoom the controller does not call {@link setViewport}; it moves the canvas
 * with a CSS transform from {@link paintedViewport} (see `paintedBitmapTransform`) and calls
 * `setViewport` once the gesture has settled. Damage that arrives in the meantime is painted
 * in the coordinates of the bitmap that is on screen, so it lands in the right place.
 */
export class StrokeRenderer {
  private readonly surface: CanvasSurface;
  private readonly scene: InkScene;
  private readonly layer: StrokeLayer;
  private readonly pathCache: StrokePathCache;
  private readonly backBuffer: CanvasSurface | null;
  private readonly now: () => number;
  private readonly sliceMs: number;
  private readonly unsubscribeFromScene: Unsubscribe;
  private colorMap: InkColorMap;

  private targetViewport: Viewport | null = null;
  private painted: Viewport | null = null;
  /** The surface's bitmap generation that `painted` describes. */
  private paintedGeneration = -1;
  /** False while `painted` is a bitmap that a direct repaint has not finished filling in. */
  private isPaintedComplete = false;
  private needsFullRepaint = false;
  private repaint: FullRepaint | null = null;
  /** Damage to the bitmap that is on screen, in page space. */
  private readonly damage = new DamageRegion();
  /** Damage since an off-screen repaint began, to apply again once it is shown. */
  private readonly damageDuringRepaint = new DamageRegion();
  private isDestroyed = false;

  constructor(options: StrokeRendererOptions) {
    this.surface = options.surface;
    this.scene = options.scene;
    this.layer = options.layer;
    this.pathCache = options.pathCache;
    this.backBuffer = options.backBuffer ?? null;
    this.colorMap = options.colorMap ?? STORED_INK_COLORS;
    this.now = options.now ?? (() => performance.now());
    this.sliceMs = options.sliceMs ?? REPAINT_SLICE_MS;
    this.unsubscribeFromScene = this.scene.onChange((change) => {
      this.applySceneChange(change);
    });
  }

  /**
   * The viewport the bitmap on screen was painted for, or `null` while the canvas shows
   * nothing valid (before the first paint, after a resize). It trails the viewport given to
   * {@link setViewport} until the repaint completes — or, without a back buffer, begins.
   */
  get paintedViewport(): Viewport | null {
    return this.surface.bitmapGeneration === this.paintedGeneration ? this.painted : null;
  }

  /** True when a call to {@link render} would paint something. */
  get needsRender(): boolean {
    if (this.isDestroyed || this.targetViewport === null) {
      return false;
    }
    if (this.hasNoBitmap()) {
      return false;
    }
    return (
      this.needsFullRepaint ||
      this.repaint !== null ||
      !this.damage.isEmpty ||
      this.surface.bitmapGeneration !== this.paintedGeneration
    );
  }

  /**
   * Sets the viewport the canvas should show. A change starts a full repaint; a repaint in
   * progress for an earlier viewport is abandoned.
   */
  setViewport(viewport: Viewport): void {
    if (isSameViewport(this.targetViewport, viewport)) {
      return;
    }
    this.targetViewport = viewport;
    this.requestFullRepaint();
  }

  /** Changes how stored colours are displayed and repaints everything. */
  setColorMap(colorMap: InkColorMap): void {
    if (colorMap === this.colorMap) {
      return;
    }
    this.colorMap = colorMap;
    this.requestFullRepaint();
  }

  /**
   * Marks a page rectangle — or, without one, everything — as needing a repaint. Scene changes
   * do this by themselves; this is for whatever the scene cannot know.
   */
  invalidate(pageRect?: Rect): void {
    if (this.isDestroyed) {
      return;
    }
    if (pageRect === undefined) {
      this.requestFullRepaint();
      return;
    }
    this.damage.add(pageRect);
    if (this.repaint !== null) {
      this.damageDuringRepaint.add(pageRect);
    }
  }

  /**
   * Paints what is due: pending damage, and one slice of a full repaint if one is needed.
   * Call it once per frame while {@link needsRender} is true.
   *
   * @returns true when work remains for the next frame.
   */
  render(): boolean {
    const viewport = this.targetViewport;
    if (this.isDestroyed || viewport === null) {
      return false;
    }
    if (this.surface.bitmapGeneration !== this.paintedGeneration) {
      // The bitmap was wiped by a resize: nothing on it is worth keeping up to date.
      this.painted = null;
      this.abandonRepaint();
      this.damage.clear();
      this.needsFullRepaint = true;
    }
    if (this.hasNoBitmap()) {
      return false;
    }
    if (this.damage.isEverything) {
      this.damage.clear();
      this.needsFullRepaint = true;
    }
    const deadline = this.now() + this.sliceMs;

    if (this.repaint === null) {
      if (this.shouldSliceDamage()) {
        this.needsFullRepaint = true;
      }
      if (this.needsFullRepaint) {
        this.beginRepaint(viewport);
      }
    }
    if (this.repaint !== null) {
      if (this.repaint.target !== this.surface && !this.isDamageLarge()) {
        // The old bitmap is still what the user sees, so it is kept current meanwhile.
        this.paintDamage();
      }
      if (!this.continueRepaint(this.repaint, deadline)) {
        return true;
      }
      this.finishRepaint(this.repaint);
      if (this.needsFullRepaint || this.shouldSliceDamage()) {
        this.needsFullRepaint = true;
        return true;
      }
    }
    this.paintDamage();
    return false;
  }

  /** Stops following the scene. The canvas is left as it is; its owner frees it. */
  destroy(): void {
    if (this.isDestroyed) {
      return;
    }
    this.isDestroyed = true;
    this.unsubscribeFromScene();
    this.abandonRepaint();
    this.damage.clear();
  }

  private applySceneChange(change: SceneChange): void {
    for (const id of change.removed) {
      this.pathCache.delete(id);
    }
    for (const damage of change.damage) {
      if (damage.layer === this.layer) {
        this.invalidate(damage.rect);
      }
    }
  }

  private hasNoBitmap(): boolean {
    const { pixelWidth, pixelHeight } = this.surface.size;
    return pixelWidth === 0 || pixelHeight === 0;
  }

  private requestFullRepaint(): void {
    this.needsFullRepaint = true;
    this.abandonRepaint();
  }

  private abandonRepaint(): void {
    if (this.repaint !== null && this.repaint.target !== this.surface) {
      this.repaint.target.release();
    }
    this.repaint = null;
    this.damageDuringRepaint.clear();
  }

  private beginRepaint(viewport: Viewport): void {
    this.needsFullRepaint = false;
    this.damageDuringRepaint.clear();
    const ids = this.scene
      .strokesInRect(visiblePageRect(viewport), this.layer)
      .map((sceneStroke) => sceneStroke.id);
    // Off-screen painting only pays when there is a finished bitmap to keep on screen meanwhile.
    const backBuffer = this.painted !== null && this.isPaintedComplete ? this.backBuffer : null;
    if (backBuffer === null) {
      this.surface.clear();
      this.isPaintedComplete = false;
      this.painted = viewport;
      this.paintedGeneration = this.surface.bitmapGeneration;
      // The repaint covers everything, and nothing may be painted out of order ahead of it.
      this.damage.clear();
      this.repaint = { viewport, ids, nextIndex: 0, target: this.surface };
      return;
    }
    backBuffer.resize(this.surface.size);
    backBuffer.clear();
    this.repaint = { viewport, ids, nextIndex: 0, target: backBuffer };
  }

  /** Paints strokes until the deadline. Returns true when the repaint has painted them all. */
  private continueRepaint(repaint: FullRepaint, deadline: number): boolean {
    const context = repaint.target.context;
    const pageToPixels = repaint.target.viewportTransform(repaint.viewport);
    // At least one stroke per slice, however late the frame already is: progress is certain.
    do {
      const id = repaint.ids[repaint.nextIndex];
      repaint.nextIndex += 1;
      // A stroke may have changed since the repaint began. Its present state is painted;
      // whatever differs from then is also covered by the damage its change reported.
      const sceneStroke = id === undefined ? undefined : this.scene.getStroke(id);
      if (
        sceneStroke !== undefined &&
        sceneStroke.layer === this.layer &&
        sceneStroke.bounds !== null
      ) {
        paintStroke(context, sceneStroke, this.pathCache, this.colorMap, pageToPixels);
      }
    } while (repaint.nextIndex < repaint.ids.length && this.now() < deadline);
    return repaint.nextIndex >= repaint.ids.length;
  }

  private finishRepaint(repaint: FullRepaint): void {
    this.repaint = null;
    this.isPaintedComplete = true;
    if (repaint.target === this.surface) {
      // Damage was held back while strokes were still appearing in order; it is painted now.
      this.damageDuringRepaint.clear();
      return;
    }
    const { pixelWidth, pixelHeight } = this.surface.size;
    this.surface.applyPixelTransform();
    this.surface.context.clearRect(0, 0, pixelWidth, pixelHeight);
    this.surface.context.drawImage(repaint.target.canvas, 0, 0);
    repaint.target.release();
    this.painted = repaint.viewport;
    this.paintedGeneration = this.surface.bitmapGeneration;
    // What changed while the buffer was being painted may be stale in it.
    this.damage.clear();
    const missed = this.damageDuringRepaint.take();
    if (missed.isEverything) {
      this.needsFullRepaint = true;
    }
    for (const rect of missed.rects) {
      this.damage.add(rect);
    }
  }

  /**
   * Whether pending damage should become a sliced full repaint. Only with a back buffer:
   * without one a full repaint starts from a blank canvas, which is worse than a long frame.
   */
  private shouldSliceDamage(): boolean {
    return this.backBuffer !== null && this.isPaintedComplete && this.isDamageLarge();
  }

  /** Whether the pending damage covers a large part of the bitmap. */
  private isDamageLarge(): boolean {
    const viewport = this.painted;
    if (viewport === null || this.damage.isEmpty) {
      return false;
    }
    const { pixelWidth, pixelHeight } = this.surface.size;
    let damagedPixels = 0;
    for (const rect of this.damage.pendingRects) {
      const pixelRect = this.surface.pageRectToPixels(viewport, rect, DAMAGE_PADDING_PIXELS);
      if (pixelRect !== null) {
        damagedPixels += pixelRect.width * pixelRect.height;
      }
    }
    return damagedPixels > pixelWidth * pixelHeight * FULL_REPAINT_DAMAGE_FRACTION;
  }

  /**
   * Repaints the pending damage on the visible bitmap, in the viewport it was painted for.
   * Never called while a repaint is filling that bitmap in: it would paint strokes ahead of
   * ones that belong under them.
   */
  private paintDamage(): void {
    const viewport = this.painted;
    if (viewport === null) {
      return;
    }
    const damage = this.damage.take();
    const context = this.surface.context;
    const pageToPixels = this.surface.viewportTransform(viewport);
    for (const rect of damage.rects) {
      const pixelRect = this.surface.pageRectToPixels(viewport, rect, DAMAGE_PADDING_PIXELS);
      if (pixelRect === null) {
        continue;
      }
      context.save();
      this.surface.applyPixelTransform();
      context.beginPath();
      context.rect(pixelRect.x, pixelRect.y, pixelRect.width, pixelRect.height);
      context.clip();
      context.clearRect(pixelRect.x, pixelRect.y, pixelRect.width, pixelRect.height);
      // Everything that reaches into the cleared pixels is repainted, not just what changed.
      const repainted = this.scene.strokesInRect(
        this.surface.pixelRectToPage(viewport, pixelRect),
        this.layer,
      );
      for (const sceneStroke of repainted) {
        paintStroke(context, sceneStroke, this.pathCache, this.colorMap, pageToPixels);
      }
      context.restore();
    }
  }
}
