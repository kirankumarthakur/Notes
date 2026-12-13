import { applyAffine } from '@inkleaf/core';
import { describe, expect, it } from 'vitest';
import { createSeededRandom } from '../testing/seeded-random';
import type { Viewport } from '../viewport';
import { pageToSurface, panViewport, zoomViewportAt } from '../viewport';
import { cssTransformOf, paintedBitmapTransform } from './painted-bitmap-transform';

const VIEWPORT: Viewport = {
  pageOriginX: 100,
  pageOriginY: 50,
  zoom: 2,
  surfaceWidth: 400,
  surfaceHeight: 300,
};

describe('paintedBitmapTransform', () => {
  it('is the identity while the viewport is the painted one', () => {
    expect(paintedBitmapTransform(VIEWPORT, { ...VIEWPORT })).toEqual([1, 0, 0, 1, 0, 0]);
  });

  it('follows a pan by the same number of surface pixels', () => {
    expect(paintedBitmapTransform(VIEWPORT, panViewport(VIEWPORT, 30, -12))).toEqual([
      1, 0, 0, 1, 30, -12,
    ]);
  });

  it('keeps the zoom anchor still', () => {
    const anchor = { x: 120, y: 80 };
    const transform = paintedBitmapTransform(VIEWPORT, zoomViewportAt(VIEWPORT, 3, anchor));
    expect(transform[0]).toBeCloseTo(1.5, 12);
    const moved = applyAffine(transform, anchor);
    expect(moved.x).toBeCloseTo(anchor.x, 9);
    expect(moved.y).toBeCloseTo(anchor.y, 9);
  });

  it('puts every painted page point where the new viewport shows it', () => {
    const random = createSeededRandom(0xb17a9);
    for (let round = 0; round < 100; round += 1) {
      const painted: Viewport = {
        ...VIEWPORT,
        pageOriginX: random.between(-500, 500),
        pageOriginY: random.between(-500, 500),
        zoom: random.between(0.1, 8),
      };
      const current: Viewport = {
        ...VIEWPORT,
        pageOriginX: random.between(-500, 500),
        pageOriginY: random.between(-500, 500),
        zoom: random.between(0.1, 8),
      };
      const pagePoint = { x: random.between(-800, 800), y: random.between(-800, 800) };
      const onBitmap = pageToSurface(painted, pagePoint);
      const shown = applyAffine(paintedBitmapTransform(painted, current), onBitmap);
      const expected = pageToSurface(current, pagePoint);
      expect(shown.x).toBeCloseTo(expected.x, 6);
      expect(shown.y).toBeCloseTo(expected.y, 6);
    }
  });
});

describe('cssTransformOf', () => {
  it('writes a CSS matrix', () => {
    expect(cssTransformOf([1.5, 0, 0, 1.5, -60, 12.25])).toBe('matrix(1.5, 0, 0, 1.5, -60, 12.25)');
  });

  it('writes none for the identity', () => {
    expect(cssTransformOf([1, 0, 0, 1, 0, 0])).toBe('none');
  });
});
