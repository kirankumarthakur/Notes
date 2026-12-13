import type { Point, StrokeSamples } from '@inkleaf/core';
import { strokeSamplesFromPoints } from '@inkleaf/core';
import { describe, expect, it } from 'vitest';
import type { SeededRandom } from '../testing/seeded-random';
import { createSeededRandom } from '../testing/seeded-random';
import type { RecognizedShape } from './shape-recognizer';
import { recognizeShape } from './shape-recognizer';

type ShapeOf<Kind extends RecognizedShape['kind']> = Extract<RecognizedShape, { kind: Kind }>;

function toSamples(points: readonly Point[]): StrokeSamples {
  return strokeSamplesFromPoints(points.map((point) => ({ x: point.x, y: point.y })));
}

/** A polyline through `vertices` sampled every `step` units, as a pen would report it. */
function trace(vertices: readonly Point[], step = 1.5): Point[] {
  const points: Point[] = [];
  let previous = vertices[0];
  for (const vertex of vertices) {
    if (previous === undefined) {
      break;
    }
    const length = Math.hypot(vertex.x - previous.x, vertex.y - previous.y);
    const count = Math.max(1, Math.round(length / step));
    for (let index = points.length === 0 ? 0 : 1; index <= count; index += 1) {
      points.push({
        x: previous.x + ((vertex.x - previous.x) * index) / count,
        y: previous.y + ((vertex.y - previous.y) * index) / count,
      });
    }
    previous = vertex;
  }
  return points;
}

function curve(at: (parameter: number) => Point, from: number, to: number, count: number): Point[] {
  return Array.from({ length: count + 1 }, (_, index) => at(from + ((to - from) * index) / count));
}

function rotate(points: readonly Point[], angleRadians: number, center: Point): Point[] {
  const cos = Math.cos(angleRadians);
  const sin = Math.sin(angleRadians);
  return points.map((point) => ({
    x: center.x + (point.x - center.x) * cos - (point.y - center.y) * sin,
    y: center.y + (point.x - center.x) * sin + (point.y - center.y) * cos,
  }));
}

/** Hand tremor: smooth wobble plus a little independent noise on every sample. */
function jitter(points: readonly Point[], amplitude: number, random: SeededRandom): Point[] {
  const phaseX = random.between(0, 2 * Math.PI);
  const phaseY = random.between(0, 2 * Math.PI);
  const frequency = random.between(0.04, 0.09);
  return points.map((point, index) => ({
    x: point.x + amplitude * Math.sin(index * frequency + phaseX) + random.gaussian(amplitude / 4),
    y: point.y + amplitude * Math.cos(index * frequency + phaseY) + random.gaussian(amplitude / 4),
  }));
}

/** The knot of samples a pen held still for half a second leaves at the end of a stroke. */
function withHold(points: readonly Point[], random: SeededRandom): Point[] {
  const last = points[points.length - 1] ?? { x: 0, y: 0 };
  const knot = Array.from({ length: 30 }, () => ({
    x: last.x + random.gaussian(0.5),
    y: last.y + random.gaussian(0.5),
  }));
  return [...points, ...knot];
}

function rectangleVertices(center: Point, width: number, height: number): Point[] {
  const left = center.x - width / 2;
  const top = center.y - height / 2;
  return [
    { x: left, y: top },
    { x: left + width, y: top },
    { x: left + width, y: top + height },
    { x: left, y: top + height },
    { x: left, y: top },
  ];
}

function ellipsePoints(
  center: Point,
  radiusX: number,
  radiusY: number,
  fromTurns = 0,
  toTurns = 1,
): Point[] {
  return curve(
    (parameter) => ({
      x: center.x + radiusX * Math.cos(2 * Math.PI * parameter),
      y: center.y + radiusY * Math.sin(2 * Math.PI * parameter),
    }),
    fromTurns,
    toTurns,
    Math.ceil((Math.abs(toTurns - fromTurns) * 2 * Math.PI * Math.max(radiusX, radiusY)) / 1.5),
  );
}

