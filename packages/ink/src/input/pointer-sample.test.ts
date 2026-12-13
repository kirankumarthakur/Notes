import { describe, expect, it } from 'vitest';
import type { PointerEventData, PointerSample, PointerSampleFrame } from './pointer-sample';
import {
  closingSample,
  coalescedPointerSamples,
  eventSurfacePoint,
  hasBarrelButton,
  hasEraserEnd,
  hasMeasuredPressure,
  isHoverSample,
  isRedundantSample,
  normalizePointerEvent,
  pointerKindOf,
  predictedPointerSamples,
  sampleSpacing,
  toStrokeSamplePoint,
} from './pointer-sample';

const FRAME: PointerSampleFrame = {
  surfaceClientX: 100,
  surfaceClientY: 50,
  viewport: { pageOriginX: 10, pageOriginY: 20, zoom: 2, surfaceWidth: 800, surfaceHeight: 600 },
};

function penEvent(overrides: Partial<PointerEventData> = {}): PointerEventData {
  return {
    clientX: 300,
    clientY: 250,
    pointerType: 'pen',
    buttons: 1,
    timeStamp: 1000,
    pressure: 0.37,
    tiltX: 12,
    tiltY: -30,
    ...overrides,
  };
}

function sample(overrides: Partial<PointerSample> = {}): PointerSample {
  return {
    x: 0,
    y: 0,
    pressure: 0.5,
    tiltX: 0,
    tiltY: 0,
    timeMs: 0,
    pointerType: 'pen',
    buttons: 1,
    ...overrides,
  };
}

describe('normalizePointerEvent', () => {
  it('places the event on the page through the surface origin and the viewport', () => {
    const normalized = normalizePointerEvent(penEvent(), FRAME);
    // Surface point (200, 200) at zoom 2 from page origin (10, 20).
    expect(eventSurfacePoint(penEvent(), FRAME)).toEqual({ x: 200, y: 200 });
    expect(normalized).toEqual({
      x: 110,
      y: 120,
      pressure: 0.37,
      tiltX: 12,
      tiltY: -30,
      timeMs: 1000,
      pointerType: 'pen',
      buttons: 1,
    });
  });

  it('fills absent channels the way hardware without the sensor reports them', () => {
    const mouseDown: PointerEventData = {
      clientX: 100,
      clientY: 50,
      pointerType: 'mouse',
      buttons: 1,
      timeStamp: 5,
    };
    expect(normalizePointerEvent(mouseDown, FRAME)).toMatchObject({
      pressure: 0.5,
      tiltX: 0,
      tiltY: 0,
    });
    expect(normalizePointerEvent({ ...mouseDown, buttons: 0 }, FRAME).pressure).toBe(0);
  });

  it('clamps out-of-range and replaces non-finite values', () => {
    const normalized = normalizePointerEvent(
      penEvent({ pressure: 1.4, tiltX: 120, tiltY: Number.NaN, timeStamp: Number.NaN }),
      FRAME,
    );
    expect(normalized.pressure).toBe(1);
    expect(normalized.tiltX).toBe(90);
    expect(normalized.tiltY).toBe(0);
    expect(normalized.timeMs).toBe(0);
  });

  it('treats unknown pointer types as a mouse', () => {
    expect(pointerKindOf('pen')).toBe('pen');
    expect(pointerKindOf('touch')).toBe('touch');
    expect(pointerKindOf('')).toBe('mouse');
    expect(pointerKindOf('stylus-of-the-future')).toBe('mouse');
  });
});

describe('coalescedPointerSamples', () => {
  it('returns every coalesced position, oldest first', () => {
    const event = penEvent({
      timeStamp: 1010,
      getCoalescedEvents: () => [
        penEvent({ clientX: 302, timeStamp: 1002, pressure: 0.4 }),
        penEvent({ clientX: 304, timeStamp: 1006, pressure: 0.45 }),
        penEvent({ clientX: 306, timeStamp: 1010, pressure: 0.5 }),
      ],
    });
    const samples = coalescedPointerSamples(event, FRAME);
    expect(samples.map((entry) => entry.x)).toEqual([111, 112, 113]);
    expect(samples.map((entry) => entry.pressure)).toEqual([0.4, 0.45, 0.5]);
    expect(samples.map((entry) => entry.timeMs)).toEqual([1002, 1006, 1010]);
  });

  it('falls back to the event itself without the API or with an empty list', () => {
    expect(coalescedPointerSamples(penEvent(), FRAME)).toEqual([
      normalizePointerEvent(penEvent(), FRAME),
    ]);
    const emptyList = penEvent({ getCoalescedEvents: () => [] });
    expect(coalescedPointerSamples(emptyList, FRAME)).toHaveLength(1);
  });

  it('takes type and buttons from the dispatched event and keeps time monotonic', () => {
    const event = penEvent({
      buttons: 32,
      timeStamp: 2000,
      getCoalescedEvents: () => [
        penEvent({ pointerType: '', buttons: 0, timeStamp: 1990 }),
        penEvent({ pointerType: '', buttons: 0, timeStamp: 1985 }),
        penEvent({ pointerType: '', buttons: 0, timeStamp: 0 }),
      ],
    });
    const samples = coalescedPointerSamples(event, FRAME);
    expect(samples.map((entry) => entry.pointerType)).toEqual(['pen', 'pen', 'pen']);
    expect(samples.map((entry) => entry.buttons)).toEqual([32, 32, 32]);
    expect(samples.map((entry) => entry.timeMs)).toEqual([1990, 1990, 2000]);
  });
});

