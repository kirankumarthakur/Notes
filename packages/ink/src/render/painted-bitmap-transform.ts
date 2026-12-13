import type { Affine } from '@inkleaf/core';
import type { Viewport } from '../viewport';

/**
 * Where a bitmap that was painted for one viewport belongs under another, as a transform in
 * surface (CSS pixel) space about the surface's top-left corner.
 *
 * During a pan or pinch the committed canvases are not repainted: each keeps the bitmap of
 * the viewport it was last painted for and is moved by this transform, the same one the DOM
 * layers get, until the gesture settles and the canvases repaint.
 */
export function paintedBitmapTransform(paintedViewport: Viewport, viewport: Viewport): Affine {
  const scale = viewport.zoom / paintedViewport.zoom;
  return [
    scale,
    0,
    0,
    scale,
    (paintedViewport.pageOriginX - viewport.pageOriginX) * viewport.zoom,
    (paintedViewport.pageOriginY - viewport.pageOriginY) * viewport.zoom,
  ];
}

/**
 * A transform as a CSS `transform` value. Use it with `transform-origin: 0 0`.
 * An identity transform gives `none`, which lets the browser drop the compositing layer.
 */
export function cssTransformOf(transform: Affine): string {
  const [a, b, c, d, e, f] = transform;
  if (a === 1 && b === 0 && c === 0 && d === 1 && e === 0 && f === 0) {
    return 'none';
  }
  return `matrix(${a}, ${b}, ${c}, ${d}, ${e}, ${f})`;
}