function arrowPoints(
  start: Point,
  tip: Point,
  barbLength: number,
  style: 'through-tip' | 'across',
): Point[] {
  const length = Math.hypot(tip.x - start.x, tip.y - start.y);
  const backX = (start.x - tip.x) / length;
  const backY = (start.y - tip.y) / length;
  const barb = (angleRadians: number): Point => ({
    x: tip.x + barbLength * (backX * Math.cos(angleRadians) - backY * Math.sin(angleRadians)),
    y: tip.y + barbLength * (backX * Math.sin(angleRadians) + backY * Math.cos(angleRadians)),
  });
  const first = barb(0.5);
  const second = barb(-0.5);
  return trace(
    style === 'through-tip' ? [start, tip, first, tip, second] : [start, tip, first, second],
  );
}

function expectShape<Kind extends RecognizedShape['kind']>(
  shape: RecognizedShape | null,
  kind: Kind,
): ShapeOf<Kind> {
  expect(shape?.kind).toBe(kind);
  return shape as ShapeOf<Kind>;
}

function expectNear(actual: Point, expected: Point, tolerance: number): void {
  expect(Math.hypot(actual.x - expected.x, actual.y - expected.y)).toBeLessThan(tolerance);
}

const CENTER: Point = { x: 300, y: 200 };

describe('recognizeShape: lines and arrows', () => {
  it('recognises a straight line and keeps its ends', () => {
    const shape = expectShape(
      recognizeShape(
        toSamples(
          trace([
            { x: 10, y: 20 },
            { x: 210, y: 120 },
          ]),
        ),
      ),
      'line',
    );
    expect(shape.start).toEqual({ x: 10, y: 20 });
    expect(shape.end).toEqual({ x: 210, y: 120 });
  });

  it('recognises jittered lines in every direction, with the pen held still at the end', () => {
    const random = createSeededRandom(61);
    for (let round = 0; round < 60; round += 1) {
      const angleRadians = random.between(0, 2 * Math.PI);
      const length = random.between(40, 400);
      const end = {
        x: CENTER.x + length * Math.cos(angleRadians),
        y: CENTER.y + length * Math.sin(angleRadians),
      };
      const drawn = withHold(jitter(trace([CENTER, end]), length * 0.008, random), random);
      const shape = expectShape(recognizeShape(toSamples(drawn)), 'line');
      expectNear(shape.start, CENTER, length * 0.03);
      expectNear(shape.end, end, length * 0.03);
    }
  });

  it('allows a deviation under 4 % of the length and refuses a bow beyond it', () => {
    const bowed = (sag: number): StrokeSamples =>
      toSamples(
        curve(
          (parameter) => ({ x: 200 * parameter, y: sag * Math.sin(Math.PI * parameter) }),
          0,
          1,
          140,
        ),
      );
    expect(recognizeShape(bowed(6))?.kind).toBe('line');
    expect(recognizeShape(bowed(10))).toBeNull();
  });

  it('recognises an arrow whose head is drawn back through the tip, or straight across', () => {
    for (const style of ['through-tip', 'across'] as const) {
      const start = { x: 50, y: 300 };
      const tip = { x: 250, y: 220 };
      const shape = expectShape(
        recognizeShape(toSamples(arrowPoints(start, tip, 40, style))),
        'arrow',
      );
      expectNear(shape.start, start, 1);
      expectNear(shape.end, tip, 3);
      expect(shape.headLength).toBeGreaterThan(30);
      expect(shape.headLength).toBeLessThan(50);
    }
  });

  it('recognises jittered arrows in every direction', () => {
    const random = createSeededRandom(62);
    for (let round = 0; round < 60; round += 1) {
      const angleRadians = random.between(0, 2 * Math.PI);
      const length = random.between(60, 400);
      const tip = {
        x: CENTER.x + length * Math.cos(angleRadians),
        y: CENTER.y + length * Math.sin(angleRadians),
      };
      const style = random.chance(0.5) ? 'through-tip' : 'across';
      const clean = arrowPoints(CENTER, tip, length * random.between(0.15, 0.3), style);
      const drawn = withHold(jitter(clean, length * 0.006, random), random);
      const shape = expectShape(recognizeShape(toSamples(drawn)), 'arrow');
      expectNear(shape.end, tip, length * 0.05);
    }
  });

  it('does not take a line with a hook, or with a one-sided barb, for an arrow', () => {
    const hook = trace([
      { x: 0, y: 0 },
      { x: 200, y: 0 },
      { x: 170, y: 25 },
    ]);
    expect(recognizeShape(toSamples(hook))).toBeNull();
    const flag = trace([
      { x: 0, y: 0 },
      { x: 200, y: 0 },
      { x: 160, y: -30 },
      { x: 200, y: 0 },
      { x: 165, y: -12 },
    ]);
    expect(recognizeShape(toSamples(flag))).toBeNull();
  });
});

