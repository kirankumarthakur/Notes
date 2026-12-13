// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { findActiveContent } from '../testing/active-content';
import {
  HIGHLIGHT_LANGUAGES,
  highlightCode,
  loadHighlightLanguages,
  resolveHighlightLanguage,
} from './highlight';

describe('resolveHighlightLanguage', () => {
  it('resolves names and aliases, whatever their case and whatever follows them', () => {
    expect(resolveHighlightLanguage('javascript')).toBe('javascript');
    expect(resolveHighlightLanguage('js')).toBe('javascript');
    expect(resolveHighlightLanguage(' TS title="a.ts"')).toBe('typescript');
    expect(resolveHighlightLanguage('C++')).toBe('cpp');
    expect(resolveHighlightLanguage('html')).toBe('xml');
  });

  it('returns null for languages outside the subset and for junk', () => {
    expect(resolveHighlightLanguage('')).toBeNull();
    expect(resolveHighlightLanguage('brainfuck')).toBeNull();
    expect(resolveHighlightLanguage('constructor')).toBeNull();
    expect(resolveHighlightLanguage('__proto__')).toBeNull();
    expect(resolveHighlightLanguage('"><script>')).toBeNull();
  });
});

describe('highlightCode', () => {
  it('returns null until the language has been loaded', async () => {
    expect(highlightCode('SELECT 1', 'sql')).toBeNull();
    await loadHighlightLanguages(['sql']);
    expect(highlightCode('SELECT 1', 'sql')).toContain('hljs-keyword');
  });

  it('returns null for unknown names, even after trying to load them', async () => {
    await loadHighlightLanguages(['brainfuck', 'constructor', 'js']);
    expect(highlightCode('+', 'brainfuck')).toBeNull();
    expect(highlightCode('x', 'constructor')).toBeNull();
    // Aliases are for resolveHighlightLanguage; only canonical names are accepted here.
    expect(highlightCode('x', 'js')).toBeNull();
  });

  it('loads every language of the subset', async () => {
    await loadHighlightLanguages(HIGHLIGHT_LANGUAGES);
    for (const language of HIGHLIGHT_LANGUAGES) {
      expect(highlightCode('x = 1', language), language).not.toBeNull();
    }
  });

  it('marks up tokens without changing the text', async () => {
    await loadHighlightLanguages(['typescript']);
    const code = 'const total: number = items.length + 1; // count';
    const html = highlightCode(code, 'typescript') ?? '';
    expect(html).toContain('<span class="hljs-keyword">const</span>');
    expect(html).toContain('hljs-comment');
    const text = new DOMParser().parseFromString(`<pre>${html}</pre>`, 'text/html').body
      .textContent;
    expect(text).toBe(code);
  });

  it('escapes markup in the code', async () => {
    await loadHighlightLanguages(['xml', 'javascript']);
    const hostile = '<script>alert(1)</script><img src=x onerror="alert(2)">&amp;';
    for (const language of ['xml', 'javascript']) {
      const html = highlightCode(hostile, language) ?? '';
      expect(findActiveContent(html), language).toEqual([]);
      const body = new DOMParser().parseFromString(`<pre>${html}</pre>`, 'text/html').body;
      expect(body.textContent, language).toBe(hostile);
      expect(body.querySelectorAll('img')).toHaveLength(0);
    }
  });
});
