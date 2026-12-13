import type { StrokeInput, StrokeSamples, StrokeStyle } from '@inkleaf/core';
import { brushHalfWidths, settledHalfWidthCount } from '../geometry/brush';
import type { PathSink } from '../geometry/path-sink';
import { addCapsuleToPath, segmentCapsule } from '../geometry/stroke-shape';
import type { Viewport } from '../viewport';
import type { CanvasSurface } from './canvas-surface';
import type { InkColorMap } from './ink-color';
import { STORED_INK_COLORS, parseInkColor } from './ink-color';

export interface WetInkLayerOptions {
  /** The wet-ink canvas (over the text) or the wet-under canvas (under it). */
  readonly surface: CanvasSurface;
  /**
   * The element whose CSS `opacity` carries the stroke's alpha — the canvas element itself.
   * The stroke is painted fully opaque and the element made translucent, so that overlap
   * within a wet highlighter stroke does not show. Without one, translucent ink is painted
   * opaque while wet.
   */
  readonly opacityTarget?: { readonly style: { opacity: string } };
  /** Maps stored ink colours to displayed ones, e.g. for a dark page. */
  readonly colorMap?: InkColorMap;
}

/** What a stroke in progress looks like, as far as the wet layer needs to know. */
export interface WetStroke {
  readonly style: Pick<StrokeStyle, 'brush' | 'color' | 'width'>;
  readonly input: StrokeInput;
}

/** What {@link WetInkLayer.extend} worked out about the stroke so far. */
export interface WetInkProgress {
  /**
   * The half-width at every sample so far, as the brush gives them if the stroke ended here.
   * Only the first {@link settledSampleCount} are final.
   */
  readonly halfWidths: Float32Array;
  /**
   * How many leading samples have their final half-width. Everything between them is on the
   * wet canvas; the samples from index `settledSampleCount - 1` on are the provisional tail,
   * which belongs on the overlay until more samples arrive or the stroke is finished.
   */
  readonly settledSampleCount: number;
}

/**
 * Adds the capsules `firstCapsule … lastCapsule` of a trace to a path: capsule `k` is the hull
 * of the brush discs at samples `k` and `k + 1`, exactly the capsule the committed stroke is
 * made of. A trace of one sample has one capsule, its disc.
 */
export function addTraceCapsulesToPath(
  sink: PathSink,
  samples: StrokeSamples,
  halfWidths: Float32Array,
  firstCapsule: number,
  lastCapsule: number,
): void {
  const last = Math.min(lastCapsule, Math.max(0, samples.count - 2));
  for (let index = Math.max(0, firstCapsule); index <= last; index += 1) {
    addCapsuleToPath(sink, segmentCapsule(samples, halfWidths, index));
  }
}

/**
 * Paints the stroke in progress, synchronously and accumulate-only: each call adds the
 * capsules that have become final since the last one and never repaints what is there. The
 * capsules are the ones the committed stroke will consist of, so nothing moves at pen-up.
 *
 * A gesture goes `begin`, `extend` on every batch of samples, `finish` at pen-up, and — a
 * frame after the committed stroke has been painted — `clear`.
 */
export class WetInkLayer {
  private readonly surface: CanvasSurface;
  private readonly opacityTarget: { readonly style: { opacity: string } } | null;
  private colorMap: InkColorMap;
  private stroke: WetStroke | null = null;
  private viewport: Viewport | null = null;
  private fillColor = '#000000';
  /** Capsules `0 … paintedCapsuleCount - 1` are on the canvas. */
  private paintedCapsuleCount = 0;
  private hasPaintedStart = false;
  /** The bitmap generation the painted capsules are on; a different one means they are gone. */
  private paintedGeneration = -1;
  private isCanvasDirty = false;

  constructor(options: WetInkLayerOptions) {
    this.surface = options.surface;
    this.opacityTarget = options.opacityTarget ?? null;
    this.colorMap = options.colorMap ?? STORED_INK_COLORS;
  }

  /** True between {@link begin} and {@link clear}. */
  get isActive(): boolean {
    return this.stroke !== null;
  }

  /** Changes how stored colours are displayed, from the next stroke on. */
  setColorMap(colorMap: InkColorMap): void {
    this.colorMap = colorMap;
  }

  /** Starts a stroke: wipes the canvas and takes on the stroke's colour and alpha. */
  begin(stroke: WetStroke, viewport: Viewport): void {
    this.clear();
    this.stroke = stroke;
    this.viewport = viewport;
    const color = parseInkColor(this.colorMap(stroke.style.color));
    this.fillColor = color.opaqueColor;
    if (this.opacityTarget !== null) {
      this.opacityTarget.style.opacity = String(color.alpha);
    }
  }

