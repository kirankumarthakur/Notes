import { describe, expect, it } from 'vitest';
import type { PaintOperationOf } from '../testing/recording-canvas';
import { RecordingCanvas } from '../testing/recording-canvas';
import type { Viewport } from '../viewport';
import { CanvasSurface } from './canvas-surface';
import {
  DEFAULT_PAPER_THEME,
  PAPER_SPACING,
  PaperRenderer,
  paperPattern,
  paperSpacingStep,
} from './paper-renderer';

const VIEWPORT: Viewport = {
  pageOriginX: 0,
  pageOriginY: 0,
  zoom: 1,
  surfaceWidth: 100,
  surfaceHeight: 60,
};

function createPaper(
  pixelRatio = 1,
  options: { spacing?: number } = {},
): { canvas: RecordingCanvas; surface: CanvasSurface; paper: PaperRenderer } {
  const canvas = new RecordingCanvas();
  const surface = new CanvasSurface(canvas);
  surface.resize({
    cssWidth: 100,
    cssHeight: 60,
    pixelWidth: Math.round(100 * pixelRatio),
    pixelHeight: Math.round(60 * pixelRatio),
  });
  canvas.takeOperations();
  return { canvas, surface, paper: new PaperRenderer({ surface, ...options }) };
}

function rectsOf(canvas: RecordingCanvas): PaintOperationOf<'fillRect'>['rect'][] {
  return canvas.operationsOf('fillRect').map((operation) => operation.rect);
}

describe('paperPattern', () => {
  const rect = { x: -30, y: 10, width: 100, height: 60 };

  it('rules a ruled page horizontally, anchored at the page origin', () => {
    expect(paperPattern('ruled', rect)).toEqual({
      horizontalLines: [26, 52],
      verticalLines: [],
      dotColumns: [],
      dotRows: [],
    });
  });

  it('crosses a grid page both ways, into negative coordinates too', () => {
    const pattern = paperPattern('grid', rect);
    expect(pattern.horizontalLines).toEqual([26, 52]);
    expect(pattern.verticalLines).toEqual([-26, 0, 26, 52]);
  });

  it('dots a dotted page at the crossings of the grid', () => {
    const dots = paperPattern('dots', rect);
    const grid = paperPattern('grid', rect);
    expect(dots.dotColumns).toEqual(grid.verticalLines);
    expect(dots.dotRows).toEqual(grid.horizontalLines);
    expect(dots.horizontalLines).toEqual([]);
  });

  it('leaves a blank page, and a style it does not know, empty', () => {
    const empty = { horizontalLines: [], verticalLines: [], dotColumns: [], dotRows: [] };
    expect(paperPattern('blank', rect)).toEqual(empty);
    expect(paperPattern('hexagons' as never, rect)).toEqual(empty);
  });

  it('includes marks exactly on the edge and honours a custom spacing', () => {
    expect(
      paperPattern('ruled', { x: 0, y: 0, width: 10, height: 20 }, 10).horizontalLines,
    ).toEqual([0, 10, 20]);
    expect(paperPattern('ruled', rect, Number.NaN).horizontalLines).toEqual([]);
  });
});

describe('paperSpacingStep', () => {
  it('keeps every mark while they are far enough apart', () => {
    expect(paperSpacingStep(26, 1, 8)).toBe(1);
    expect(paperSpacingStep(26, 8 / 26, 8)).toBe(1);
  });

  it('drops marks by powers of two as the page shrinks', () => {
    expect(paperSpacingStep(26, 0.3, 8)).toBe(2);
    expect(paperSpacingStep(26, 0.1, 8)).toBe(4);
    expect(paperSpacingStep(26, 0.02, 8)).toBe(16);
  });

  it('does not loop on a scale that is not a positive number', () => {
    expect(paperSpacingStep(26, 0, 8)).toBe(1);
    expect(paperSpacingStep(26, Number.NaN, 8)).toBe(1);
  });
});

