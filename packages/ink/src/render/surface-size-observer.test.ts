import { describe, expect, it } from 'vitest';
import type { SurfaceSize } from './canvas-surface';
import type { ObservedResize, SizeObserver, SurfaceSizeEnvironment } from './surface-size-observer';
import { observeSurfaceSize, surfaceSizeFromObservation } from './surface-size-observer';

/** A browser as far as sizing is concerned, driven by the test. */
class FakeEnvironment implements SurfaceSizeEnvironment {
  ratio = 2;
  readonly observedBoxes: (ResizeObserverBoxOptions | undefined)[] = [];
  readonly queries: string[] = [];
  isDisconnected = false;
  private callback: ((entries: readonly ObservedResize[]) => void) | null = null;
  private ratioListeners = new Set<() => void>();

  constructor(private readonly supportsDevicePixelBox: boolean) {}

  get ratioListenerCount(): number {
    return this.ratioListeners.size;
  }

  createResizeObserver(callback: (entries: readonly ObservedResize[]) => void): SizeObserver {
    this.callback = callback;
    return {
      observe: (_target, options) => {
        if (options?.box === 'device-pixel-content-box' && !this.supportsDevicePixelBox) {
          throw new TypeError('The provided value is not a valid enum value');
        }
        this.observedBoxes.push(options?.box);
      },
      disconnect: () => {
        this.isDisconnected = true;
      },
    };
  }

  devicePixelRatio(): number {
    return this.ratio;
  }

  matchMedia(query: string) {
    this.queries.push(query);
    const listeners = this.ratioListeners;
    return {
      addEventListener: (_type: 'change', listener: () => void) => listeners.add(listener),
      removeEventListener: (_type: 'change', listener: () => void) => listeners.delete(listener),
    };
  }

  resize(...entries: ObservedResize[]): void {
    this.callback?.(entries);
  }

  changeRatio(ratio: number): void {
    this.ratio = ratio;
    [...this.ratioListeners].forEach((listener) => listener());
  }
}

const ELEMENT = {} as Element;

function contentBox(width: number, height: number): ObservedResize {
  return {
    contentRect: { width, height },
    contentBoxSize: [{ inlineSize: width, blockSize: height }],
  };
}

describe('surfaceSizeFromObservation', () => {
  it('takes device pixels from the browser when it reports them', () => {
    const observation: ObservedResize = {
      ...contentBox(333.3, 200.2),
      devicePixelContentBoxSize: [{ inlineSize: 500, blockSize: 301 }],
    };
    // round(333.3 × 1.5) would also be 500, but round(200.2 × 1.5) is 300: the browser knows.
    expect(surfaceSizeFromObservation(observation, 1.5)).toEqual({
      cssWidth: 333.3,
      cssHeight: 200.2,
      deviceWidth: 500,
      deviceHeight: 301,
    });
  });

  it('falls back to CSS size times the ratio', () => {
    expect(surfaceSizeFromObservation(contentBox(400, 300), 2)).toEqual({
      cssWidth: 400,
      cssHeight: 300,
      deviceWidth: 800,
      deviceHeight: 600,
    });
  });

  it('falls back to the content rectangle in browsers without box sizes', () => {
    expect(surfaceSizeFromObservation({ contentRect: { width: 120, height: 80 } }, 1)).toEqual({
      cssWidth: 120,
      cssHeight: 80,
      deviceWidth: 120,
      deviceHeight: 80,
    });
  });
});

describe('observeSurfaceSize', () => {
  it('observes the device-pixel content box where the browser has it', () => {
    const environment = new FakeEnvironment(true);
    const sizes: SurfaceSize[] = [];
    observeSurfaceSize(ELEMENT, (size) => sizes.push(size), environment);
    expect(environment.observedBoxes).toEqual(['device-pixel-content-box']);
    expect(environment.queries).toEqual([]);

    environment.resize({
      ...contentBox(400, 300),
      devicePixelContentBoxSize: [{ inlineSize: 801, blockSize: 600 }],
    });
    expect(sizes).toEqual([{ cssWidth: 400, cssHeight: 300, deviceWidth: 801, deviceHeight: 600 }]);
  });

  it('falls back to the content box and watches the device pixel ratio', () => {
    const environment = new FakeEnvironment(false);
    const sizes: SurfaceSize[] = [];
    observeSurfaceSize(ELEMENT, (size) => sizes.push(size), environment);
    expect(environment.observedBoxes).toEqual(['content-box']);
    expect(environment.queries).toEqual(['(resolution: 2dppx)']);

    environment.resize(contentBox(400, 300));
    environment.changeRatio(1.5);
    environment.changeRatio(3);

    expect(sizes.map((size) => [size.deviceWidth, size.deviceHeight])).toEqual([
      [800, 600],
      [600, 450],
      [1_200, 900],
    ]);
    // Each change re-arms a query for the new ratio and drops the old listener.
    expect(environment.queries).toEqual([
      '(resolution: 2dppx)',
      '(resolution: 1.5dppx)',
      '(resolution: 3dppx)',
    ]);
    expect(environment.ratioListenerCount).toBe(1);
  });

  it('reports the latest of several entries and nothing when the size is unchanged', () => {
    const environment = new FakeEnvironment(false);
    const sizes: SurfaceSize[] = [];
    observeSurfaceSize(ELEMENT, (size) => sizes.push(size), environment);
    environment.resize(contentBox(100, 100), contentBox(200, 100));
    environment.resize(contentBox(200, 100));
    environment.resize();
    expect(sizes).toEqual([{ cssWidth: 200, cssHeight: 100, deviceWidth: 400, deviceHeight: 200 }]);
  });

  it('stops observing and watching when unsubscribed', () => {
    const environment = new FakeEnvironment(false);
    const sizes: SurfaceSize[] = [];
    const stop = observeSurfaceSize(ELEMENT, (size) => sizes.push(size), environment);
    environment.resize(contentBox(100, 100));
    stop();
    expect(environment.isDisconnected).toBe(true);
    expect(environment.ratioListenerCount).toBe(0);
    environment.changeRatio(3);
    expect(sizes).toHaveLength(1);
  });
});