  /**
   * Tells the layer the viewport changed mid-stroke. What is on the canvas is then in the
   * wrong place; the next {@link extend} or {@link finish} repaints the stroke from its start.
   */
  setViewport(viewport: Viewport): void {
    this.viewport = viewport;
    this.paintedCapsuleCount = 0;
    this.hasPaintedStart = false;
  }

  /**
   * Paints the capsules of `samples` that are final and not yet on the canvas. `samples` is
   * the whole stroke so far; samples only ever get appended between calls.
   *
   * @throws TypeError if no stroke is in progress.
   */
  extend(samples: StrokeSamples): WetInkProgress {
    const stroke = this.requireStroke();
    const { brush, width } = stroke.style;
    const halfWidths = brushHalfWidths(brush, samples, width, stroke.input);
    const settledSampleCount = Math.min(samples.count, settledHalfWidthCount(brush, samples));
    // Capsule k is final once the half-widths at both of its ends are.
    this.paintThrough(samples, halfWidths, settledSampleCount - 2, settledSampleCount >= 1);
    return { halfWidths, settledSampleCount };
  }

  /**
   * Paints the rest of the stroke: at pen-up every half-width is final, the tail included.
   * `samples` is the finished stroke, exactly as it will be committed.
   *
   * @throws TypeError if no stroke is in progress.
   */
  finish(samples: StrokeSamples): void {
    const stroke = this.requireStroke();
    const { brush, width } = stroke.style;
    const halfWidths = brushHalfWidths(brush, samples, width, stroke.input);
    this.paintThrough(samples, halfWidths, samples.count - 2, samples.count >= 1);
  }

  /** Ends the stroke and wipes the canvas. */
  clear(): void {
    this.stroke = null;
    this.paintedCapsuleCount = 0;
    this.hasPaintedStart = false;
    if (this.isCanvasDirty && this.surface.bitmapGeneration === this.paintedGeneration) {
      this.surface.clear();
    }
    this.isCanvasDirty = false;
  }

  /** Ends any stroke. The canvas is left to its owner. */
  destroy(): void {
    this.clear();
    this.viewport = null;
  }

  private requireStroke(): WetStroke {
    if (this.stroke === null) {
      throw new TypeError('No stroke is in progress on the wet-ink layer');
    }
    return this.stroke;
  }

  private paintThrough(
    samples: StrokeSamples,
    halfWidths: Float32Array,
    lastCapsule: number,
    isStartFinal: boolean,
  ): void {
    const viewport = this.viewport;
    if (viewport === null) {
      return;
    }
    if (this.surface.bitmapGeneration !== this.paintedGeneration) {
      // A resize wiped the bitmap, and with it whatever had been painted.
      this.paintedCapsuleCount = 0;
      this.hasPaintedStart = false;
      this.paintedGeneration = this.surface.bitmapGeneration;
      this.isCanvasDirty = false;
    } else if (this.paintedCapsuleCount === 0 && !this.hasPaintedStart && this.isCanvasDirty) {
      // Starting over after a viewport change: what is there is in the wrong place.
      this.surface.clear();
      this.isCanvasDirty = false;
    }
    const shouldPaintStart = isStartFinal && !this.hasPaintedStart;
    const lastSegment = Math.min(lastCapsule, samples.count - 2);
    if (!shouldPaintStart && lastSegment < this.paintedCapsuleCount) {
      return;
    }
    const context = this.surface.context;
    this.surface.applyViewportTransform(viewport);
    context.fillStyle = this.fillColor;
    context.beginPath();
    if (shouldPaintStart) {
      // The disc at the first sample, so that a pen that has landed but not moved shows a dot.
      // It lies inside the first capsule, so painting it changes nothing later.
      const start = segmentCapsule(samples, halfWidths, 0);
      addCapsuleToPath(context, {
        ...start,
        endX: start.startX,
        endY: start.startY,
        endRadius: start.startRadius,
      });
      this.hasPaintedStart = true;
    }
    if (lastSegment >= this.paintedCapsuleCount) {
      addTraceCapsulesToPath(context, samples, halfWidths, this.paintedCapsuleCount, lastSegment);
      this.paintedCapsuleCount = lastSegment + 1;
    }
    // One fill for the whole batch; every capsule is wound alike, so overlap adds nothing.
    context.fill('nonzero');
    this.isCanvasDirty = true;
  }
}
