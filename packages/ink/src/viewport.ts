import type { Affine, Point, Rect } from '@inkleaf/core';

/**
 * The window onto a page: which page point sits at the surface's top-left corner, and how many
 * surface pixels one page unit covers. Immutable; pan and zoom produce a new viewport.
 *
 * Surface space is CSS pixels relative to the page surface element's top-left corner.
 *
 *     surface = (page - origin) * zoom
 */
export interface Viewport {
  /** Page-space point shown at the surface's top-left corner. */
  readonly pageOriginX: number;
  readonly pageOriginY: number;
  /** Surface pixels per page unit. 1 is 100 %. */
  readonly zoom: number;
  /** Surface size in CSS pixels. */
  readonly surfaceWidth: number;
  readonly surfaceHeight: number;
}

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 8;

export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

export function pageToSurface(viewport: Viewport, point: Point): Point {
  return {
    x: (point.x - viewport.pageOriginX) * viewport.zoom,
    y: (point.y - viewport.pageOriginY) * viewport.zoom,
  };
}

export function surfaceToPage(viewport: Viewport, point: Point): Point {
  return {
    x: point.x / viewport.zoom + viewport.pageOriginX,
    y: point.y / viewport.zoom + viewport.pageOriginY,
  };
}

/** The part of the page currently visible. */
export function visiblePageRect(viewport: Viewport): Rect {
  return {
    x: viewport.pageOriginX,
    y: viewport.pageOriginY,
    width: viewport.surfaceWidth / viewport.zoom,
    height: viewport.surfaceHeight / viewport.zoom,
  };
}

/** The page-to-surface transform, for `CanvasRenderingContext2D.setTransform` and CSS `matrix()`. */
export function viewportAffine(viewport: Viewport): Affine {
  return [
    viewport.zoom,
    0,
    0,
    viewport.zoom,
    -viewport.pageOriginX * viewport.zoom,
    -viewport.pageOriginY * viewport.zoom,
  ];
}

/** Pans by a distance given in surface pixels (dragging right moves the page right). */
export function panViewport(
  viewport: Viewport,
  surfaceDeltaX: number,
  surfaceDeltaY: number,
): Viewport {
  return {
    ...viewport,
    pageOriginX: viewport.pageOriginX - surfaceDeltaX / viewport.zoom,
    pageOriginY: viewport.pageOriginY - surfaceDeltaY / viewport.zoom,
  };
}

/** Zooms to `zoom` keeping the page point under `surfaceAnchor` fixed on screen. */
export function zoomViewportAt(viewport: Viewport, zoom: number, surfaceAnchor: Point): Viewport {
  const nextZoom = clampZoom(zoom);
  const anchorOnPage = surfaceToPage(viewport, surfaceAnchor);
  return {
    ...viewport,
    zoom: nextZoom,
    pageOriginX: anchorOnPage.x - surfaceAnchor.x / nextZoom,
    pageOriginY: anchorOnPage.y - surfaceAnchor.y / nextZoom,
  };
}

export function resizeViewport(
  viewport: Viewport,
  surfaceWidth: number,
  surfaceHeight: number,
): Viewport {
  return { ...viewport, surfaceWidth, surfaceHeight };
}