describe('PaperRenderer', () => {
  it('paints nothing on a blank page but still clears', () => {
    const { canvas, paper } = createPaper();
    expect(paper.needsRender).toBe(false);
    paper.setViewport(VIEWPORT);
    expect(paper.needsRender).toBe(true);
    paper.render();
    expect(canvas.operations.map((operation) => operation.type)).toEqual(['clearRect']);
    expect(paper.needsRender).toBe(false);
  });

  it('rules whole-pixel lines across the full width', () => {
    const { canvas, paper } = createPaper();
    paper.setPaper('ruled');
    paper.setViewport(VIEWPORT);
    paper.render();
    expect(rectsOf(canvas)).toEqual([
      { x: 0, y: 0, width: 100, height: 1 },
      { x: 0, y: 26, width: 100, height: 1 },
      { x: 0, y: 52, width: 100, height: 1 },
    ]);
    for (const operation of canvas.operationsOf('fillRect')) {
      expect(operation).toMatchObject({
        fillStyle: DEFAULT_PAPER_THEME.lineColor,
        transform: [1, 0, 0, 1, 0, 0],
      });
    }
  });

  it('keeps lines on whole pixels at a fractional zoom, scroll position and pixel ratio', () => {
    const { canvas, paper } = createPaper(1.5);
    paper.setPaper('grid');
    paper.setViewport({ ...VIEWPORT, pageOriginX: 3.3, pageOriginY: 7.7, zoom: 1.37 });
    paper.render();
    const rects = rectsOf(canvas);
    // One rule and two vertical lines cross the 73 × 44 page units in view.
    expect(rects).toHaveLength(3);
    for (const rect of rects) {
      for (const value of [rect.x, rect.y, rect.width, rect.height]) {
        expect(Number.isInteger(value)).toBe(true);
      }
    }
    // Page y = 26 is at (26 − 7.7) × 1.37 × 1.5 = 37.6 pixels; the line is 2 pixels thick.
    expect(rects[0]).toEqual({ x: 0, y: 37, width: 150, height: 2 });
  });

  it('thickens lines with the zoom but never below one pixel', () => {
    const thin = createPaper();
    thin.paper.setPaper('ruled');
    thin.paper.setViewport({ ...VIEWPORT, zoom: 0.4 });
    thin.paper.render();
    expect(rectsOf(thin.canvas).every((rect) => rect.height === 1)).toBe(true);

    const thick = createPaper(2);
    thick.paper.setPaper('ruled');
    thick.paper.setViewport({ ...VIEWPORT, zoom: 2 });
    thick.paper.render();
    expect(rectsOf(thick.canvas).every((rect) => rect.height === 4)).toBe(true);
  });

  it('thins the pattern out when zoomed far out, keeping lines that were there', () => {
    const { canvas, paper } = createPaper();
    paper.setPaper('ruled');
    // At 10 % rules would be 2.6 pixels apart; every fourth is kept, 10.4 pixels apart.
    paper.setViewport({ ...VIEWPORT, zoom: 0.1 });
    paper.render();
    expect(rectsOf(canvas).map((rect) => rect.y)).toEqual([0, 10, 21, 31, 42, 52]);
  });

  it('paints small dots as whole-pixel squares', () => {
    const { canvas, paper } = createPaper();
    paper.setPaper('dots');
    paper.setViewport(VIEWPORT);
    paper.render();
    const rects = rectsOf(canvas);
    // Columns at 0, 26, 52, 78; rows at 0, 26, 52.
    expect(rects).toHaveLength(12);
    expect(rects[5]).toEqual({ x: 25, y: 25, width: 2, height: 2 });
    expect(canvas.operationsOf('fillRect')[0]?.fillStyle).toBe(DEFAULT_PAPER_THEME.dotColor);
    expect(canvas.operationsOf('fill')).toEqual([]);
  });

  it('paints large dots as circles in one fill', () => {
    const { canvas, paper } = createPaper(2);
    paper.setPaper('dots');
    paper.setViewport({ ...VIEWPORT, zoom: 2 });
    paper.render();
    expect(rectsOf(canvas)).toEqual([]);
    const fills = canvas.operationsOf('fill');
    expect(fills).toHaveLength(1);
    const arcs = fills[0]?.commands.filter((command) => command.type === 'arc') ?? [];
    // 50 × 30 page units are visible: columns at 0 and 26, rows at 0 and 26.
    expect(arcs).toHaveLength(4);
    expect(arcs[3]).toMatchObject({ centerX: 104, centerY: 104, radius: 4 });
  });

  it('fills a background when the theme has one', () => {
    const { canvas, paper } = createPaper();
    paper.setTheme({ ...DEFAULT_PAPER_THEME, backgroundColor: '#101214' });
    paper.setViewport(VIEWPORT);
    paper.render();
    expect(canvas.operationsOf('fillRect')).toMatchObject([
      { rect: { x: 0, y: 0, width: 100, height: 60 }, fillStyle: '#101214' },
    ]);
  });

  it('repaints only when the paper, the viewport, the theme or the bitmap changed', () => {
    const { canvas, surface, paper } = createPaper();
    paper.setPaper('ruled');
    paper.setViewport(VIEWPORT);
    paper.render();
    canvas.takeOperations();

    paper.render();
    paper.setPaper('ruled');
    paper.render();
    expect(canvas.operations).toEqual([]);

    paper.setPaper('grid');
    expect(paper.needsRender).toBe(true);
    paper.render();
    expect(rectsOf(canvas).some((rect) => rect.width === 1)).toBe(true);

    surface.resize({ cssWidth: 100, cssHeight: 60, pixelWidth: 200, pixelHeight: 120 });
    canvas.takeOperations();
    expect(paper.needsRender).toBe(true);
    paper.render();
    expect(rectsOf(canvas)[0]).toEqual({ x: 0, y: -1, width: 200, height: 2 });
  });

  it('honours a custom spacing and rejects one that makes no pattern', () => {
    const { canvas, paper } = createPaper(1, { spacing: 20 });
    paper.setPaper('ruled');
    paper.setViewport(VIEWPORT);
    paper.render();
    expect(rectsOf(canvas).map((rect) => rect.y)).toEqual([0, 20, 40, 60]);
    expect(PAPER_SPACING).toBe(26);
    const surface = new CanvasSurface(new RecordingCanvas());
    expect(() => new PaperRenderer({ surface, spacing: 0 })).toThrow(RangeError);
  });

  it('stops painting once destroyed', () => {
    const { canvas, paper } = createPaper();
    paper.setViewport(VIEWPORT);
    paper.destroy();
    paper.render();
    expect(paper.needsRender).toBe(false);
    expect(canvas.operations).toEqual([]);
  });
});
