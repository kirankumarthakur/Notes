import type { Affine } from '../geometry';
import { isSimilarityAffine } from '../geometry';
import { isAssetHash } from '../ids';
import type { CutInterval, StrokeStyle } from '../stroke/stroke';
import { STROKE_INPUTS, STROKE_LAYERS } from '../stroke/stroke';
import { COLOR_PATTERN } from './element-schema';
import type { MathSyntax, NewImage, NewStroke, NewTextBlock, PaperStyle } from './page-document';
import { MATH_SYNTAXES, PAPER_STYLES } from './page-document';

/**
 * Argument checks for everything written to a page. A value that fails is a programmer error and
 * throws `RangeError` before any transaction starts, so a rejected call changes nothing.
 */

/** `<name>/<version>`, e.g. `pen/1` (format specification §4.4). */
const BRUSH_PATTERN = /^[a-z0-9][a-z0-9-]*\/[0-9]+$/;

function describe(value: unknown): string {
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
}

export function assertFinite(name: string, value: unknown): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number, got ${describe(value)}`);
  }
}

export function assertPositive(name: string, value: unknown): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive number, got ${describe(value)}`);
  }
}

function assertOneOf(name: string, options: readonly string[], value: unknown): void {
  if (typeof value !== 'string' || !options.includes(value)) {
    throw new RangeError(`${name} must be one of ${options.join(', ')}, got ${describe(value)}`);
  }
}

export function assertPaperStyle(value: unknown): asserts value is PaperStyle {
  assertOneOf('paper', PAPER_STYLES, value);
}

export function assertMathSyntax(value: unknown): asserts value is MathSyntax {
  assertOneOf('mathSyntax', MATH_SYNTAXES, value);
}

/** Checks the properties that are present; a restyle names only the ones it changes. */
export function assertStrokeStyle(style: Partial<StrokeStyle>): void {
  if (style.layer !== undefined) {
    assertOneOf('style.layer', STROKE_LAYERS, style.layer);
  }
  if (style.brush !== undefined && !BRUSH_PATTERN.test(String(style.brush))) {
    throw new RangeError(`style.brush must be <name>/<version>, got ${describe(style.brush)}`);
  }
  if (style.color !== undefined && !COLOR_PATTERN.test(String(style.color))) {
    throw new RangeError(`style.color must be #rrggbbaa, got ${describe(style.color)}`);
  }
  if (style.width !== undefined) {
    assertPositive('style.width', style.width);
  }
}

/**
 * Writers produce only similarity transforms — translate, rotate, uniform scale, mirror — because
 * a stroke's rendered width is defined as `width × √|det transform|` (format specification §4.1).
 */
export function assertSimilarityTransform(transform: Affine): void {
  if (
    !Array.isArray(transform) ||
    transform.length !== 6 ||
    !transform.every((value) => typeof value === 'number' && Number.isFinite(value)) ||
    !isSimilarityAffine(transform)
  ) {
    throw new RangeError(
      `transform must be a similarity (translate, rotate, uniform scale, mirror), got ${describe(transform)}`,
    );
  }
}

export function assertNewStroke(stroke: NewStroke): void {
  const { style } = stroke;
  if (
    style.layer === undefined ||
    style.brush === undefined ||
    style.color === undefined ||
    style.width === undefined
  ) {
    throw new RangeError('A new stroke needs a complete style');
  }
  assertStrokeStyle(style);
  assertOneOf('input', STROKE_INPUTS, stroke.input);
  assertFinite('startedAt', stroke.startedAt);
  if (stroke.transform !== undefined && stroke.transform !== null) {
    assertSimilarityTransform(stroke.transform);
  }
}

export function assertNewTextBlock(block: NewTextBlock): void {
  assertFinite('x', block.x);
  assertFinite('y', block.y);
  assertPositive('width', block.width);
  assertMathSyntax(block.mathSyntax);
  if (block.markdown !== undefined && typeof block.markdown !== 'string') {
    throw new RangeError('markdown must be a string');
  }
}

export function assertNewImage(image: NewImage): void {
  assertFinite('x', image.x);
  assertFinite('y', image.y);
  assertPositive('width', image.width);
  assertPositive('height', image.height);
  if (!isAssetHash(image.assetHash)) {
    throw new RangeError(`assetHash must be a SHA-256 in hex, got ${describe(image.assetHash)}`);
  }
  if (typeof image.mime !== 'string' || image.mime === '') {
    throw new RangeError(`mime must be a non-empty string, got ${describe(image.mime)}`);
  }
}

export function assertCutIntervals(intervals: readonly CutInterval[]): void {
  for (const interval of intervals) {
    assertFinite('interval.from', interval.from);
    assertFinite('interval.to', interval.to);
  }
}
