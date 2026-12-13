import type { Point, StrokeSamplePoint } from '@inkleaf/core';
import type { Viewport } from '../viewport';
import { surfaceToPage } from '../viewport';

/** The kinds of pointing device the engine distinguishes. */
export type PointerKind = 'pen' | 'touch' | 'mouse';

/** Bits of `PointerEvent.buttons` the engine reads. */
export const POINTER_BUTTONS = {
  PRIMARY: 1,
  /** The secondary mouse button, and a pen's barrel button. */
  SECONDARY: 2,
  MIDDLE: 4,
  /** The eraser end of a pen. */
  ERASER: 32,
} as const;

/**
 * The engine's own record of one pointer position. Nothing past this module touches a DOM
 * event.
 */
export interface PointerSample {
  /** Page units. */
  readonly x: number;
  readonly y: number;
  /** `0…1` exactly as the device reported it; see {@link hasMeasuredPressure}. */
  readonly pressure: number;
  /** Degrees `-90…90`, as `PointerEvent.tiltX` / `tiltY`. */
  readonly tiltX: number;
  readonly tiltY: number;
  /** The event's timestamp in milliseconds (the `performance.now()` clock). */
  readonly timeMs: number;
  readonly pointerType: PointerKind;
  /** The `PointerEvent.buttons` bit mask; `0` while hovering. */
  readonly buttons: number;
}

/**
 * The part of a `PointerEvent` the engine reads, as a plain structural type: a real event
 * satisfies it, and so does an object literal in a test.
 */
export interface PointerEventData {
  readonly clientX: number;
  readonly clientY: number;
  readonly pointerType: string;
  readonly buttons: number;
  readonly timeStamp: number;
  readonly pressure?: number;
  readonly tiltX?: number;
  readonly tiltY?: number;
  /** Absent in engines that do not coalesce pointer moves. */
  getCoalescedEvents?(): readonly PointerEventData[];
  /** Absent in engines that do not predict pointer moves. */
  getPredictedEvents?(): readonly PointerEventData[];
}

/** What is needed to place a client-space event on the page. */
export interface PointerSampleFrame {
  /** Client-space position of the surface element's top-left corner. */
  readonly surfaceClientX: number;
  readonly surfaceClientY: number;
  readonly viewport: Viewport;
}

/** The event's position in surface space: CSS pixels from the surface's top-left corner. */
export function eventSurfacePoint(event: PointerEventData, frame: PointerSampleFrame): Point {
  return { x: event.clientX - frame.surfaceClientX, y: event.clientY - frame.surfaceClientY };
}

/** Maps `PointerEvent.pointerType` to a {@link PointerKind}; anything unknown is a mouse. */
export function pointerKindOf(pointerType: string): PointerKind {
  return pointerType === 'pen' || pointerType === 'touch' ? pointerType : 'mouse';
}

function finiteOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Converts one event to a sample in page space. Missing or non-finite channels take the values
 * the Pointer Events specification prescribes for hardware without that sensor: pressure 0.5
 * while a button is down and 0 otherwise, tilt 0.
 */
export function normalizePointerEvent(
  event: PointerEventData,
  frame: PointerSampleFrame,
): PointerSample {
  const pagePoint = surfaceToPage(frame.viewport, eventSurfacePoint(event, frame));
  const buttons = Number.isFinite(event.buttons) ? event.buttons : 0;
  return {
    x: pagePoint.x,
    y: pagePoint.y,
    pressure: clamp(finiteOr(event.pressure, buttons === 0 ? 0 : 0.5), 0, 1),
    tiltX: clamp(finiteOr(event.tiltX, 0), -90, 90),
    tiltY: clamp(finiteOr(event.tiltY, 0), -90, 90),
    timeMs: finiteOr(event.timeStamp, 0),
    pointerType: pointerKindOf(event.pointerType),
    buttons,
  };
}

function normalizeBatch(
  events: readonly PointerEventData[],
  parent: PointerEventData,
  frame: PointerSampleFrame,
): PointerSample[] {
  const parentSample = normalizePointerEvent(parent, frame);
  const samples: PointerSample[] = [];
  let previousTimeMs = Number.NEGATIVE_INFINITY;
  for (const event of events) {
    const sample = normalizePointerEvent(event, frame);
    // Some engines leave type and buttons unset on the events inside a batch, and some stamp
    // them all with one time or out of order; the dispatched event is the authority for the
    // first two and time is made to run forwards.
    const timeMs = Math.max(
      previousTimeMs,
      sample.timeMs > 0 ? sample.timeMs : parentSample.timeMs,
    );
    previousTimeMs = timeMs;
    samples.push({
      ...sample,
      timeMs,
      pointerType: parentSample.pointerType,
      buttons: parentSample.buttons,
    });
  }
  return samples;
}