describe('recognizeShape: closed shapes', () => {
  it('recognises an axis-aligned rectangle', () => {
    const drawn = trace(rectangleVertices(CENTER, 180, 90));
    const shape = expectShape(recognizeShape(toSamples(drawn)), 'rectangle');
    expectNear(shape.center, CENTER, 1.5);
    expect(shape.width).toBeCloseTo(180, 0);
    expect(shape.height).toBeCloseTo(90, 0);
    expect(shape.angleRadians).toBe(0);
  });

  it('makes a rectangle within 8° of upright exactly axis-aligned; keeps a larger tilt', () => {
    const slight = rotate(trace(rectangleVertices(CENTER, 180, 90)), (6 * Math.PI) / 180, CENTER);
    expect(expectShape(recognizeShape(toSamples(slight)), 'rectangle').angleRadians).toBe(0);

    const tilted = rotate(trace(rectangleVertices(CENTER, 180, 90)), (25 * Math.PI) / 180, CENTER);
    const shape = expectShape(recognizeShape(toSamples(tilted)), 'rectangle');
    expect(shape.angleRadians).toBeCloseTo((25 * Math.PI) / 180, 2);
    expect(shape.width).toBeCloseTo(180, 0);
    expect(shape.height).toBeCloseTo(90, 0);
  });

  it('recognises jittered rectangles of many sizes, tilts and starting corners', () => {
    const random = createSeededRandom(63);
    for (let round = 0; round < 80; round += 1) {
      const width = random.between(40, 400);
      const height = width * random.between(0.35, 1);
      const angleRadians = random.between(-Math.PI, Math.PI);
      const vertices = rectangleVertices(CENTER, width, height).slice(0, 4);
      const startCorner = random.integer(4);
      const order = random.chance(0.5) ? vertices : [...vertices].reverse();
      const loop = Array.from(
        { length: 5 },
        (_, index) => order[(startCorner + index) % 4] ?? CENTER,
      );
      const drawn = withHold(
        jitter(rotate(trace(loop), angleRadians, CENTER), height * 0.012, random),
        random,
      );
      const shape = expectShape(recognizeShape(toSamples(drawn)), 'rectangle');
      expectNear(shape.center, CENTER, height * 0.06);
      const longer = Math.max(shape.width, shape.height);
      const shorter = Math.min(shape.width, shape.height);
      expect(Math.abs(longer - width)).toBeLessThan(width * 0.06);
      expect(Math.abs(shorter - height)).toBeLessThan(height * 0.08);
    }
  });

  it('recognises a rectangle that overshoots its start or stops just short of it', () => {
    const vertices = rectangleVertices(CENTER, 160, 120);
    const overshot = trace([...vertices, { x: CENTER.x - 60, y: CENTER.y - 60 }]);
    expect(recognizeShape(toSamples(overshot))?.kind).toBe('rectangle');
    const short = trace([...vertices.slice(0, 4), { x: CENTER.x - 80, y: CENTER.y - 45 }]);
    expect(recognizeShape(toSamples(short))?.kind).toBe('rectangle');
  });

  it('recognises a circle and an upright ellipse', () => {
    const circle = expectShape(recognizeShape(toSamples(ellipsePoints(CENTER, 60, 60))), 'ellipse');
    expectNear(circle.center, CENTER, 1);
    expect(circle.radiusX).toBeCloseTo(60, 0);
    expect(circle.radiusY).toBeCloseTo(60, 0);
    expect(circle.angleRadians).toBe(0);

    const ellipse = expectShape(
      recognizeShape(toSamples(ellipsePoints(CENTER, 120, 50))),
      'ellipse',
    );
    expect(ellipse.radiusX).toBeCloseTo(120, 0);
    expect(ellipse.radiusY).toBeCloseTo(50, 0);
    expect(ellipse.angleRadians).toBe(0);
  });

  it('keeps the tilt of a tilted ellipse and drops a tilt under 8°', () => {
    const tilted = rotate(ellipsePoints(CENTER, 120, 50), (30 * Math.PI) / 180, CENTER);
    const shape = expectShape(recognizeShape(toSamples(tilted)), 'ellipse');
    expect(shape.angleRadians).toBeCloseTo((30 * Math.PI) / 180, 2);
    expect(shape.radiusX).toBeCloseTo(120, 0);
    expect(shape.radiusY).toBeCloseTo(50, 0);

    const slight = rotate(ellipsePoints(CENTER, 120, 50), (5 * Math.PI) / 180, CENTER);
    const snapped = expectShape(recognizeShape(toSamples(slight)), 'ellipse');
    expect(snapped.angleRadians).toBe(0);
    expect(snapped.radiusX).toBeCloseTo(120, 0);
  });

  it('recognises jittered ellipses of many sizes, tilts and directions', () => {
    const random = createSeededRandom(64);
    for (let round = 0; round < 80; round += 1) {
      const radiusX = random.between(20, 200);
      const radiusY = radiusX * random.between(0.4, 1);
      const startTurns = random.next();
      const clockwise = random.chance(0.5);
      const clean = ellipsePoints(
        CENTER,
        radiusX,
        radiusY,
        startTurns,
        startTurns + (clockwise ? 1 : -1) * random.between(0.97, 1.05),
      );
      const drawn = withHold(
        jitter(rotate(clean, random.between(-Math.PI, Math.PI), CENTER), radiusY * 0.02, random),
        random,
      );
      const shape = expectShape(recognizeShape(toSamples(drawn)), 'ellipse');
      expectNear(shape.center, CENTER, radiusY * 0.12);
      const larger = Math.max(shape.radiusX, shape.radiusY);
      const smaller = Math.min(shape.radiusX, shape.radiusY);
      expect(Math.abs(larger - radiusX)).toBeLessThan(radiusX * 0.08);
      expect(Math.abs(smaller - radiusY)).toBeLessThan(radiusY * 0.1);
    }
  });

  it('recognises a triangle and returns its corners', () => {
    const corners = [
      { x: 100, y: 300 },
      { x: 300, y: 300 },
      { x: 180, y: 120 },
    ];
    const drawn = trace([...corners, { x: 100, y: 300 }]);
    const shape = expectShape(recognizeShape(toSamples(drawn)), 'triangle');
    for (const corner of corners) {
      expect(
        Math.min(
          ...shape.corners.map((found) => Math.hypot(found.x - corner.x, found.y - corner.y)),
        ),
      ).toBeLessThan(3);
    }
  });

  it('recognises jittered triangles of many shapes', () => {
    const random = createSeededRandom(65);
    let recognised = 0;
    for (let round = 0; round < 80; round += 1) {
      const size = random.between(50, 300);
      // Corners spread around a circle, at least 80° apart: no sliver triangles.
      const firstAngle = random.between(0, 2 * Math.PI);
      const secondAngle = firstAngle + random.between(1.4, 2.4);
      const thirdAngle = secondAngle + random.between(1.4, 2.4);
      const corners = [firstAngle, secondAngle, thirdAngle].map((angle) => ({
        x: CENTER.x + size * Math.cos(angle),
        y: CENTER.y + size * Math.sin(angle),
      }));
      const first = corners[0] ?? CENTER;
      const drawn = withHold(jitter(trace([...corners, first]), size * 0.012, random), random);
      const shape = recognizeShape(toSamples(drawn));
      // Never anything but a triangle; and a miss must be rare.
      expect(shape === null || shape.kind === 'triangle').toBe(true);
      if (shape?.kind === 'triangle') {
        recognised += 1;
        for (const corner of corners) {
          expect(
            Math.min(
              ...shape.corners.map((found) => Math.hypot(found.x - corner.x, found.y - corner.y)),
            ),
          ).toBeLessThan(size * 0.12);
        }
      }
    }
    expect(recognised).toBeGreaterThanOrEqual(76);
  });
});

