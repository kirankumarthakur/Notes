import type { Point, Stroke } from '@inkleaf/core';
import { rotationAffine, strokeSamplesFromPoints } from '@inkleaf/core';
import { describe, expect, it } from 'vitest';
import { RecordingPathSink, flattenPathCommands, isPointInFilledPath } from '../geometry/path-sink';
import { strokeBounds } from '../geometry/stroke-bounds';
import { buildStrokePath } from '../geometry/stroke-shape';
import { HIGHLIGHTER_STYLE, PEN_STYLE, randomStroke } from '../testing/ink-fixtures';
import { createSeededRandom } from '../testing/seeded-random';
import { darkThemeInkColor } from './ink-color';
import { SvgPathSink, strokeSvgPathData, strokeToSvgPath, strokesToSvg } from './stroke-svg';

function penLine(overrides: Partial<Stroke> = {}): Stroke {
  return {
    style: PEN_STYLE,
    samples: strokeSamplesFromPoints([
      { x: 10, y: 10, pressure: 0.5 },
      { x: 50, y: 10, pressure: 0.5 },
      { x: 90, y: 30, pressure: 0.8 },
    ]),
    input: 'pen',
    transform: null,
    cuts: [],
    ...overrides,
  };
}

/**
 * Reads path data back into polygons, the way an SVG renderer would: `M`, `L`, `Z` and
 * circular `A` arcs, the arcs flattened into short chords.
 */
function polygonsOfPathData(pathData: string): Point[][] {
  const polygons: Point[][] = [];
  let current: Point[] = [];
  const tokens = pathData.match(/[MLAZ]|-?\d+(?:\.\d+)?/g) ?? [];
  let position = 0;
  const number = (): number => Number(tokens[position++]);
  while (position < tokens.length) {
    const command = tokens[position++];
    if (command === 'M') {
      current = [{ x: number(), y: number() }];
      polygons.push(current);
    } else if (command === 'L') {
      current.push({ x: number(), y: number() });
    } else if (command === 'A') {
      const radius = number();
      position += 2;
      const isLargeArc = number() === 1;
      const isClockwise = number() === 1;
      const end = { x: number(), y: number() };
      const start = current[current.length - 1];
      if (start === undefined || !isClockwise) {
        throw new Error('Unexpected arc');
      }
      // The centre of a clockwise arc lies to the right of the chord (y down) for a small
      // arc and to the left for a large one.
      const chordX = end.x - start.x;
      const chordY = end.y - start.y;
      const chord = Math.hypot(chordX, chordY);
      const height = Math.sqrt(Math.max(0, radius * radius - (chord * chord) / 4));
      const side = isLargeArc ? -1 : 1;
      const centerX = (start.x + end.x) / 2 - (side * height * chordY) / chord;
      const centerY = (start.y + end.y) / 2 + (side * height * chordX) / chord;
      const startAngle = Math.atan2(start.y - centerY, start.x - centerX);
      let sweep = Math.atan2(end.y - centerY, end.x - centerX) - startAngle;
      while (sweep <= 0) {
        sweep += 2 * Math.PI;
      }
      const steps = Math.max(1, Math.ceil(sweep / (Math.PI / 48)));
      for (let step = 1; step <= steps; step += 1) {
        const angle = startAngle + (sweep * step) / steps;
        current.push({
          x: centerX + radius * Math.cos(angle),
          y: centerY + radius * Math.sin(angle),
        });
      }
    } else if (command !== 'Z') {
      throw new Error(`Unexpected token ${command}`);
    }
  }
  return polygons;
}

describe('SvgPathSink', () => {
  it('writes lines and closes sub-paths', () => {
    const sink = new SvgPathSink();
    sink.moveTo(1, 2);
    sink.lineTo(3.5, -4);
    sink.closePath();
    expect(sink.pathData).toBe('M1 2L3.5 -4Z');
  });

  it('rounds to a thousandth and drops trailing zeros and negative zero', () => {
    const sink = new SvgPathSink();
    sink.moveTo(1.23456, -0.00001);
    sink.lineTo(2.5, 100);
    expect(sink.pathData).toBe('M1.235 0L2.5 100');
  });

  it('writes an arc as a line to its start and a clockwise SVG arc', () => {
    const sink = new SvgPathSink();
    sink.moveTo(0, 0);
    sink.arc(10, 0, 5, 0, Math.PI / 2);
    expect(sink.pathData).toBe('M0 0L15 0A5 5 0 0 1 10 5');
  });

  it('starts a sub-path at an arc that has no current point', () => {
    const sink = new SvgPathSink();
    sink.arc(10, 0, 5, 0, Math.PI / 2);
    expect(sink.pathData).toBe('M15 0A5 5 0 0 1 10 5');
  });

  it('marks arcs of more than half a turn as large', () => {
    const sink = new SvgPathSink();
    sink.arc(0, 0, 5, 0, 1.5 * Math.PI);
    expect(sink.pathData).toBe('M5 0A5 5 0 1 1 0 -5');
  });

  it('writes a full circle as two half turns', () => {
    const sink = new SvgPathSink();
    sink.moveTo(15, 0);
    sink.arc(10, 0, 5, 0, 2 * Math.PI);
    sink.closePath();
    expect(sink.pathData).toBe('M15 0L15 0A5 5 0 1 1 5 0A5 5 0 1 1 15 0Z');
  });

  it('writes nothing for an empty path', () => {
    const sink = new SvgPathSink();
    sink.closePath();
    expect(sink.pathData).toBe('');
  });
});

