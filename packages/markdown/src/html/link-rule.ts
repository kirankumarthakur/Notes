import type { StateCore, Token } from 'markdown-it';
import { classifyLinkTarget } from './link-target';
import type { RenderState } from './render-state';
import { asRenderState } from './render-state';

/** What the link rule needs from the renderer's options. */
export interface LinkRuleOptions {
  readonly resolvePageLink: (pageId: string) => string | null;
  readonly allowRemoteImages: boolean;
}

/**
 * Builds the core rule that decides what every link and image may point at.
 *
 * A link keeps its destination only if it is a web or mail address, a place in the same
 * document, a page the app can resolve, or an asset; any other link becomes a
 * `<span class="broken-link">` around its text. An image is loaded only from an asset, from an
 * embedded raster image, or — if the user allowed it — from the web; any other image is recorded
 * as unavailable and rendered as its description.
 */
export function createLinkRule(options: LinkRuleOptions): (state: StateCore) => void {
  return (state) => {
    const renderState = asRenderState(state.env);
    for (const token of state.tokens) {
      const children = token.type === 'inline' ? (token.children ?? []) : [];
      children.forEach((child, index) => {
        if (child.type === 'link_open') {
          applyLinkPolicy(child, findLinkClose(children, index), options, renderState);
        } else if (child.type === 'image') {
          applyImagePolicy(child, options, renderState);
        }
      });
    }
  };
}

function applyLinkPolicy(
  open: Token,
  close: Token | null,
  options: LinkRuleOptions,
  state: RenderState,
): void {
  const breakLink = (): void => {
    open.tag = 'span';
    open.attrs = [['class', 'broken-link']];
    if (close !== null) close.tag = 'span';
  };
  const target = classifyLinkTarget(open.attrGet('href') ?? '');
  switch (target.kind) {
    case 'external':
      // A page opened from a note learns nothing about the notebook and cannot script it.
      if (target.isWeb) open.attrSet('rel', 'noopener noreferrer');
      return;
    case 'fragment':
      return;
    case 'page': {
      const href = options.resolvePageLink(target.pageId);
      if (href === null) return breakLink();
      open.attrSet('href', href);
      open.attrJoin('class', 'page-link');
      open.attrSet('data-page-id', target.pageId);
      return;
    }
    case 'asset':
      open.attrSet('href', '');
      state.assetReferences.push({
        assetHash: target.assetHash,
        resolve: (url) => (url === null ? breakLink() : open.attrSet('href', url)),
      });
      return;
    case 'embedded-image':
    case 'forbidden':
      return breakLink();
  }
}

function applyImagePolicy(image: Token, options: LinkRuleOptions, state: RenderState): void {
  const target = classifyLinkTarget(image.attrGet('src') ?? '');
  switch (target.kind) {
    case 'asset':
      image.attrSet('src', '');
      state.assetReferences.push({
        assetHash: target.assetHash,
        resolve: (url) => {
          if (url === null) state.unavailableImages.set(image, 'missing');
          else image.attrSet('src', url);
        },
      });
      return;
    case 'embedded-image':
      return;
    case 'external':
      if (target.isWeb && options.allowRemoteImages) {
        image.attrSet('referrerpolicy', 'no-referrer');
      } else {
        state.unavailableImages.set(image, target.isWeb ? 'remote' : 'invalid');
      }
      return;
    case 'page':
    case 'fragment':
    case 'forbidden':
      state.unavailableImages.set(image, 'invalid');
      return;
  }
}

/** Links do not nest, so the next closing token after an opening one is its own. */
function findLinkClose(children: readonly Token[], openIndex: number): Token | null {
  for (let index = openIndex + 1; index < children.length; index += 1) {
    const child = children[index];
    if (child?.type === 'link_close') return child;
  }
  return null;
}