/**
 * Every position the device reported since the previous event, oldest first, so that ink is
 * drawn at the digitiser's full rate rather than the display's. Falls back to the event itself
 * where coalesced events are unsupported or the list is empty (as it is for `pointerdown`).
 */
export function coalescedPointerSamples(
  event: PointerEventData,
  frame: PointerSampleFrame,
): PointerSample[] {
  const coalesced =
    typeof event.getCoalescedEvents === 'function' ? event.getCoalescedEvents() : [];
  if (coalesced.length === 0) {
    return [normalizePointerEvent(event, frame)];
  }
  return normalizeBatch(coalesced, event, frame);
}

/**
 * Where the engine expects the pointer to go next. These are guesses: they may be drawn as a
 * provisional tail but must never enter a stroke. Empty where prediction is unsupported.
 */
export function predictedPointerSamples(
  event: PointerEventData,
  frame: PointerSampleFrame,
): PointerSample[] {
  const predicted =
    typeof event.getPredictedEvents === 'function' ? event.getPredictedEvents() : [];
  return normalizeBatch(predicted, event, frame);
}

/** True when the eraser end of a pen is in use. */
export function hasEraserEnd(buttons: number): boolean {
  return (buttons & POINTER_BUTTONS.ERASER) !== 0;
}

/** True when a pen's barrel button (or the secondary mouse button) is held. */
export function hasBarrelButton(buttons: number): boolean {
  return (buttons & POINTER_BUTTONS.SECONDARY) !== 0;
}

/** True for a sample taken with no button down. Hover samples never enter a stroke. */
export function isHoverSample(sample: PointerSample): boolean {
  return sample.buttons === 0;
}

/**
 * The last sample of a stroke: the position of `pointerup` with the pressure and tilt of the
 * last sample before it, because `pointerup` itself reports pressure 0 and no buttons.
 */
export function closingSample(pointerUp: PointerSample, lastSample: PointerSample): PointerSample {
  return {
    ...pointerUp,
    pressure: lastSample.pressure,
    tiltX: lastSample.tiltX,
    tiltY: lastSample.tiltY,
    buttons: lastSample.buttons,
    timeMs: Math.max(pointerUp.timeMs, lastSample.timeMs),
  };
}

/**
 * True for the pressure values a device without a pressure sensor reports: exactly 0.5 while
 * in contact, and 0 or 1 at the extremes.
 */
export function isPlaceholderPressure(pressure: number): boolean {
  return pressure === 0.5 || pressure === 0 || pressure === 1;
}

/**
 * Does this device measure pressure? Decided from the data of the whole stroke, not from the
 * pointer type: a stylus without a sensor and a mouse look the same. When this is false the
 * stroke is stored without a pressure channel and the brush simulates pressure from speed.
 */
export function hasMeasuredPressure(pressures: Iterable<number>): boolean {
  for (const pressure of pressures) {
    if (!isPlaceholderPressure(pressure)) {
      return true;
    }
  }
  return false;
}

/**
 * The closest two kept samples may be, in page units: half a device pixel. Denser samples add
 * bytes and overdraw without changing a single painted pixel.
 */
export function sampleSpacing(zoom: number, devicePixelRatio: number): number {
  const devicePixelsPerPageUnit = zoom * devicePixelRatio;
  return devicePixelsPerPageUnit > 0 && Number.isFinite(devicePixelsPerPageUnit)
    ? 0.5 / devicePixelsPerPageUnit
    : 0;
}

/**
 * True when `candidate` should be dropped: it is closer than `spacing` page units to the last
 * kept sample and carries the same pressure. A pen pressing harder without moving still widens
 * the line, so a pressure change always keeps the sample.
 */
export function isRedundantSample(
  lastKept: PointerSample,
  candidate: PointerSample,
  spacing: number,
): boolean {
  return (
    candidate.pressure === lastKept.pressure &&
    Math.hypot(candidate.x - lastKept.x, candidate.y - lastKept.y) < spacing
  );
}

/**
 * Converts a sample to the form {@link StrokeSamplesBuilder} accepts.
 *
 * @param strokeStartTimeMs - `timeMs` of the stroke's first sample; stored times are relative
 * to it.
 * @param includePressure - whether the stroke has a pressure channel (see
 * {@link hasMeasuredPressure}). Tilt follows it: only a device with sensors reports either.
 */
export function toStrokeSamplePoint(
  sample: PointerSample,
  strokeStartTimeMs: number,
  includePressure: boolean,
): StrokeSamplePoint {
  const timeMs = Math.max(0, sample.timeMs - strokeStartTimeMs);
  if (!includePressure) {
    return { x: sample.x, y: sample.y, timeMs };
  }
  return {
    x: sample.x,
    y: sample.y,
    timeMs,
    pressure: sample.pressure,
    tiltXDegrees: sample.tiltX,
    tiltYDegrees: sample.tiltY,
  };
}
