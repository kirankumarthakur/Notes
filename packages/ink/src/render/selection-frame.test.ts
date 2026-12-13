import { rotationAffine, translationAffine } from '@inkleaf/core';
import { describe, expect, it } from 'vitest';
import type { Viewport } from '../viewport';
import type { SelectionFrame } from './selection-frame';
import {
  ROTATE_HANDLE_OFFSET_PX,
  SELECTION_FRAME_PADDING_PX,
  isPointInSelectionFrame,
  selectionFrameOutline,
  selectionHandleAt,
  selectionHandles,
} from './selection-frame';

const VIEWPORT: Viewport = {
  pageOriginX: 100,
  pageOriginY: 50,
  zoom: 2,
  surfaceWidth: 800,
  surfaceHeight: 600,
};
const FRAME: SelectionFrame = {
  rect: { x: 150, y: 100, width: 100, height: 50 },
  transform: null,
  hasHandles: true,
};
const PAD = SELECTION_FRAME_PADDING_PX;

function expectPoint(actual: { x: number; y: number }, x: number, y: number): void {
  expect(actual.x).toBeCloseTo(x, 9);
  expect(actual.y).toBeCloseTo(y, 9);
}

describe('selectionFrameOutline', () => {
  it('surrounds the selection on the surface with a fixed margin', () => {
    const outline = selectionFrameOutline(FRAME, VIEWPORT);
    // The selection covers surface (100, 100) … (300, 200).
    expectPoint(outline.corners[0], 100 - PAD, 100 - PAD);
    expectPoint(outline.corners[1], 300 + PAD, 100 - PAD);
    expectPoint(outline.corners[2], 300 + PAD, 200 + PAD);
    expectPoint(outline.corners[3], 100 - PAD, 200 + PAD);
    expectPoint(outline.topCenter, 200, 100 - PAD);
    expectPoint(outline.rotateHandle, 200, 100 - PAD - ROTATE_HANDLE_OFFSET_PX);
  });

  it('follows a preview move', () => {
    const outline = selectionFrameOutline(
      { ...FRAME, transform: translationAffine(10, -5) },
      VIEWPORT,
    );
    expectPoint(outline.corners[0], 120 - PAD, 90 - PAD);
  });

  it('rotates with a preview rotation, the handle staying above the top edge', () => {
    const center = { x: 200, y: 125 };
    const outline = selectionFrameOutline(
      { ...FRAME, transform: rotationAffine(Math.PI / 2, center) },
      VIEWPORT,
    );
    // A quarter turn clockwise: the top edge now faces right.
    expectPoint(outline.corners[0], 250 + PAD, 50 - PAD);
    expectPoint(outline.corners[1], 250 + PAD, 250 + PAD);
    expectPoint(outline.topCenter, 250 + PAD, 150);
    expectPoint(outline.rotateHandle, 250 + PAD + ROTATE_HANDLE_OFFSET_PX, 150);
  });

  it('frames a selection of no width or height', () => {
    const dot = selectionFrameOutline(
      { rect: { x: 150, y: 100, width: 0, height: 0 }, transform: null, hasHandles: true },
      VIEWPORT,
    );
    expectPoint(dot.corners[0], 100 - PAD, 100 - PAD);
    expectPoint(dot.corners[2], 100 + PAD, 100 + PAD);

    const line = selectionFrameOutline(
      { rect: { x: 150, y: 100, width: 100, height: 0 }, transform: null, hasHandles: true },
      VIEWPORT,
    );
    expectPoint(line.corners[0], 100 - PAD, 100 - PAD);
    expectPoint(line.corners[2], 300 + PAD, 100 + PAD);
    expectPoint(line.rotateHandle, 200, 100 - PAD - ROTATE_HANDLE_OFFSET_PX);

    const upright = selectionFrameOutline(
      { rect: { x: 150, y: 100, width: 0, height: 50 }, transform: null, hasHandles: true },
      VIEWPORT,
    );
    expectPoint(upright.corners[0], 100 - PAD, 100 - PAD);
    expectPoint(upright.corners[2], 100 + PAD, 200 + PAD);
  });
});

describe('selection handles', () => {
  it('lists the four corners and the rotation handle', () => {
    const handles = selectionHandles(FRAME, VIEWPORT);
    expect(handles.map((handle) => handle.kind)).toEqual([
      'scale-top-left',
      'scale-top-right',
      'scale-bottom-right',
      'scale-bottom-left',
      'rotate',
    ]);
    expectPoint(handles[2]?.surfacePoint ?? { x: 0, y: 0 }, 300 + PAD, 200 + PAD);
  });

  it('has none for a selection that can only be moved', () => {
    const frame = { ...FRAME, hasHandles: false };
    expect(selectionHandles(frame, VIEWPORT)).toEqual([]);
    expect(selectionHandleAt(frame, VIEWPORT, { x: 100 - PAD, y: 100 - PAD })).toBeNull();
  });

  it('grabs the nearest handle within reach', () => {
    expect(selectionHandleAt(FRAME, VIEWPORT, { x: 96, y: 97 })).toBe('scale-top-left');
    expect(selectionHandleAt(FRAME, VIEWPORT, { x: 305, y: 207 })).toBe('scale-bottom-right');
    expect(selectionHandleAt(FRAME, VIEWPORT, { x: 203, y: 72 })).toBe('rotate');
    expect(selectionHandleAt(FRAME, VIEWPORT, { x: 200, y: 150 })).toBeNull();
    expect(selectionHandleAt(FRAME, VIEWPORT, { x: 96, y: 97 }, 1)).toBeNull();
  });

  it('prefers the closer of two handles that are both within reach', () => {
    const tiny: SelectionFrame = {
      rect: { x: 150, y: 100, width: 2, height: 2 },
      transform: null,
      hasHandles: true,
    };
    const handles = selectionHandles(tiny, VIEWPORT);
    for (const handle of handles) {
      expect(selectionHandleAt(tiny, VIEWPORT, handle.surfacePoint)).toBe(handle.kind);
    }
  });
});

describe('isPointInSelectionFrame', () => {
  it('is true inside the frame, margin included, and false outside', () => {
    expect(isPointInSelectionFrame(FRAME, VIEWPORT, { x: 200, y: 150 })).toBe(true);
    expect(isPointInSelectionFrame(FRAME, VIEWPORT, { x: 100 - PAD + 1, y: 150 })).toBe(true);
    expect(isPointInSelectionFrame(FRAME, VIEWPORT, { x: 100 - PAD - 1, y: 150 })).toBe(false);
    expect(isPointInSelectionFrame(FRAME, VIEWPORT, { x: 200, y: 300 })).toBe(false);
  });

  it('follows a rotated frame', () => {
    const rotated = { ...FRAME, transform: rotationAffine(Math.PI / 2, { x: 200, y: 125 }) };
    // Upright the frame is 200 wide and 100 tall; turned, it is 100 wide and 200 tall.
    expect(isPointInSelectionFrame(rotated, VIEWPORT, { x: 200, y: 240 })).toBe(true);
    expect(isPointInSelectionFrame(rotated, VIEWPORT, { x: 290, y: 150 })).toBe(false);
  });
});
