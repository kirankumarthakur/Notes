import type { PaperStyle, Rect } from '@inkleaf/core';
import { rectBottom, rectRight } from '@inkleaf/core';
import type { Viewport } from '../viewport';
import { visiblePageRect } from '../viewport';
import type { CanvasSurface } from './canvas-surface';

/** Distance between rules, grid lines and dots, in page units: the body text's line height. */
export const PAPER_SPACING = 26;
/** Lines are never drawn closer together than this many bitmap pixels… */
export const PAPER_MIN_LINE_SPACING_PIXELS = 8;
/** …and dots never closer than this. */
export const PAPER_MIN_DOT_SPACING_PIXELS = 12;
/** Diameter of a dot in page units. */
export const PAPER_DOT_DIAMETER = 2;
/** Width of a rule in page units. Never drawn thinner than one bitmap pixel. */
export const PAPER_LINE_WIDTH = 1;

/** Colours of the paper's marks. */
export interface PaperTheme {
  readonly lineColor: string;
  readonly dotColor: string;
  /** Painted behind the pattern; `null` leaves the canvas transparent over a CSS background. */
  readonly backgroundColor: string | null;
}

export const DEFAULT_PAPER_THEME: PaperTheme = {
  lineColor: '#d9dee6',
  dotColor: '#b9c1cd',
  backgroundColor: null,
};

/** The marks of a paper pattern inside a rectangle, in page units. */
export interface PaperPattern {
  /** The y of each horizontal line, ascending. */
  readonly horizontalLines: readonly number[];
  /** The x of each vertical line, ascending. */
  readonly verticalLines: readonly number[];
  /** Dots sit at every pairing of these x… */
  readonly dotColumns: readonly number[];
  /** …with these y. */
  readonly dotRows: readonly number[];
}

export interface PaperRendererOptions {
  /** The paper canvas, bottom of the stack. */
  readonly surface: CanvasSurface;
  readonly paper?: PaperStyle;
  readonly theme?: PaperTheme;
  /** Default {@link PAPER_SPACING}. */
  readonly spacing?: number;
}

/**
 * How many pattern cells to merge into one so that marks stay at least `minSpacingPixels`
 * apart: a power of two, so the marks that remain are a subset of those at the next zoom
 * level and the pattern never appears to slide while zooming.
 */
export function paperSpacingStep(
  spacing: number,
  pixelsPerPageUnit: number,
  minSpacingPixels: number,
): number {
  const spacingPixels = spacing * pixelsPerPageUnit;
  if (!(spacingPixels > 0) || !Number.isFinite(spacingPixels)) {
    return 1;
  }
  let step = 1;
  while (spacingPixels * step < minSpacingPixels) {
    step *= 2;
  }
  return step;
}

/** The multiples of `spacing` inside `[from, to]`, ascending. */
function multiplesWithin(from: number, to: number, spacing: number): number[] {
  const values: number[] = [];
  if (!(spacing > 0) || !Number.isFinite(from) || !Number.isFinite(to)) {
    return values;
  }
  for (let index = Math.ceil(from / spacing); index * spacing <= to; index += 1) {
    values.push(index * spacing);
  }
  return values;
}

/**
 * The marks a paper style puts inside a page rectangle: rules for `ruled`, a square grid for
 * `grid`, dots at the grid's crossings for `dots`, nothing for `blank`. The pattern is
 * anchored at the page origin and is the same for the screen, print and export.
 *
 * @param spacing - distance between marks in page units.
 */
export function paperPattern(
  paper: PaperStyle,
  pageRect: Rect,
  spacing: number = PAPER_SPACING,
): PaperPattern {
  const rows = (): number[] => multiplesWithin(pageRect.y, rectBottom(pageRect), spacing);
  const columns = (): number[] => multiplesWithin(pageRect.x, rectRight(pageRect), spacing);
  switch (paper) {
    case 'ruled':
      return { horizontalLines: rows(), verticalLines: [], dotColumns: [], dotRows: [] };
    case 'grid':
      return { horizontalLines: rows(), verticalLines: columns(), dotColumns: [], dotRows: [] };
    case 'dots':
      return { horizontalLines: [], verticalLines: [], dotColumns: columns(), dotRows: rows() };
    default:
      // `blank`, and any style a newer version of the app may have written.
      return { horizontalLines: [], verticalLines: [], dotColumns: [], dotRows: [] };
  }
}

/**
 * Paints the page's paper: plain, ruled, grid or dots.
 *
 * Every mark is placed on whole bitmap pixels and drawn without anti-aliasing — lines as
 * pixel-aligned rectangles at least one pixel thick — so the pattern is crisp at any zoom and
 * any display scaling. When zooming out would crowd the marks, every second one is dropped,
 * then every fourth, and so on.
 */
