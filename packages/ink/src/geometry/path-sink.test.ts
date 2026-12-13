import { describe, expect, it } from 'vitest';
import type { PathSink } from './path-sink';
import { flattenPathCommands, isPointInFilledPath, RecordingPathSink } from './path-sink';
import { signedPolygonArea } from './polyline';

function drawSquare(sink: PathSink, x: number, y: number, size: number): void {
  sink.moveTo(x, y);
  sink.lineTo(x + size, y);
  sink.lineTo(x + size, y + size);
  sink.lineTo(x, y + size);
  sink.closePath();
}

describe('PathSink', () => {
  it('is satisfied by the platform path types as they are', () => {
    // Checked by the compiler: these lines fail to build if the interface drifts from the DOM.
    const acceptsPath: (path: Path2D) => PathSink = (path) => path;
    const acceptsContext: (context: CanvasRenderingContext2D) => PathSink = (context) => context;
    expect(typeof acceptsPath).toBe('function');
    expect(typeof acceptsContext).toBe('function');
  });
});

describe('RecordingPathSink', () => {
  it('records every call in order', () => {
    const sink = new RecordingPathSink();
    sink.moveTo(1, 2);
    sink.lineTo(3, 4);
    sink.arc(5, 6, 7, 0, Math.PI);
    sink.closePath();
    expect(sink.commands).toEqual([
      { type: 'moveTo', x: 1, y: 2 },
      { type: 'lineTo', x: 3, y: 4 },
      { type: 'arc', centerX: 5, centerY: 6, radius: 7, startAngle: 0, endAngle: Math.PI },
      { type: 'closePath' },
    ]);
  });
});

describe('flattenPathCommands', () => {
  it('makes one polygon per sub-path', () => {
    const sink = new RecordingPathSink();
    drawSquare(sink, 0, 0, 10);
    drawSquare(sink, 20, 0, 5);
    const polygons = flattenPathCommands(sink.commands);
    expect(polygons).toHaveLength(2);
    expect(polygons[0]).toHaveLength(4);
    expect(signedPolygonArea(polygons[1] ?? [])).toBe(25);
  });

  it('approximates an arc by chords, clockwise on screen, joined to the current point', () => {
    const sink = new RecordingPathSink();
    sink.moveTo(0, 0);
    sink.arc(0, 0, 10, 0, Math.PI / 2);
    sink.closePath();
    const [polygon] = flattenPathCommands(sink.commands, Math.PI / 180);
    expect(polygon?.[0]).toEqual({ x: 0, y: 0 });
    expect(polygon?.[1]).toEqual({ x: 10, y: 0 });
    const last = polygon?.[polygon.length - 1];
    expect(last?.x).toBeCloseTo(0, 9);
    expect(last?.y).toBeCloseTo(10, 9);
    // A quarter disc, traversed clockwise on screen.
    expect(signedPolygonArea(polygon ?? [])).toBeCloseTo((Math.PI * 100) / 4, 1);
  });

  it('flattens a full circle that starts a sub-path of its own', () => {
    const sink = new RecordingPathSink();
    sink.arc(5, 5, 2, 0, 2 * Math.PI);
    sink.closePath();
    sink.arc(50, 5, 2, 0, 2 * Math.PI);
    const polygons = flattenPathCommands(sink.commands);
    expect(polygons).toHaveLength(2);
    expect(signedPolygonArea(polygons[0] ?? [])).toBeCloseTo(Math.PI * 4, 1);
  });
});

describe('isPointInFilledPath', () => {
  it('fills the union of sub-paths that wind the same way', () => {
    const sink = new RecordingPathSink();
    drawSquare(sink, 0, 0, 10);
    drawSquare(sink, 5, 5, 10);
    const polygons = flattenPathCommands(sink.commands);
    expect(isPointInFilledPath({ x: 2, y: 2 }, polygons)).toBe(true);
    expect(isPointInFilledPath({ x: 7, y: 7 }, polygons)).toBe(true);
    expect(isPointInFilledPath({ x: 13, y: 13 }, polygons)).toBe(true);
    expect(isPointInFilledPath({ x: 13, y: 2 }, polygons)).toBe(false);
  });

  it('leaves a hole where opposite windings cancel, as the non-zero rule does', () => {
    const sink = new RecordingPathSink();
    drawSquare(sink, 0, 0, 10);
    sink.moveTo(3, 3);
    sink.lineTo(3, 7);
    sink.lineTo(7, 7);
    sink.lineTo(7, 3);
    sink.closePath();
    const polygons = flattenPathCommands(sink.commands);
    expect(isPointInFilledPath({ x: 5, y: 5 }, polygons)).toBe(false);
    expect(isPointInFilledPath({ x: 1, y: 1 }, polygons)).toBe(true);
  });
});