describe('strokeSvgPathData', () => {
  it('describes the same shape the canvas fills, for random strokes with cuts and transforms', () => {
    const random = createSeededRandom(0x5f6);
    let insideCount = 0;
    let outsideCount = 0;
    for (let round = 0; round < 40; round += 1) {
      const created = randomStroke(random, { extent: 100, maxSampleCount: 12 });
      const lastParameter = created.samples.count - 1;
      const cutFrom = random.between(0, Math.max(0, lastParameter - 1));
      const stroke: Stroke = {
        style: created.style,
        samples: created.samples,
        input: created.input,
        transform: created.transform ?? null,
        cuts:
          lastParameter >= 2 && random.chance(0.5)
            ? [{ from: cutFrom, to: Math.min(lastParameter, cutFrom + random.between(0.3, 1.5)) }]
            : [],
      };
      const canvasPath = new RecordingPathSink();
      buildStrokePath(canvasPath, stroke);
      const canvasPolygons = flattenPathCommands(canvasPath.commands);
      const svgPolygons = polygonsOfPathData(strokeSvgPathData(stroke));
      const bounds = strokeBounds(stroke);
      if (bounds === null) {
        expect(svgPolygons).toEqual([]);
        continue;
      }
      for (let probe = 0; probe < 150; probe += 1) {
        const point = {
          x: random.between(bounds.x - 2, bounds.x + bounds.width + 2),
          y: random.between(bounds.y - 2, bounds.y + bounds.height + 2),
        };
        const expected = isPointInFilledPath(point, canvasPolygons);
        // Points on the outline can fall either way after rounding to a thousandth.
        const isNearEdge = [-0.05, 0.05].some(
          (shift) =>
            isPointInFilledPath({ x: point.x + shift, y: point.y }, canvasPolygons) !== expected ||
            isPointInFilledPath({ x: point.x, y: point.y + shift }, canvasPolygons) !== expected,
        );
        if (isNearEdge) {
          continue;
        }
        expect(isPointInFilledPath(point, svgPolygons)).toBe(expected);
        if (expected) {
          insideCount += 1;
        } else {
          outsideCount += 1;
        }
      }
    }
    expect(insideCount).toBeGreaterThan(300);
    expect(outsideCount).toBeGreaterThan(300);
  });

  it('is empty for a stroke that is erased completely', () => {
    expect(strokeSvgPathData(penLine({ cuts: [{ from: 0, to: 2 }] }))).toBe('');
  });

  it('uses half-widths the caller already has', () => {
    const stroke = penLine();
    const thin = strokeSvgPathData(stroke, new Float32Array([0.5, 0.5, 0.5]));
    expect(thin).not.toBe(strokeSvgPathData(stroke));
    expect(thin).toContain('A0.5 0.5');
  });
});

describe('strokeToSvgPath', () => {
  it('writes an opaque stroke as a filled path', () => {
    const path = strokeToSvgPath(penLine());
    expect(path).toMatch(/^<path d="M[^"]+Z" fill="#1a1a1a" fill-rule="nonzero"\/>$/);
  });

  it('writes the alpha of a highlighter as fill-opacity', () => {
    const path = strokeToSvgPath(penLine({ style: HIGHLIGHTER_STYLE }));
    expect(path).toContain('fill="#ffe066" fill-opacity="0.502"');
  });

  it('maps colours when asked', () => {
    expect(strokeToSvgPath(penLine(), { colorMap: darkThemeInkColor })).toContain('fill="#e5e5e5"');
  });

  it('writes nothing for a stroke with nothing visible', () => {
    expect(strokeToSvgPath(penLine({ cuts: [{ from: 0, to: 2 }] }))).toBe('');
  });
});

describe('strokesToSvg', () => {
  it('wraps the strokes, in the order given, in a document sized to them', () => {
    const first = penLine();
    const second = penLine({
      style: { ...PEN_STYLE, color: '#ff0000ff' },
      transform: rotationAffine(Math.PI / 2, { x: 50, y: 50 }),
    });
    const svg = strokesToSvg([first, penLine({ cuts: [{ from: 0, to: 2 }] }), second], {
      padding: 4,
    });

    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="')).toBe(true);
    expect(svg.endsWith('</svg>')).toBe(true);
    expect(svg.match(/<path /g)).toHaveLength(2);
    expect(svg.indexOf('#1a1a1a')).toBeLessThan(svg.indexOf('#ff0000'));

    const [, x, y, width, height] =
      /viewBox="(\S+) (\S+) (\S+) (\S+)" width="(\S+)" height="(\S+)"/.exec(svg) ?? [];
    for (const stroke of [first, second]) {
      const bounds = strokeBounds(stroke);
      if (bounds === null) {
        throw new Error('Expected a visible stroke');
      }
      expect(Number(x)).toBeLessThanOrEqual(bounds.x - 4 + 0.001);
      expect(Number(y)).toBeLessThanOrEqual(bounds.y - 4 + 0.001);
      expect(Number(x) + Number(width)).toBeGreaterThanOrEqual(bounds.x + bounds.width + 3.999);
      expect(Number(y) + Number(height)).toBeGreaterThanOrEqual(bounds.y + bounds.height + 3.999);
    }
    expect(svg).toContain(`width="${width}" height="${height}"`);
  });

  it('uses the view box it is given', () => {
    const svg = strokesToSvg([penLine()], { viewBox: { x: 0, y: 0, width: 816, height: 1056 } });
    expect(svg).toContain('viewBox="0 0 816 1056" width="816" height="1056"');
  });

  it('writes an empty document for no strokes', () => {
    expect(strokesToSvg([])).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 0 0" width="0" height="0"></svg>',
    );
  });
});
