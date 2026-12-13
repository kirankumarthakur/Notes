import * as Y from 'yjs';
import type { Affine } from '../geometry';
import { isIdentityAffine } from '../geometry';
import type { ElementId } from '../ids';
import { isAssetHash, isIdString } from '../ids';
import { normalizeCuts } from '../stroke/cuts';
import type { CutInterval, StrokeInput, StrokeLayer, StrokeSamples } from '../stroke/stroke';
import { STROKE_INPUTS, STROKE_LAYERS } from '../stroke/stroke';
import { COLOR_PATTERN, ELEMENT_KEY } from './element-schema';
import type {
  ImageElement,
  MathSyntax,
  PageElement,
  StrokeElement,
  TextBlockElement,
} from './page-document';
import { MATH_SYNTAXES } from './page-document';

/**
 * Tolerant reading of elements (format specification §4.1): whatever another replica, a newer
 * version or a different program wrote, reading yields either a well-formed snapshot or nothing.
 * An element with an unknown `kind`, or a known key that is missing or ill-typed, is skipped —
 * and left untouched in the document — while keys this version does not know are ignored.
 */

/** Decodes a stroke's stored samples, or returns `null` if they are unreadable. May cache. */
export type SampleDecoder = (bytes: Uint8Array) => StrokeSamples | null;

const NO_CUTS: readonly CutInterval[] = Object.freeze([]);

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isPositiveNumber(value: unknown): value is number {
  return isFiniteNumber(value) && value > 0;
}

function isOneOf<Value extends string>(options: readonly Value[], value: unknown): value is Value {
  return typeof value === 'string' && (options as readonly string[]).includes(value);
}

/**
 * `null` for an absent or identity transform; `undefined` for one that cannot place a stroke
 * (not six finite numbers, or singular, which would collapse the stroke and cannot be inverted
 * for hit testing).
 */
function readTransform(value: unknown): Affine | null | undefined {
  if (value === undefined || value === null) {
    return null;
  }
  if (!Array.isArray(value) || value.length !== 6 || !value.every(isFiniteNumber)) {
    return undefined;
  }
  const [a, b, c, d, e, f] = value as [number, number, number, number, number, number];
  const determinant = a * d - b * c;
  if (determinant === 0 || !Number.isFinite(determinant)) {
    return undefined;
  }
  const transform: Affine = [a, b, c, d, e, f];
  return isIdentityAffine(transform) ? null : transform;
}

/** The stroke's cuts in canonical form; entries that are not `[from, to]` are ignored. */
function readCuts(value: unknown, sampleCount: number): readonly CutInterval[] | undefined {
  if (value === undefined) {
    return NO_CUTS;
  }
  if (!(value instanceof Y.Map)) {
    return undefined;
  }
  if (value.size === 0) {
    return NO_CUTS;
  }
  const intervals: CutInterval[] = [];
  for (const entry of value.values() as IterableIterator<unknown>) {
    if (Array.isArray(entry) && entry.length === 2) {
      const [from, to] = entry as [unknown, unknown];
      if (isFiniteNumber(from) && isFiniteNumber(to)) {
        intervals.push({ from, to });
      }
    }
  }
  return normalizeCuts(intervals, sampleCount);
}

