import type { NotebookIndex, PageDocument, PageElement } from '@inkleaf/core';

/*
 * Canonical text forms of what a document shows, for comparing documents held by different
 * replicas. Two documents with equal digests are indistinguishable to a user.
 */

/** Everything the notebook index exposes: settings, the repaired tree with trash, tombstones. */
export function digestNotebookIndex(index: NotebookIndex): string {
  return JSON.stringify({
    settings: index.getSettings(),
    tree: index.getTree(),
    deletedPageIds: [...index.listDeletedPageIds()].sort(),
  });
}

/** Everything a page exposes: paper, and every element in paint order with all its properties. */
export function digestPageDocument(page: PageDocument): string {
  return JSON.stringify({
    paper: page.getPaper(),
    elements: page.listElements().map((element) => describeElement(page, element)),
  });
}

function describeElement(page: PageDocument, element: PageElement): unknown {
  if (element.kind === 'text') {
    return { ...element, markdown: page.getTextBlockMarkdown(element.id) };
  }
  if (element.kind === 'stroke') {
    const { samples } = element;
    return {
      ...element,
      samples: {
        count: samples.count,
        positions: Array.from(samples.positions),
        pressures: samples.pressures === null ? null : Array.from(samples.pressures),
        timesMs: samples.timesMs === null ? null : Array.from(samples.timesMs),
        tiltsDegrees: samples.tiltsDegrees === null ? null : Array.from(samples.tiltsDegrees),
      },
    };
  }
  return element;
}
