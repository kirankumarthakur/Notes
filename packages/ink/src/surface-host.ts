import type { ElementId, Point, Rect } from '@inkleaf/core';

/** What lies under a pointer, as far as routing it is concerned. */
export type SurfaceTargetKind =
  /** A text block's content: carets, selections and typing belong to the editor. */
  | 'text-block'
  /** A control inside the page that must receive clicks: a link, a checkbox, an image handle. */
  | 'interactive'
  /** Anything else on the page surface. */
  | 'paper';

/**
 * What the ink engine needs from whoever owns the page's DOM. The app's page view implements
 * it; tests use a fake. It is the only way the engine learns about anything that is not ink.
 */
export interface SurfaceHost {
  /** Classifies the DOM target of a pointer event that landed on the surface. */
  targetKindAt(event: PointerEvent): SurfaceTargetKind;

  /**
   * Current page-space bounds of a text block or image, or `null` if it is not laid out yet.
   * Text-block heights are layout results only the host knows.
   */
  elementBounds(id: ElementId): Rect | null;

  /**
   * The user tapped empty paper with the text tool: the host should create a text block there
   * and focus it.
   */
  onPaperTap(pagePoint: Point): void;
}
