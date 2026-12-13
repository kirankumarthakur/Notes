import type { Affine, CutInterval, ElementId, StrokeSamples } from '@inkleaf/core';
import { isSimilarityAffine, sampleAt, visibleIntervals } from '@inkleaf/core';
import type { PathSink } from '../geometry/path-sink';
import { addCapsulesToPath, strokeCapsules, strokeGeometry } from '../geometry/stroke-shape';
import type { SceneStroke } from '../scene/ink-scene';
import type { PathFactory } from './drawing-context';
import { createPath2D } from './drawing-context';

/** Default bound on the samples whose paths the cache keeps: a few tens of megabytes of paths. */
export const DEFAULT_PATH_CACHE_VERTEX_COUNT = 1_000_000;

export interface StrokePathCacheOptions {
  /** Makes the paths. Defaults to `Path2D`. */
  readonly createPath?: PathFactory;
  /** The cache evicts least-recently-used strokes beyond this many samples in total. */
  readonly maxVertexCount?: number;
}

/** A stroke's path, and how to place it. */
export interface PlacedPath {
  readonly path: PathSink;
  /**
   * The transform that carries the path to the page, to be applied on top of the viewport's;
   * `null` when the path is already in page space.
   */
  readonly transform: Affine | null;
}

interface CacheEntry {
  shapeRevision: number;
  /** Whether the paths are in the stroke's own space rather than in page space. */
  isLocal: boolean;
  fill: PathSink | null;
  hairline: PathSink | null;
  vertexCount: number;
}

/**
 * Adds the visible centreline of a stroke to a path as open polylines, one per visible
 * stretch. A stretch of no length is added as a zero-length line, which round caps turn into
 * a dot.
 */
export function addCentrelineToPath(
  sink: PathSink,
  samples: StrokeSamples,
  intervals: readonly CutInterval[],
): void {
  for (const interval of intervals) {
    const start = sampleAt(samples, interval.from);
    sink.moveTo(start.x, start.y);
    for (let index = Math.floor(interval.from) + 1; index < interval.to; index += 1) {
      const point = sampleAt(samples, index);
      sink.lineTo(point.x, point.y);
    }
    const end = sampleAt(samples, interval.to);
    sink.lineTo(end.x, end.y);
  }
}

/**
 * Keeps the built path of each stroke so that repainting a stroke is one `fill`, bounded by
 * the total number of samples and evicting the least recently used.
 *
 * A stroke placed by a similarity (or not transformed at all) is cached in its own space and
 * drawn under its transform: a similarity maps the union of capsules exactly onto the union
 * of the transformed capsules with half-widths scaled by `√|det|`, which is the stroke's
 * defined shape. So moving, rotating or scaling ink — including every frame of a lasso drag —
 * rebuilds nothing. Any other transform has no such property and its path is built in page
 * space.
 *
 * Entries are validated against {@link SceneStroke.shapeRevision}; a stale one is rebuilt on
 * the next request, so nobody has to invalidate anything.
 */
export class StrokePathCache {
  private readonly createPath: PathFactory;
  private readonly maxVertexCount: number;
  /** Insertion order is recency order: the first entry is the least recently used. */
  private readonly entries = new Map<ElementId, CacheEntry>();
  private totalVertexCount = 0;

  /** @throws RangeError if the vertex bound is not a positive number. */
  constructor(options: StrokePathCacheOptions = {}) {
    const maxVertexCount = options.maxVertexCount ?? DEFAULT_PATH_CACHE_VERTEX_COUNT;
    if (!(maxVertexCount > 0)) {
      throw new RangeError('The path cache must be allowed to hold something');
    }
    this.createPath = options.createPath ?? createPath2D;
    this.maxVertexCount = maxVertexCount;
  }

  /** Number of strokes with a cached path. */
  get size(): number {
    return this.entries.size;
  }

  /** Total samples of the cached paths: what the bound is compared against. */
  get vertexCount(): number {
    return this.totalVertexCount;
  }

  has(id: ElementId): boolean {
    return this.entries.has(id);
  }