export class PaperRenderer {
  private readonly surface: CanvasSurface;
  private readonly spacing: number;
  private paper: PaperStyle;
  private theme: PaperTheme;
  private viewport: Viewport | null = null;
  private isDirty = true;
  private paintedGeneration = -1;

  /** @throws RangeError if the spacing is not a positive number. */
  constructor(options: PaperRendererOptions) {
    const spacing = options.spacing ?? PAPER_SPACING;
    if (!Number.isFinite(spacing) || spacing <= 0) {
      throw new RangeError('The paper spacing must be a positive number');
    }
    this.surface = options.surface;
    this.spacing = spacing;
    this.paper = options.paper ?? 'blank';
    this.theme = options.theme ?? DEFAULT_PAPER_THEME;
  }

  /** True when {@link render} would repaint. */
  get needsRender(): boolean {
    return (
      this.viewport !== null &&
      (this.isDirty || this.surface.bitmapGeneration !== this.paintedGeneration)
    );
  }

  setPaper(paper: PaperStyle): void {
    if (paper !== this.paper) {
      this.paper = paper;
      this.isDirty = true;
    }
  }

  setTheme(theme: PaperTheme): void {
    this.theme = theme;
    this.isDirty = true;
  }

  setViewport(viewport: Viewport): void {
    this.viewport = viewport;
    this.isDirty = true;
  }

  /** Repaints the paper if the style, the theme, the viewport or the bitmap changed. */
  render(): void {
    const viewport = this.viewport;
    if (viewport === null || !this.needsRender) {
      return;
    }
    this.isDirty = false;
    this.paintedGeneration = this.surface.bitmapGeneration;
    const { pixelWidth, pixelHeight } = this.surface.size;
    if (pixelWidth === 0 || pixelHeight === 0) {
      return;
    }
    const context = this.surface.context;
    this.surface.clear();
    if (this.theme.backgroundColor !== null) {
      context.fillStyle = this.theme.backgroundColor;
      context.fillRect(0, 0, pixelWidth, pixelHeight);
    }

    const [scaleX, , , scaleY, offsetX, offsetY] = this.surface.viewportTransform(viewport);
    const pixelsPerPageUnit = Math.sqrt(scaleX * scaleY);
    const isDotted = this.paper === 'dots';
    const step = paperSpacingStep(
      this.spacing,
      pixelsPerPageUnit,
      isDotted ? PAPER_MIN_DOT_SPACING_PIXELS : PAPER_MIN_LINE_SPACING_PIXELS,
    );
    const pattern = paperPattern(this.paper, visiblePageRect(viewport), this.spacing * step);

    const thickness = Math.max(1, Math.round(PAPER_LINE_WIDTH * pixelsPerPageUnit));
    const lineOffset = Math.floor(thickness / 2);
    context.fillStyle = this.theme.lineColor;
    for (const y of pattern.horizontalLines) {
      context.fillRect(0, Math.round(y * scaleY + offsetY) - lineOffset, pixelWidth, thickness);
    }
    for (const x of pattern.verticalLines) {
      context.fillRect(Math.round(x * scaleX + offsetX) - lineOffset, 0, thickness, pixelHeight);
    }

    if (pattern.dotColumns.length === 0 || pattern.dotRows.length === 0) {
      return;
    }
    const diameter = Math.max(1, Math.round(PAPER_DOT_DIAMETER * pixelsPerPageUnit));
    const dotOffset = Math.floor(diameter / 2);
    context.fillStyle = this.theme.dotColor;
    if (diameter <= 2) {
      // Too small to be round: a whole-pixel square is the sharpest dot there is.
      for (const y of pattern.dotRows) {
        const top = Math.round(y * scaleY + offsetY) - dotOffset;
        for (const x of pattern.dotColumns) {
          context.fillRect(Math.round(x * scaleX + offsetX) - dotOffset, top, diameter, diameter);
        }
      }
      return;
    }
    const radius = diameter / 2;
    // Centred on a pixel corner for an even diameter and on a pixel centre for an odd one, so
    // that every dot covers the same pixels.
    const centerShift = diameter % 2 === 0 ? 0 : 0.5;
    context.beginPath();
    for (const y of pattern.dotRows) {
      const centerY = Math.round(y * scaleY + offsetY) + centerShift;
      for (const x of pattern.dotColumns) {
        const centerX = Math.round(x * scaleX + offsetX) + centerShift;
        context.moveTo(centerX + radius, centerY);
        context.arc(centerX, centerY, radius, 0, 2 * Math.PI);
        context.closePath();
      }
    }
    context.fill('nonzero');
  }

  /** Stops painting. The canvas is left to its owner. */
  destroy(): void {
    this.viewport = null;
  }
}
