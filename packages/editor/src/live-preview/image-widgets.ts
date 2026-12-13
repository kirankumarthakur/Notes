import type { EditorState, Range } from '@codemirror/state';
import { Decoration, WidgetType } from '@codemirror/view';
import type { EditorView } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import { isRevealed } from './preview-state';
import type { DocumentRange, LivePreviewConfig } from './preview-state';

const ASSET_SCHEME = 'asset:';

/** Why an image is not shown; mirrors the `data-reason` of the HTML export. */
export type ImageUnavailableReason = 'remote' | 'missing' | 'invalid';

/** Where an image reference points: a displayable URL, or the reason there is none. */
export type ImageSource =
  { readonly url: string } | { readonly url: null; readonly reason: ImageUnavailableReason };

/**
 * Resolves an image target. Only `asset:<hash>` references are shown: an editor never fetches
 * a remote image, which would tell a third party that the note was opened.
 */
export function resolveImageSource(
  target: string,
  resolveAssetUrl: (assetHash: string) => string | null,
): ImageSource {
  if (!target.toLowerCase().startsWith(ASSET_SCHEME)) {
    return { url: null, reason: target.includes(':') ? 'remote' : 'invalid' };
  }
  const assetHash = target.slice(ASSET_SCHEME.length);
  if (assetHash === '') return { url: null, reason: 'invalid' };
  const url = resolveAssetUrl(assetHash);
  return url === null ? { url: null, reason: 'missing' } : { url };
}

function unavailableReason(source: ImageSource): ImageUnavailableReason | null {
  return source.url === null ? source.reason : null;
}

/** A link or image destination without the angle brackets Markdown allows around it. */
export function linkDestination(text: string): string {
  return text.startsWith('<') && text.endsWith('>') ? text.slice(1, -1) : text;
}

const UNAVAILABLE_LABEL: Record<ImageUnavailableReason, string> = {
  remote: 'Remote image not loaded',
  missing: 'Image not available',
  invalid: 'Image reference not understood',
};

/** An image in the text, or a quiet note that it cannot be shown. */
export class ImageWidget extends WidgetType {
  constructor(
    readonly source: ImageSource,
    readonly alternativeText: string,
  ) {
    super();
  }

  override eq(other: ImageWidget): boolean {
    return (
      other.alternativeText === this.alternativeText &&
      other.source.url === this.source.url &&
      unavailableReason(other.source) === unavailableReason(this.source)
    );
  }

  override toDOM(view: EditorView): HTMLElement {
    const document = view.dom.ownerDocument;
    if (this.source.url === null) {
      const note = document.createElement('span');
      note.className = 'il-image-unavailable';
      note.dataset['reason'] = this.source.reason;
      note.textContent = this.alternativeText || UNAVAILABLE_LABEL[this.source.reason];
      note.title = UNAVAILABLE_LABEL[this.source.reason];
      return note;
    }
    const image = document.createElement('img');
    image.className = 'il-image';
    image.alt = this.alternativeText;
    image.draggable = false;
    // Its size is known only once it has loaded; the editor then measures again.
    image.addEventListener('load', () => view.requestMeasure());
    image.addEventListener('error', () => view.requestMeasure());
    image.src = this.source.url;
    return image;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

const IMAGE_SOURCE = Decoration.mark({ class: 'il-syntax il-image-source' });

/**
 * Decorations for `![alt](target)`: the image in place of the source, or — while the cursor is
 * in the reference — the source with the image after it.
 */
export function decorateImage(
  state: EditorState,
  node: SyntaxNode,
  config: LivePreviewConfig,
  reveal: readonly DocumentRange[] | null,
  decorations: Range<Decoration>[],
): void {
  const url = node.getChild('URL');
  if (url === null) return;
  const closingBracket = node.getChildren('LinkMark')[1];
  const alternativeText =
    closingBracket === undefined ? '' : state.sliceDoc(node.from + 2, closingBracket.from);
  const widget = new ImageWidget(
    resolveImageSource(linkDestination(state.sliceDoc(url.from, url.to)), config.resolveAssetUrl),
    alternativeText,
  );
  if (isRevealed(reveal, node.from, node.to)) {
    decorations.push(IMAGE_SOURCE.range(node.from, node.to));
    decorations.push(Decoration.widget({ widget, side: 1 }).range(node.to));
  } else {
    decorations.push(Decoration.replace({ widget }).range(node.from, node.to));
  }
}
