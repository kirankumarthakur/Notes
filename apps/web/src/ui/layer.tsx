import { createContext, useContext, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { classNames } from './class-names';
import './layer.css';

export type LayerKind = 'popover' | 'dialog' | 'toast' | 'tooltip';

/** The DOM element of the layer a component is rendered in, or null at the top of the app. */
const ParentLayerContext = createContext<HTMLElement | null>(null);

export interface LayerProps {
  /** Decides the stacking order among layers at the same level (the --layer-* tokens). */
  readonly kind: LayerKind;
  readonly children: ReactNode;
}

/**
 * Renders an overlay outside the normal flow: in a portal on `document.body`, or — when the
 * overlay is opened from inside another one — inside that parent's layer element.
 *
 * Nesting in the DOM is what makes overlays compose: a menu opened from a dialog paints above the
 * dialog whatever the two z-index tokens say, and "is this press inside me?" is a plain
 * `contains()` on the layer element (`element.closest('.layer')`), which includes everything
 * opened from it.
 */
export function Layer({ kind, children }: LayerProps) {
  const parentElement = useContext(ParentLayerContext);
  const [element, setElement] = useState<HTMLElement | null>(null);
  return createPortal(
    <div ref={setElement} className={classNames('layer', `layer-${kind}`)}>
      <ParentLayerContext value={element}>{children}</ParentLayerContext>
    </div>,
    parentElement ?? document.body,
  );
}

/** The layer element that contains `element`, if it is inside an overlay. */
export function closestLayerElement(element: Element): HTMLElement | null {
  return element.closest<HTMLElement>('.layer');
}