  /**
   * The stroke's filled shape: one sub-path per capsule, all wound alike. Fill it once with
   * the non-zero rule.
   */
  fillPath(sceneStroke: SceneStroke): PlacedPath {
    const entry = this.touch(sceneStroke);
    if (entry.fill === null) {
      const path = this.createPath();
      const { samples, halfWidths, intervals } = this.pathGeometry(sceneStroke, entry.isLocal);
      addCapsulesToPath(path, strokeCapsules(samples, halfWidths, intervals));
      entry.fill = path;
      this.account(sceneStroke, entry);
    }
    return { path: entry.fill, transform: this.placement(sceneStroke, entry) };
  }

  /**
   * The stroke's visible centreline as open polylines, for drawing it as a hairline when it
   * is too thin on screen to be worth filling.
   */
  hairlinePath(sceneStroke: SceneStroke): PlacedPath {
    const entry = this.touch(sceneStroke);
    if (entry.hairline === null) {
      const path = this.createPath();
      const { samples, intervals } = this.pathGeometry(sceneStroke, entry.isLocal);
      addCentrelineToPath(path, samples, intervals);
      entry.hairline = path;
      this.account(sceneStroke, entry);
    }
    return { path: entry.hairline, transform: this.placement(sceneStroke, entry) };
  }

  /** Forgets a stroke, e.g. one that was removed from the page. */
  delete(id: ElementId): void {
    const entry = this.entries.get(id);
    if (entry !== undefined) {
      this.totalVertexCount -= entry.vertexCount;
      this.entries.delete(id);
    }
  }

  clear(): void {
    this.entries.clear();
    this.totalVertexCount = 0;
  }

  /** The stroke's entry, current for its shape and moved to the recent end. */
  private touch(sceneStroke: SceneStroke): CacheEntry {
    const transform = sceneStroke.stroke.transform;
    const isLocal = transform === null || isSimilarityAffine(transform);
    let entry = this.entries.get(sceneStroke.id);
    if (
      entry !== undefined &&
      (entry.shapeRevision !== sceneStroke.shapeRevision || entry.isLocal !== isLocal)
    ) {
      this.delete(sceneStroke.id);
      entry = undefined;
    }
    if (entry === undefined) {
      entry = {
        shapeRevision: sceneStroke.shapeRevision,
        isLocal,
        fill: null,
        hairline: null,
        vertexCount: 0,
      };
    } else {
      this.entries.delete(sceneStroke.id);
    }
    this.entries.set(sceneStroke.id, entry);
    return entry;
  }

  private placement(sceneStroke: SceneStroke, entry: CacheEntry): Affine | null {
    return entry.isLocal ? sceneStroke.stroke.transform : null;
  }

  private pathGeometry(
    sceneStroke: SceneStroke,
    isLocal: boolean,
  ): { samples: StrokeSamples; halfWidths: Float32Array; intervals: readonly CutInterval[] } {
    const stroke = sceneStroke.stroke;
    if (isLocal) {
      return {
        samples: stroke.samples,
        halfWidths: sceneStroke.halfWidths,
        intervals: visibleIntervals(stroke.samples.count, stroke.cuts),
      };
    }
    const geometry = strokeGeometry(stroke, sceneStroke.halfWidths);
    return {
      samples: geometry.samples,
      halfWidths: geometry.halfWidths,
      intervals: geometry.visibleIntervals,
    };
  }

  /** Charges a newly built path to its entry and evicts until the cache is within bounds. */
  private account(sceneStroke: SceneStroke, entry: CacheEntry): void {
    const cost = Math.max(1, sceneStroke.stroke.samples.count);
    entry.vertexCount += cost;
    this.totalVertexCount += cost;
    for (const [id, candidate] of this.entries) {
      if (this.totalVertexCount <= this.maxVertexCount) {
        break;
      }
      // The path just built is in use; a cache that could not hold it would be no cache.
      if (candidate !== entry) {
        this.delete(id);
      }
    }
  }
}