describe('predictedPointerSamples', () => {
  it('is empty where prediction is unsupported', () => {
    expect(predictedPointerSamples(penEvent(), FRAME)).toEqual([]);
  });

  it('normalises predicted events', () => {
    const event = penEvent({
      getPredictedEvents: () => [penEvent({ clientX: 310, timeStamp: 1008 })],
    });
    expect(predictedPointerSamples(event, FRAME)).toMatchObject([{ x: 115, timeMs: 1008 }]);
  });
});

describe('hardware buttons', () => {
  it('reads the eraser end and the barrel button from the buttons mask', () => {
    expect(hasEraserEnd(32)).toBe(true);
    expect(hasEraserEnd(1)).toBe(false);
    expect(hasBarrelButton(2)).toBe(true);
    expect(hasBarrelButton(3)).toBe(true);
    expect(hasBarrelButton(1)).toBe(false);
  });

  it('recognises hover samples', () => {
    expect(isHoverSample(sample({ buttons: 0 }))).toBe(true);
    expect(isHoverSample(sample({ buttons: 1 }))).toBe(false);
  });
});

describe('closingSample', () => {
  it('takes its position from pointerup and its pressure from the last move', () => {
    const lastMove = sample({ x: 10, y: 10, pressure: 0.62, tiltX: 20, timeMs: 500 });
    const pointerUp = sample({ x: 12, y: 11, pressure: 0, buttons: 0, timeMs: 508 });
    expect(closingSample(pointerUp, lastMove)).toMatchObject({
      x: 12,
      y: 11,
      pressure: 0.62,
      tiltX: 20,
      buttons: 1,
      timeMs: 508,
    });
  });
});

describe('hasMeasuredPressure', () => {
  it('is false when every sample reports a placeholder value', () => {
    expect(hasMeasuredPressure([0.5, 0.5, 0.5])).toBe(false);
    expect(hasMeasuredPressure([0.5, 0, 1, 0.5])).toBe(false);
    expect(hasMeasuredPressure([])).toBe(false);
  });

  it('is true as soon as one sample reports anything else', () => {
    expect(hasMeasuredPressure([0.5, 0.5, 0.501])).toBe(true);
  });
});

describe('sample spacing', () => {
  it('is half a device pixel in page units', () => {
    expect(sampleSpacing(1, 1)).toBe(0.5);
    expect(sampleSpacing(2, 2)).toBe(0.125);
    expect(sampleSpacing(0, 2)).toBe(0);
  });

  it('drops a sample closer than the spacing unless its pressure differs', () => {
    const kept = sample({ x: 5, y: 5, pressure: 0.4 });
    expect(isRedundantSample(kept, sample({ x: 5.2, y: 5.1, pressure: 0.4 }), 0.5)).toBe(true);
    expect(isRedundantSample(kept, sample({ x: 5.2, y: 5.1, pressure: 0.45 }), 0.5)).toBe(false);
    expect(isRedundantSample(kept, sample({ x: 5.6, y: 5, pressure: 0.4 }), 0.5)).toBe(false);
  });
});

describe('toStrokeSamplePoint', () => {
  it('makes time relative to the stroke start and includes the sensor channels on request', () => {
    const penSample = sample({ x: 3, y: 4, pressure: 0.3, tiltX: 5, tiltY: 6, timeMs: 1250 });
    expect(toStrokeSamplePoint(penSample, 1000, true)).toEqual({
      x: 3,
      y: 4,
      timeMs: 250,
      pressure: 0.3,
      tiltXDegrees: 5,
      tiltYDegrees: 6,
    });
    expect(toStrokeSamplePoint(penSample, 1000, false)).toEqual({ x: 3, y: 4, timeMs: 250 });
  });
});
