/** What a link or image destination in Markdown refers to, as far as it may be followed. */
export type LinkTarget =
  /** A web or mail address: `http:`, `https:` or `mailto:`. */
  | { readonly kind: 'external'; readonly url: string; readonly isWeb: boolean }
  /** `inkleaf:page/<pageId>`, a page of the notebook. */
  | { readonly kind: 'page'; readonly pageId: string }
  /** `asset:<sha256>`, a file in the notebook's asset store. */
  | { readonly kind: 'asset'; readonly assetHash: string }
  /** `#…`, a place in the same document. */
  | { readonly kind: 'fragment'; readonly url: string }
  /** A raster image carried in the URL itself. Only meaningful as an image source. */
  | { readonly kind: 'embedded-image'; readonly url: string }
  /** Anything else. Never emitted as an `href` or `src`. */
  | { readonly kind: 'forbidden' };

const SCHEME = /^([a-z][a-z0-9+.-]*):/i;
const WEB_URL = /^https?:\/\/[^/]/i;
const PAGE_LINK = /^inkleaf:page\/([0-9a-z_-]{1,64})$/i;
const ASSET_LINK = /^asset:([0-9a-f]{64})$/i;
const EMBEDDED_IMAGE = /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/]+=*$/i;
/**
 * Classifies a link destination against an allow-list. Everything not explicitly recognised —
 * `javascript:`, `vbscript:`, `data:` other than a raster image, `file:`, relative paths,
 * scheme-relative `//host` URLs, anything with whitespace or control characters — is `forbidden`.
 */
export function classifyLinkTarget(url: string): LinkTarget {
  if (url === '' || hasUnsafeCharacter(url)) return { kind: 'forbidden' };
  if (url.startsWith('#')) return { kind: 'fragment', url };

  const scheme = SCHEME.exec(url)?.[1]?.toLowerCase();
  switch (scheme) {
    case 'http':
    case 'https':
      return WEB_URL.test(url) ? { kind: 'external', url, isWeb: true } : { kind: 'forbidden' };
    case 'mailto':
      return { kind: 'external', url, isWeb: false };
    case 'inkleaf': {
      const pageId = PAGE_LINK.exec(url)?.[1];
      return pageId === undefined ? { kind: 'forbidden' } : { kind: 'page', pageId };
    }
    case 'asset': {
      const assetHash = ASSET_LINK.exec(url)?.[1];
      return assetHash === undefined
        ? { kind: 'forbidden' }
        : { kind: 'asset', assetHash: assetHash.toLowerCase() };
    }
    case 'data':
      return EMBEDDED_IMAGE.test(url) ? { kind: 'embedded-image', url } : { kind: 'forbidden' };
    default:
      return { kind: 'forbidden' };
  }
}

/**
 * True if the URL holds a space or a C0/C1 control character. Browsers strip tabs and line breaks
 * from inside a URL and ignore control characters and spaces around it, which is how
 * `java\tscript:` gets past a scheme check. Nothing legitimate needs them.
 */
function hasUnsafeCharacter(url: string): boolean {
  for (let index = 0; index < url.length; index += 1) {
    const code = url.charCodeAt(index);
    if (code <= 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}
