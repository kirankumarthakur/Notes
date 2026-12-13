import type { Point } from '@inkleaf/core';
import { windingNumber } from './intersection';

/**
 * The little of a path API that stroke shapes are built with. `Path2D` and
 * `CanvasRenderingContext2D` satisfy it as they are; an SVG path-data builder and
 * {@link RecordingPathSink} are other targets.
 *
 * Coordinates are in whatever space the caller builds in; y grows downwards.
 */
export interface PathSink {
  /** Starts a new sub-path at a point. */
  moveTo(x: number, y: number): void;
  /** Adds a straight line from the current point. */
  lineTo(x: number, y: number): void;
  /**
   * Adds a circular arc from `startAngle` to `endAngle` (radians, `endAngle ≥ startAngle`, at
   * most a full turn), travelling in the direction of increasing angle — clockwise on screen —
   * exactly as the canvas `arc` does by default. A straight line joins the current point to the
   * start of the arc.
   */
  arc(centerX: number, centerY: number, radius: number, startAngle: number, endAngle: number): void;
  /** Closes the current sub-path with a straight line back to its start. */
  closePath(): void;
}

/** One call made on a {@link PathSink}. */
export type PathCommand =
  | { readonly type: 'moveTo'; readonly x: number; readonly y: number }
  | { readonly type: 'lineTo'; readonly x: number; readonly y: number }
  | {
      readonly type: 'arc';
      readonly centerX: number;
      readonly centerY: number;
      readonly radius: number;
      readonly startAngle: number;
      readonly endAngle: number;
    }
  | { readonly type: 'closePath' };

/**
 * A {@link PathSink} that remembers what was drawn into it, so that geometry can be examined
 * without a canvas: in tests, and wherever a path is needed as data.
 */
export class RecordingPathSink implements PathSink {
  private readonly recorded: PathCommand[] = [];

  /** Every call so far, in order. */
  get commands(): readonly PathCommand[] {
    return this.recorded;
  }

  moveTo(x: number, y: number): void {
    this.recorded.push({ type: 'moveTo', x, y });
  }

  lineTo(x: number, y: number): void {
    this.recorded.push({ type: 'lineTo', x, y });
  }

  arc(
    centerX: number,
    centerY: number,
    radius: number,
    startAngle: number,
    endAngle: number,
  ): void {
    this.recorded.push({ type: 'arc', centerX, centerY, radius, startAngle, endAngle });
  }

  closePath(): void {
    this.recorded.push({ type: 'closePath' });
  }
}

/**
 * Turns recorded path commands into polygons, one per sub-path, approximating each arc by
 * chords that each span at most `maxStepRadians`. Every sub-path is treated as closed, as
 * filling does.
 */
export function flattenPathCommands(
  commands: readonly PathCommand[],
  maxStepRadians = Math.PI / 48,
): Point[][] {
  const polygons: Point[][] = [];
  let current: Point[] | null = null;
  const openSubPath = (): Point[] => {
    if (current === null) {
      current = [];
      polygons.push(current);
    }
    return current;
  };
  for (const command of commands) {
    switch (command.type) {
      case 'moveTo':
        current = null;
        openSubPath().push({ x: command.x, y: command.y });
        break;
      case 'lineTo':
        openSubPath().push({ x: command.x, y: command.y });
        break;
      case 'arc': {
        const sweep = Math.min(2 * Math.PI, Math.max(0, command.endAngle - command.startAngle));
        const stepCount = Math.max(1, Math.ceil(sweep / maxStepRadians));
        const polygon = openSubPath();
        for (let step = 0; step <= stepCount; step += 1) {
          const angle = command.startAngle + (sweep * step) / stepCount;
          polygon.push({
            x: command.centerX + command.radius * Math.cos(angle),
            y: command.centerY + command.radius * Math.sin(angle),
          });
        }
        break;
      }
      case 'closePath':
        current = null;
        break;
    }
  }
  return polygons;
}

/**
 * True when filling the polygons as one path with the non-zero rule would paint `point`. The
 * polygons are the sub-paths of one path, as {@link flattenPathCommands} returns them.
 */
export function isPointInFilledPath(
  point: Point,
  polygons: readonly (readonly Point[])[],
): boolean {
  let winding = 0;
  for (const polygon of polygons) {
    winding += windingNumber(point, polygon);
  }
  return winding !== 0;
}
