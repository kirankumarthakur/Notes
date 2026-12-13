import type { Unsubscribe } from '@inkleaf/core';
import type { SurfaceSize } from './canvas-surface';
import { surfaceSizeFromCss } from './canvas-surface';

/** One box size of a resize observation, as `ResizeObserverSize` has it. */
export interface ObservedBoxSize {
  readonly inlineSize: number;
  readonly blockSize: number;
}

/** The part of a `ResizeObserverEntry` that sizing reads. */
export interface ObservedResize {
  readonly contentRect: { readonly width: number; readonly height: number };
  readonly contentBoxSize?: readonly ObservedBoxSize[];
  /** Present only where the browser supports `device-pixel-content-box`. */
  readonly devicePixelContentBoxSize?: readonly ObservedBoxSize[];
}

/** The part of a `ResizeObserver` that sizing uses. */
export interface SizeObserver {
  observe(target: Element, options?: { box?: ResizeObserverBoxOptions }): void;
  disconnect(): void;
}

/** The part of a `MediaQueryList` used to notice a change of device pixel ratio. */
export interface ResolutionQuery {
  addEventListener(type: 'change', listener: () => void): void;
  removeEventListener(type: 'change', listener: () => void): void;
}

/**
 * What {@link observeSurfaceSize} needs from the browser. Passed in so that the engine reaches
 * for no globals of its own and tests can stand in for the browser.
 */
export interface SurfaceSizeEnvironment {
  createResizeObserver(callback: (entries: readonly ObservedResize[]) => void): SizeObserver;
  /** The current `window.devicePixelRatio`. */
  devicePixelRatio(): number;
  /** `window.matchMedia`. */
  matchMedia(query: string): ResolutionQuery;
}

/** The environment of the window an element lives in. */
export function browserSurfaceSizeEnvironment(view: Window): SurfaceSizeEnvironment {
  return {
    createResizeObserver: (callback) => new ResizeObserver((entries) => callback(entries)),
    devicePixelRatio: () => view.devicePixelRatio,
    matchMedia: (query) => view.matchMedia(query),
  };
}

/**
 * The surface size one resize observation reports. The device-pixel size is the browser's own
 * where it gives one — exact at any display scaling — and `round(css × devicePixelRatio)`
 * otherwise.
 */
export function surfaceSizeFromObservation(
  observation: ObservedResize,
  devicePixelRatio: number,
): SurfaceSize {
  const contentBox = observation.contentBoxSize?.[0];
  // The surface is laid out horizontally, so the inline axis is its width.
  const cssWidth = contentBox?.inlineSize ?? observation.contentRect.width;
  const cssHeight = contentBox?.blockSize ?? observation.contentRect.height;
  const deviceBox = observation.devicePixelContentBoxSize?.[0];
  if (deviceBox === undefined) {
    return surfaceSizeFromCss(cssWidth, cssHeight, devicePixelRatio);
  }
  return {
    cssWidth,
    cssHeight,
    deviceWidth: Math.max(0, Math.round(deviceBox.inlineSize)),
    deviceHeight: Math.max(0, Math.round(deviceBox.blockSize)),
  };
}

/**
 * Reports the size of the page surface, now and whenever it changes — including when only the
 * device pixel ratio does (browser zoom, a move to another display).
 *
 * It observes the element's `device-pixel-content-box` where the browser can, which gives the
 * exact number of device pixels the element covers. Elsewhere it observes the content box,
 * multiplies by `devicePixelRatio`, and watches a resolution media query for ratio changes.
 *
 * @returns a function that stops observing.
 */
export function observeSurfaceSize(
  element: Element,
  listener: (size: SurfaceSize) => void,
  environment: SurfaceSizeEnvironment,
): Unsubscribe {
  let lastObservation: ObservedResize | null = null;
  let lastSize: SurfaceSize | null = null;
  const report = (): void => {
    if (lastObservation === null) {
      return;
    }
    const size = surfaceSizeFromObservation(lastObservation, environment.devicePixelRatio());
    if (
      lastSize !== null &&
      lastSize.cssWidth === size.cssWidth &&
      lastSize.cssHeight === size.cssHeight &&
      lastSize.deviceWidth === size.deviceWidth &&
      lastSize.deviceHeight === size.deviceHeight
    ) {
      return;
    }
    lastSize = size;
    listener(size);
  };

  const observer = environment.createResizeObserver((entries) => {
    const latest = entries[entries.length - 1];
    if (latest !== undefined) {
      lastObservation = latest;
      report();
    }
  });

  let stopWatchingRatio: (() => void) | null = null;
  try {
    observer.observe(element, { box: 'device-pixel-content-box' });
  } catch {
    // A browser without the box rejects the option. The content box says nothing when only
    // the ratio changes, so that is watched separately; a resolution query matches one exact
    // ratio and has to be set up again after each change.
    observer.observe(element, { box: 'content-box' });
    const watchRatio = (): void => {
      const query = environment.matchMedia(`(resolution: ${environment.devicePixelRatio()}dppx)`);
      const onRatioChange = (): void => {
        query.removeEventListener('change', onRatioChange);
        watchRatio();
        report();
      };
      query.addEventListener('change', onRatioChange);
      stopWatchingRatio = () => {
        query.removeEventListener('change', onRatioChange);
      };
    };
    watchRatio();
  }

  return () => {
    observer.disconnect();
    stopWatchingRatio?.();
    stopWatchingRatio = null;
  };
}
