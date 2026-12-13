import { describe, expect, it } from 'vitest';
import { classifyLinkTarget } from './link-target';

const HASH = 'a'.repeat(64);

describe('classifyLinkTarget', () => {
  it('recognises web and mail addresses', () => {
    expect(classifyLinkTarget('https://example.org/a?b=c#d')).toEqual({
      kind: 'external',
      url: 'https://example.org/a?b=c#d',
      isWeb: true,
    });
    expect(classifyLinkTarget('HTTP://example.org')).toMatchObject({ kind: 'external' });
    expect(classifyLinkTarget('mailto:someone@example.org')).toEqual({
      kind: 'external',
      url: 'mailto:someone@example.org',
      isWeb: false,
    });
  });

  it('recognises page links, asset references and fragments', () => {
    expect(classifyLinkTarget('inkleaf:page/0123456789abcdef')).toEqual({
      kind: 'page',
      pageId: '0123456789abcdef',
    });
    expect(classifyLinkTarget(`asset:${HASH}`)).toEqual({ kind: 'asset', assetHash: HASH });
    expect(classifyLinkTarget(`ASSET:${HASH.toUpperCase()}`)).toEqual({
      kind: 'asset',
      assetHash: HASH,
    });
    expect(classifyLinkTarget('#section')).toEqual({ kind: 'fragment', url: '#section' });
  });

  it('recognises embedded raster images only', () => {
    expect(classifyLinkTarget('data:image/png;base64,iVBORw0KGgo=')).toMatchObject({
      kind: 'embedded-image',
    });
    expect(classifyLinkTarget('data:image/svg+xml;base64,PHN2Zz4=')).toEqual({ kind: 'forbidden' });
    expect(classifyLinkTarget('data:image/png,raw')).toEqual({ kind: 'forbidden' });
    expect(classifyLinkTarget('data:text/html;base64,PHNjcmlwdD4=')).toEqual({ kind: 'forbidden' });
  });

  it('forbids everything else', () => {
    const forbidden = [
      '',
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      ' javascript:alert(1)',
      'java\tscript:alert(1)',
      'java\nscript:alert(1)',
      '\u0001javascript:alert(1)',
      'javascript\u0085:alert(1)',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      'blob:https://example.org/uuid',
      'ftp://example.org/file',
      '//example.org/scheme-relative',
      '/absolute/path',
      'relative/path',
      '../up',
      '?query',
      'http:example.org',
      'https:/example.org',
      'https://',
      'inkleaf:page/',
      'inkleaf:page/../../x',
      'inkleaf:settings',
      'inkleaf:page/abc def',
      'asset:1234',
      `asset:${HASH}/../x`,
      `asset:${HASH}?x`,
      'https://example.org/a b',
    ];
    for (const url of forbidden) {
      expect(classifyLinkTarget(url), JSON.stringify(url)).toEqual({ kind: 'forbidden' });
    }
  });
});
