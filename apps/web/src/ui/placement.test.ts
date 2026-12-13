import { describe, expect, it } from 'vitest';
import { computePlacement } from './placement';
import type { PlacementRequest } from './placement';

const VIEWPORT = { width: 1000, height: 800 };

function request(overrides: Partial<PlacementRequest>): PlacementRequest {
  return {
    anchorRect: { left: 400, top: 300, width: 100, height: 40 },
    floatingSize: { width: 200, height: 120 },
    viewportSize: VIEWPORT,
    side: 'bottom',
    alignment: 'start',
    offsetPx: 6,
    viewportMarginPx: 8,
    ...overrides,
  };
}

describe('computePlacement', () => {
  it('places below the anchor, aligned to its start', () => {
    expect(computePlacement(request({}))).toMatchObject({ left: 400, top: 346, side: 'bottom' });
  });

  it('places on each side with the offset between', () => {
    expect(computePlacement(request({ side: 'top' }))).toMatchObject({ left: 400, top: 174 });
    expect(computePlacement(request({ side: 'right' }))).toMatchObject({ left: 506, top: 300 });
    expect(computePlacement(request({ side: 'left' }))).toMatchObject({ left: 194, top: 300 });
  });

  it('aligns to the centre and to the end of the anchor', () => {
    expect(computePlacement(request({ alignment: 'center' })).left).toBe(350);
    expect(computePlacement(request({ alignment: 'end' })).left).toBe(300);
    expect(computePlacement(request({ side: 'right', alignment: 'center' })).top).toBe(260);
    expect(computePlacement(request({ side: 'right', alignment: 'end' })).top).toBe(220);
  });

  it('flips to the opposite side when the preferred side is too small', () => {
    const nearBottom = request({ anchorRect: { left: 400, top: 720, width: 100, height: 40 } });
    expect(computePlacement(nearBottom)).toMatchObject({ side: 'top', top: 720 - 6 - 120 });

    const nearTop = request({
      side: 'top',
      anchorRect: { left: 400, top: 20, width: 100, height: 40 },
    });
    expect(computePlacement(nearTop)).toMatchObject({ side: 'bottom', top: 66 });

    const nearRight = request({
      side: 'right',
      anchorRect: { left: 880, top: 300, width: 100, height: 40 },
    });
    expect(computePlacement(nearRight)).toMatchObject({ side: 'left', left: 880 - 6 - 200 });
  });

  it('stays on the preferred side when the opposite side has even less room', () => {
    const cramped = request({
      viewportSize: { width: 1000, height: 200 },
      anchorRect: { left: 400, top: 60, width: 100, height: 40 },
    });
    const placement = computePlacement(cramped);
    expect(placement.side).toBe('bottom');
    // Clamped into the viewport rather than hanging off its bottom edge.
    expect(placement.top).toBe(200 - 8 - 120);
    expect(placement.availableHeightPx).toBe(200 - 100 - 6 - 8);
  });

  it('shifts along the other axis to stay inside the viewport margin', () => {
    const atRightEdge = request({ anchorRect: { left: 930, top: 300, width: 60, height: 40 } });
    expect(computePlacement(atRightEdge).left).toBe(1000 - 8 - 200);

    const atLeftEdge = request({
      alignment: 'end',
      anchorRect: { left: 10, top: 300, width: 60, height: 40 },
    });
    expect(computePlacement(atLeftEdge).left).toBe(8);

    const atTopEdge = request({
      side: 'right',
      alignment: 'center',
      anchorRect: { left: 400, top: 10, width: 100, height: 40 },
    });
    expect(computePlacement(atTopEdge).top).toBe(8);
  });

  it('starts at the margin when the floating element is larger than the viewport', () => {
    const huge = request({ floatingSize: { width: 1200, height: 120 } });
    expect(computePlacement(huge).left).toBe(8);
  });

  it('reports the room available on the chosen side', () => {
    const placement = computePlacement(request({}));
    expect(placement.availableHeightPx).toBe(800 - 340 - 6 - 8);
    expect(placement.availableWidthPx).toBe(1000 - 16);

    const sideways = computePlacement(request({ side: 'left' }));
    expect(sideways.availableWidthPx).toBe(400 - 6 - 8);
    expect(sideways.availableHeightPx).toBe(800 - 16);
  });

  it('returns whole pixels', () => {
    const placement = computePlacement(
      request({
        alignment: 'center',
        anchorRect: { left: 400.4, top: 300.3, width: 33.3, height: 40 },
        floatingSize: { width: 120.5, height: 30 },
      }),
    );
    expect(Number.isInteger(placement.left)).toBe(true);
    expect(Number.isInteger(placement.top)).toBe(true);
  });
});