function readStroke(
  id: ElementId,
  order: string,
  map: Y.Map<unknown>,
  decodeSamples: SampleDecoder,
): StrokeElement | undefined {
  const layer = map.get(ELEMENT_KEY.layer);
  const brush = map.get(ELEMENT_KEY.brush);
  const color = map.get(ELEMENT_KEY.color);
  const width = map.get(ELEMENT_KEY.width);
  const input = map.get(ELEMENT_KEY.input);
  const startedAt = map.get(ELEMENT_KEY.startedAt);
  const sampleBytes = map.get(ELEMENT_KEY.samples);
  const transform = readTransform(map.get(ELEMENT_KEY.transform));
  if (
    !isOneOf<StrokeLayer>(STROKE_LAYERS, layer) ||
    typeof brush !== 'string' ||
    typeof color !== 'string' ||
    !COLOR_PATTERN.test(color) ||
    !isPositiveNumber(width) ||
    !isOneOf<StrokeInput>(STROKE_INPUTS, input) ||
    !isFiniteNumber(startedAt) ||
    !(sampleBytes instanceof Uint8Array) ||
    transform === undefined
  ) {
    return undefined;
  }
  const samples = decodeSamples(sampleBytes);
  if (samples === null) {
    return undefined;
  }
  const cuts = readCuts(map.get(ELEMENT_KEY.cuts), samples.count);
  if (cuts === undefined) {
    return undefined;
  }
  return {
    id,
    kind: 'stroke',
    order,
    style: { layer, brush, color: color.toLowerCase(), width },
    samples,
    input,
    startedAt,
    transform,
    cuts,
  };
}

function readTextBlock(
  id: ElementId,
  order: string,
  map: Y.Map<unknown>,
): TextBlockElement | undefined {
  const x = map.get(ELEMENT_KEY.x);
  const y = map.get(ELEMENT_KEY.y);
  const width = map.get(ELEMENT_KEY.width);
  const mathSyntax = map.get(ELEMENT_KEY.mathSyntax);
  if (
    !isFiniteNumber(x) ||
    !isFiniteNumber(y) ||
    !isPositiveNumber(width) ||
    !isOneOf<MathSyntax>(MATH_SYNTAXES, mathSyntax) ||
    !(map.get(ELEMENT_KEY.body) instanceof Y.Text)
  ) {
    return undefined;
  }
  return { id, kind: 'text', order, x, y, width, mathSyntax };
}

function readImage(id: ElementId, order: string, map: Y.Map<unknown>): ImageElement | undefined {
  const x = map.get(ELEMENT_KEY.x);
  const y = map.get(ELEMENT_KEY.y);
  const width = map.get(ELEMENT_KEY.width);
  const height = map.get(ELEMENT_KEY.height);
  const assetHash = map.get(ELEMENT_KEY.assetHash);
  const mime = map.get(ELEMENT_KEY.mime);
  const locked = map.get(ELEMENT_KEY.locked);
  if (
    !isFiniteNumber(x) ||
    !isFiniteNumber(y) ||
    !isPositiveNumber(width) ||
    !isPositiveNumber(height) ||
    !isAssetHash(assetHash) ||
    typeof mime !== 'string' ||
    mime === '' ||
    (locked !== undefined && typeof locked !== 'boolean')
  ) {
    return undefined;
  }
  return {
    id,
    kind: 'image',
    order,
    x,
    y,
    width,
    height,
    assetHash,
    mime,
    isLocked: locked === true,
  };
}

/**
 * Reads the element stored under `id`, or returns `undefined` if this version cannot read it.
 * Never throws and never writes.
 */
export function readElement(
  id: string,
  value: unknown,
  decodeSamples: SampleDecoder,
): PageElement | undefined {
  if (!isIdString(id) || !(value instanceof Y.Map)) {
    return undefined;
  }
  const map = value as Y.Map<unknown>;
  const order = map.get(ELEMENT_KEY.order);
  if (typeof order !== 'string') {
    return undefined;
  }
  const elementId = id as ElementId;
  switch (map.get(ELEMENT_KEY.kind)) {
    case 'stroke':
      return readStroke(elementId, order, map, decodeSamples);
    case 'text':
      return readTextBlock(elementId, order, map);
    case 'image':
      return readImage(elementId, order, map);
    default:
      return undefined;
  }
}

/** The live text body of a readable text block's map. */
export function textBodyOf(map: Y.Map<unknown>): Y.Text | undefined {
  const body = map.get(ELEMENT_KEY.body);
  return body instanceof Y.Text ? body : undefined;
}