describe('recognizeShape: what must not snap', () => {
  const negatives: readonly (readonly [name: string, points: Point[]])[] = [
    ['a letter "o" that is too small', ellipsePoints({ x: 50, y: 50 }, 7, 8)],
    [
      'a short dash',
      trace([
        { x: 0, y: 0 },
        { x: 15, y: 2 },
      ]),
    ],
    ['a single point', [{ x: 5, y: 5 }]],
    ['an open curve: three quarters of a circle', ellipsePoints(CENTER, 80, 80, 0, 0.75)],
    [
      'an open curve: a circle that stops well short of closing',
      ellipsePoints(CENTER, 80, 80, 0, 0.86),
    ],
    ['an open curve: a shallow arc', ellipsePoints(CENTER, 150, 150, 0, 0.2)],
    [
      'an S curve',
      curve(
        (parameter) => ({ x: 100 + 60 * Math.sin(2 * Math.PI * parameter), y: 300 * parameter }),
        0,
        1,
        200,
      ),
    ],
    [
      'a wave',
      curve(
        (parameter) => ({ x: 400 * parameter, y: 100 + 30 * Math.sin(6 * Math.PI * parameter) }),
        0,
        1,
        300,
      ),
    ],
    [
      'a zigzag',
      trace([
        { x: 0, y: 0 },
        { x: 40, y: 80 },
        { x: 80, y: 0 },
        { x: 120, y: 80 },
        { x: 160, y: 0 },
      ]),
    ],
    [
      'an L',
      trace([
        { x: 0, y: 0 },
        { x: 0, y: 150 },
        { x: 100, y: 150 },
      ]),
    ],
    [
      'a V',
      trace([
        { x: 0, y: 0 },
        { x: 60, y: 150 },
        { x: 120, y: 0 },
      ]),
    ],
    [
      'a tick',
      trace([
        { x: 0, y: 60 },
        { x: 40, y: 100 },
        { x: 140, y: 0 },
      ]),
    ],
    [
      'a U: a rectangle with one side missing',
      trace(rectangleVertices(CENTER, 150, 100).slice(0, 4)),
    ],
    [
      'cursive loops',
      curve(
        (parameter) => ({
          x: 60 * parameter * 5 - 22 * Math.sin(2 * Math.PI * parameter * 5),
          y: 100 + 30 * Math.cos(2 * Math.PI * parameter * 5),
        }),
        0,
        1,
        400,
      ),
    ],
    [
      'a spiral',
      curve(
        (parameter) => ({
          x: 200 + (20 + 80 * parameter) * Math.cos(6 * Math.PI * parameter),
          y: 200 + (20 + 80 * parameter) * Math.sin(6 * Math.PI * parameter),
        }),
        0,
        1,
        400,
      ),
    ],
    ['a circle gone round twice', ellipsePoints(CENTER, 70, 70, 0, 2)],
    [
      'a figure of eight',
      curve(
        (parameter) => ({
          x: 200 + 60 * Math.sin(4 * Math.PI * parameter),
          y: 200 + 110 * Math.sin(2 * Math.PI * parameter),
        }),
        0,
        1,
        300,
      ),
    ],
    [
      'a line traced there and back',
      trace([
        { x: 0, y: 0 },
        { x: 200, y: 10 },
        { x: 0, y: 3 },
      ]),
    ],
    [
      'a pentagon',
      trace(
        Array.from({ length: 6 }, (_, index) => ({
          x: 200 + 90 * Math.cos((2 * Math.PI * index) / 5),
          y: 200 + 90 * Math.sin((2 * Math.PI * index) / 5),
        })),
      ),
    ],
    [
      'a hexagon',
      trace(
        Array.from({ length: 7 }, (_, index) => ({
          x: 200 + 90 * Math.cos((2 * Math.PI * index) / 6),
          y: 200 + 90 * Math.sin((2 * Math.PI * index) / 6),
        })),
      ),
    ],
    [
      'a rhombus far from right-angled',
      trace([
        { x: 0, y: 0 },
        { x: 150, y: 0 },
        { x: 230, y: 90 },
        { x: 80, y: 90 },
        { x: 0, y: 0 },
      ]),
    ],
    [
      'a trapezium',
      trace([
        { x: 60, y: 0 },
        { x: 140, y: 0 },
        { x: 200, y: 100 },
        { x: 0, y: 100 },
        { x: 60, y: 0 },
      ]),
    ],
    [
      'a D: a straight side closed by a bulge',
      [
        ...trace([
          { x: 0, y: 160 },
          { x: 0, y: 0 },
        ]),
        ...curve(
          (parameter) => ({
            x: 110 * Math.sin(Math.PI * parameter),
            y: 80 - 80 * Math.cos(Math.PI * parameter),
          }),
          0,
          1,
          120,
        ),
      ],
    ],
    [
      'a crescent',
      [
        ...curve(
          (parameter) => ({
            x: 100 * Math.cos(Math.PI * parameter),
            y: 100 * Math.sin(Math.PI * parameter),
          }),
          0,
          1,
          150,
        ),
        ...curve(
          (parameter) => ({
            x: -100 * Math.cos(Math.PI * parameter),
            y: 45 * Math.sin(Math.PI * parameter),
          }),
          0,
          1,
          120,
        ),
      ],
    ],
  ];

  it.each(negatives)('%s', (_name, points) => {
    expect(recognizeShape(toSamples(points))).toBeNull();
  });

  it('leaves handwriting-like scribbles alone, whatever their size', () => {
    const random = createSeededRandom(66);
    for (let round = 0; round < 300; round += 1) {
      // A word-like trace: loops and humps of varying height advancing along a baseline.
      const letterCount = 2 + random.integer(6);
      const scale = random.between(8, 60);
      const advance = random.between(0.5, 1.4);
      const loopiness = random.between(0.2, 1.1);
      const heights = Array.from({ length: letterCount + 1 }, () => random.between(0.4, 1.6));
      const slant = random.between(-0.4, 0.4);
      const points = curve(
        (parameter) => {
          const letter = parameter * letterCount;
          const phase = 2 * Math.PI * letter;
          const height = heights[Math.floor(letter)] ?? 1;
          const y = -scale * height * (0.5 - 0.5 * Math.cos(phase));
          return {
            x: scale * (advance * letter - loopiness * Math.sin(phase)) + slant * y,
            y: 200 + y,
          };
        },
        0,
        1,
        letterCount * 60,
      );
      const drawn = withHold(jitter(points, scale * 0.02, random), random);
      expect(recognizeShape(toSamples(drawn)), `scribble ${round}`).toBeNull();
    }
  });

  it('leaves aimless closed scribbles alone', () => {
    const random = createSeededRandom(67);
    for (let round = 0; round < 200; round += 1) {
      // A blob whose radius wanders: closed, but no shape anyone meant.
      const lobes = 3 + random.integer(4);
      const depth = random.between(0.3, 0.6);
      const phase = random.between(0, 2 * Math.PI);
      const radius = random.between(30, 150);
      const points = curve(
        (parameter) => {
          const angle = 2 * Math.PI * parameter;
          const reach = radius * (1 + depth * Math.sin(lobes * angle + phase));
          return { x: 300 + reach * Math.cos(angle), y: 300 + reach * Math.sin(angle) };
        },
        0,
        1,
        300,
      );
      expect(recognizeShape(toSamples(points)), `blob ${round}`).toBeNull();
    }
  });

  it('honours a custom minimum size', () => {
    const small = toSamples(ellipsePoints({ x: 50, y: 50 }, 9, 9));
    expect(recognizeShape(small)).toBeNull();
    expect(recognizeShape(small, { minimumSize: 10 })?.kind).toBe('ellipse');
    const large = toSamples(ellipsePoints(CENTER, 60, 60));
    expect(recognizeShape(large, { minimumSize: 200 })).toBeNull();
  });

  it('ignores samples that are not finite', () => {
    const samples = toSamples(
      trace([
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ]),
    );
    const positions = samples.positions.slice();
    positions[10] = Number.NaN;
    expect(recognizeShape({ ...samples, positions })?.kind).toBe('line');
  });
});
