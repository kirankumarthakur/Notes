// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { findActiveContent } from '../testing/active-content';
import type { TypstRendering } from './typst-compiler';
import { typstResultToHtml, typstSvgDataUrl } from './typst-html';

const RENDERING: TypstRendering = {
  ok: true,
  svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 12"><path d="M0 0"/></svg>',
  widthEm: 1,
  heightEm: 0.75,
  baselineEm: 0.5,
};

function parseOnly(html: string): Element {
  const body = new DOMParser().parseFromString(html, 'text/html').body;
  expect(body.children).toHaveLength(1);
  return body.children[0] as Element;
}

describe('typstResultToHtml', () => {
  it('shows an inline rendering as an image sized in em, lowered onto the baseline', () => {
    const image = parseOnly(typstResultToHtml(RENDERING, { display: 'inline', source: 'x^2' }));
    expect(image.tagName).toBe('IMG');
    expect(image.getAttribute('class')).toBe('typst-image');
    expect(image.getAttribute('alt')).toBe('x^2');
    expect(image.getAttribute('style')).toBe('width:1em;height:0.75em;vertical-align:-0.25em');
    expect(decodeURIComponent(image.getAttribute('src') ?? '')).toBe(
      `data:image/svg+xml;charset=utf-8,${RENDERING.svg}`,
    );
  });

  it('leaves an inline rendering unshifted when its baseline is unknown', () => {
    const html = typstResultToHtml(
      { ...RENDERING, baselineEm: null },
      { display: 'inline', source: 'x' },
    );
    expect(parseOnly(html).getAttribute('style')).toBe('width:1em;height:0.75em');
  });

  it('wraps a block rendering for the host to centre', () => {
    const wrapper = parseOnly(typstResultToHtml(RENDERING, { display: 'block', source: 'x' }));
    expect(wrapper.tagName).toBe('SPAN');
    expect(wrapper.getAttribute('class')).toBe('typst-display');
    expect(wrapper.querySelector('img')?.getAttribute('style')).toBe('width:1em;height:0.75em');
  });

  it('never inlines the SVG, whatever it contains', () => {
    const hostile =
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script>' +
      '<a href="javascript:alert(3)">x</a>"><img src=x onerror=alert(4)></svg>';
    const html = typstResultToHtml(
      { ...RENDERING, svg: hostile },
      { display: 'inline', source: '"><img src=x onerror=alert(5)>' },
    );
    expect(findActiveContent(html, ['img[src]'])).toEqual([]);
    const image = parseOnly(html);
    expect(image.tagName).toBe('IMG');
    expect(image.getAttribute('src')).toMatch(/^data:image\/svg\+xml;charset=utf-8,%3Csvg/);
    expect(image.getAttribute('alt')).toBe('"><img src=x onerror=alert(5)>');
  });

  it('shows a failure as escaped text', () => {
    const html = typstResultToHtml(
      {
        ok: false,
        diagnostics: [
          'unknown variable: <img src=x onerror=alert(1)>',
          '"><script>alert(2)</script>',
        ],
      },
      { display: 'inline', source: '" onmouseover="alert(3)' },
    );
    expect(findActiveContent(html)).toEqual([]);
    const error = parseOnly(html);
    expect(error.getAttribute('class')).toBe('typst-error');
    expect(error.children).toHaveLength(0);
    expect(error.textContent).toBe(
      'unknown variable: <img src=x onerror=alert(1)>; "><script>alert(2)</script>',
    );
    expect(error.getAttribute('title')).toBe('" onmouseover="alert(3)');
  });

  it('says something when a failure carries no diagnostics', () => {
    const html = typstResultToHtml(
      { ok: false, diagnostics: [] },
      { display: 'block', source: '' },
    );
    expect(parseOnly(html).textContent).toBe('Typst could not compile this');
  });
});

describe('typstSvgDataUrl', () => {
  it('encodes the SVG so that nothing in it can end the URL or the attribute', () => {
    const url = typstSvgDataUrl('<svg a="b" c=\'d\'>#&%</svg>');
    expect(url).toMatch(/^data:image\/svg\+xml;charset=utf-8,[A-Za-z0-9%_.!~*'()-]+$/);
    expect(decodeURIComponent(url.slice(url.indexOf(',') + 1))).toBe(
      '<svg a="b" c=\'d\'>#&%</svg>',
    );
  });
});
