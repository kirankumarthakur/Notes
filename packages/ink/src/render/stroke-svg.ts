import type { Rect, Stroke } from '@inkleaf/core';
import { expandRect, unionRects } from '@inkleaf/core';
import type { PathSink } from '../geometry/path-sink';
import { strokeBounds } from '../geometry/stroke-bounds';
import { buildStrokePath } from '../geometry/stroke-shape';
import type { InkColorMap } from './ink-color';
import { STORED_INK_COLORS, parseInkColor } from './ink-color';

/** Decimal places kept in SVG coordinates: 1/1000 of a page unit, far below a printer's dot. */
const COORDINATE_DECIMALS = 3;
const FULL_TURN = 2 * Math.PI;
/** Sweeps within this of a full turn are drawn as a full circle. */
const FULL_TURN_TOLERANCE = 1e-9;

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) {
    return '0';
  }
  const text = value.toFixed(COORDINATE_DECIMALS);
  // Trailing zeros and "-0" only make the document bigger.
  const trimmed = text.includes('.') ? text.replace(/\.?0+$/, '') : text;
  return trimmed === '-0' ? '0' : trimmed;
}

/**
 * A {@link PathSink} that writes SVG path data, so that the geometry painted on a canvas and
 * the geometry exported are produced by the same code. Arcs stay arcs: the output is exact
 * at any print resolution.
 */
export class SvgPathSink implements PathSink {
  private readonly parts: string[] = [];
  private hasCurrentPoint = false;

  /** The path data so far: the value of a `d` attribute. */
  get pathData(): string {
    return this.parts.join('');
  }

  moveTo(x: number, y: number): void {
    this.parts.push(`M${formatNumber(x)} ${formatNumber(y)}`);
    this.hasCurrentPoint = true;
  }

  lineTo(x: number, y: number): void {
    this.parts.push(`${this.hasCurrentPoint ? 'L' : 'M'}${formatNumber(x)} ${formatNumber(y)}`);
    this.hasCurrentPoint = true;
  }

  arc(
    centerX: number,
    centerY: number,
    radius: number,
    startAngle: number,
    endAngle: number,
  ): void {
    const sweep = Math.min(FULL_TURN, Math.max(0, endAngle - startAngle));
    const pointAt = (angle: number): string =>
      `${formatNumber(centerX + radius * Math.cos(angle))} ` +
      `${formatNumber(centerY + radius * Math.sin(angle))}`;
    // As on a canvas, a straight line joins the current point to the start of the arc.
    this.parts.push(`${this.hasCurrentPoint ? 'L' : 'M'}${pointAt(startAngle)}`);
    this.hasCurrentPoint = true;
    if (sweep === 0) {
      return;
    }
    const size = formatNumber(radius);
    // Sweep flag 1 is the direction of increasing angle, clockwise on screen, like the canvas.
    if (sweep >= FULL_TURN - FULL_TURN_TOLERANCE) {
      // An SVG arc cannot end where it starts, so a full circle is two halves.
      this.parts.push(`A${size} ${size} 0 1 1 ${pointAt(startAngle + Math.PI)}`);
      this.parts.push(`A${size} ${size} 0 1 1 ${pointAt(startAngle + FULL_TURN)}`);
      return;
    }
    const largeArc = sweep > Math.PI ? 1 : 0;
    this.parts.push(`A${size} ${size} 0 ${largeArc} 1 ${pointAt(startAngle + sweep)}`);
  }

  closePath(): void {
    if (this.hasCurrentPoint) {
      this.parts.push('Z');
    }
  }
}

/**
 * The outline of a stroke as SVG path data in page space: the same capsules the canvas fills,
 * cuts and transform applied. Fill it with the non-zero rule. Empty when nothing of the stroke
 * is visible.
 *
 * @param halfWidths - the brush's half-widths for this stroke, if the caller has them cached.
 */
export function strokeSvgPathData(stroke: Stroke, halfWidths?: Float32Array): string {
  const sink = new SvgPathSink();
  buildStrokePath(sink, stroke, halfWidths);
  return sink.pathData;
}

export interface StrokeSvgOptions {
  /** Maps stored ink colours to exported ones. Export and print use the stored colours. */
  readonly colorMap?: InkColorMap;
}

/**
 * One stroke as an SVG `<path>` element, or the empty string when nothing of it is visible.
 * Colour and opacity are separate attributes, which every SVG consumer understands.
 */
export function strokeToSvgPath(stroke: Stroke, options: StrokeSvgOptions = {}): string {
  const pathData = strokeSvgPathData(stroke);
  if (pathData === '') {
    return '';
  }
  const color = parseInkColor((options.colorMap ?? STORED_INK_COLORS)(stroke.style.color));
  const opacity = color.alpha < 1 ? ` fill-opacity="${formatNumber(color.alpha)}"` : '';
  return `<path d="${pathData}" fill="${color.opaqueColor}"${opacity} fill-rule="nonzero"/>`;
}

export interface StrokesSvgOptions extends StrokeSvgOptions {
  /**
   * The page rectangle the document shows. Defaults to the bounds of the strokes grown by
   * {@link padding}.
   */
  readonly viewBox?: Rect;
  /** Margin around the strokes when {@link viewBox} is not given, in page units. Default 0. */
  readonly padding?: number;
}

/**
 * Strokes as a standalone SVG document, one page unit per user unit, for print and export.
 * The strokes are painted in the order given: pass one layer's strokes in paint order.
 */
export function strokesToSvg(strokes: Iterable<Stroke>, options: StrokesSvgOptions = {}): string {
  const paths: string[] = [];
  let bounds: Rect | null = null;
  for (const stroke of strokes) {
    const path = strokeToSvgPath(stroke, options);
    const strokeRect = path === '' ? null : strokeBounds(stroke);
    if (strokeRect === null) {
      continue;
    }
    paths.push(path);
    bounds = bounds === null ? strokeRect : unionRects(bounds, strokeRect);
  }
  const viewBox =
    options.viewBox ??
    expandRect(bounds ?? { x: 0, y: 0, width: 0, height: 0 }, Math.max(0, options.padding ?? 0));
  const box = [viewBox.x, viewBox.y, viewBox.width, viewBox.height].map(formatNumber).join(' ');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}" ` +
    `width="${formatNumber(viewBox.width)}" height="${formatNumber(viewBox.height)}">` +
    `${paths.join('')}</svg>`
  );
}
