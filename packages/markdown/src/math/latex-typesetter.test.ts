// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { findActiveContent } from '../testing/active-content';
import { parseLatexMacros, typesetLatex } from './latex-typesetter';

/** True if KaTeX flagged the formula: a parse error, or an undefined command shown in red. */
function isFlagged(html: string): boolean {
  return html.includes('katex-error') || html.includes('#cc0000');
}

describe('typesetLatex', () => {
  it('renders inline math as KaTeX HTML', () => {
    const html = typesetLatex('x^2', { displayMode: false });
    expect(html).toContain('class="katex"');
    expect(html).not.toContain('katex-display');
    expect(isFlagged(html)).toBe(false);
  });

  it('renders display math in display mode', () => {
    const html = typesetLatex('\\sum_{i=1}^n i', { displayMode: true });
    expect(html).toContain('katex-display');
  });

  it('returns the same output for the same input', () => {
    const first = typesetLatex('\\frac{a}{b}', { displayMode: false });
    expect(typesetLatex('\\frac{a}{b}', { displayMode: false })).toBe(first);
    expect(typesetLatex('\\frac{a}{b}', { displayMode: true })).not.toBe(first);
  });

  it('renders a parse error readably instead of throwing', () => {
    const html = typesetLatex('\\frac{1}{', { displayMode: false });
    expect(html).toContain('katex-error');
    expect(html).toContain('title="');
    expect(html).toContain('\\frac{1}{');
  });

  it('tolerates unknown symbols and unicode text without failing', () => {
    const html = typesetLatex('a ≔ b · ü', { displayMode: false });
    expect(isFlagged(html)).toBe(false);
  });

  it('escapes markup in the source, in successful and failed output', () => {
    const ok = typesetLatex('\\text{<img src=x onerror=alert(1)>}', { displayMode: false });
    expect(findActiveContent(ok)).toEqual([]);
    expect(ok).not.toContain('<img');
    const failed = typesetLatex('<script>alert(1)</script> \\frac{', { displayMode: false });
    expect(failed).toContain('katex-error');
    expect(failed).not.toContain('<script');
    const quoted = typesetLatex('" onmouseover="alert(1)" \\frac{', { displayMode: false });
    expect(findActiveContent(quoted)).toEqual([]);
  });

  it('refuses commands that create links, load resources or set attributes', () => {
    const attacks = [
      '\\href{javascript:alert(1)}{click}',
      '\\href{https://example.com}{click}',
      '\\url{javascript:alert(1)}',
      '\\includegraphics{https://example.com/track.png}',
      '\\htmlData{onclick=alert(1)}{x}',
      '\\htmlClass{evil}{x}',
      '\\htmlId{evil}{x}',
      '\\htmlStyle{background:url(https://example.com/x)}{x}',
    ];
    for (const attack of attacks) {
      for (const displayMode of [false, true]) {
        const html = typesetLatex(attack, { displayMode });
        expect(findActiveContent(html), attack).toEqual([]);
        const body = new DOMParser().parseFromString(html, 'text/html').body;
        expect(body.querySelector('.evil, #evil'), attack).toBeNull();
        for (const styled of body.querySelectorAll('[style]')) {
          expect(styled.getAttribute('style'), attack).not.toContain('url(');
        }
      }
    }
  });

  it('caps sizes a formula can ask for', () => {
    const html = typesetLatex('\\rule{9999em}{9999em}', { displayMode: false });
    expect(html).toContain('100em');
    expect(html).not.toMatch(/(?:style|width|height)="[^"]*9999em/);
  });

  describe('macros', () => {
    const macros = '\\newcommand{\\RR}{\\mathbb{R}}\n\\def\\half{\\frac{1}{2}}\n% a } comment\n';

    it('applies \\newcommand and \\def definitions from the macro source', () => {
      const html = typesetLatex('x \\in \\RR, \\half', { displayMode: false, macros });
      expect(isFlagged(html)).toBe(false);
      expect(html).toContain('mathbb');
      expect(isFlagged(typesetLatex('\\RR', { displayMode: false }))).toBe(true);
    });

    it('supports macros with arguments', () => {
      const html = typesetLatex('\\norm{x}', {
        displayMode: false,
        macros: '\\newcommand{\\norm}[1]{\\lVert #1 \\rVert}',
      });
      expect(isFlagged(html)).toBe(false);
      expect(html).toContain('∥');
    });

    it('keeps a formula’s own definitions out of later formulas', () => {
      typesetLatex('\\gdef\\leaked{y} \\leaked', { displayMode: false, macros });
      expect(isFlagged(typesetLatex('\\leaked', { displayMode: false, macros }))).toBe(true);
    });

    it('skips a bad definition and keeps the ones around it', () => {
      const broken = '\\newcommand{\\before}{1}\n\\newcommand{\\bad}{\n\\def\\after{2}\n';
      const html = typesetLatex('\\before + \\after', { displayMode: false, macros: broken });
      expect(isFlagged(html)).toBe(false);
      const report = parseLatexMacros(broken);
      expect(report.names).toEqual(['\\before', '\\after']);
      expect(report.errors).toHaveLength(1);
    });

    it('reports a \\newcommand that collides with a KaTeX built-in without losing the rest', () => {
      const report = parseLatexMacros(
        '\\newcommand{\\R}{\\mathbb{R}}\n\\newcommand{\\Q}{\\mathbb{Q}}',
      );
      expect(report.names).toEqual(['\\Q']);
      expect(report.errors).toEqual([expect.stringContaining('\\renewcommand')]);
    });

    it('reads a definition whose body spans lines', () => {
      const multiline =
        '\\newcommand{\\pair}[2]{%\n  \\langle #1,\n  #2 \\rangle\n}\n\\def\\one{1}';
      expect(parseLatexMacros(multiline)).toEqual({ names: ['\\pair', '\\one'], errors: [] });
      const html = typesetLatex('\\pair{a}{b}', { displayMode: false, macros: multiline });
      expect(isFlagged(html)).toBe(false);
    });

    it('reports what a macro source defines', () => {
      expect(parseLatexMacros(macros)).toEqual({ names: ['\\RR', '\\half'], errors: [] });
      expect(parseLatexMacros('  \n')).toEqual({ names: [], errors: [] });
    });

    it('does not let a macro smuggle in what a formula may not do', () => {
      const evil = [
        '\\newcommand{\\evil}{\\href{javascript:alert(1)}{x}}',
        '\\def\\img{\\includegraphics{https://example.com/a.png}}',
        '\\newcommand{\\attr}{\\htmlData{onclick=alert(1)}{x}}',
      ].join('\n');
      for (const use of ['\\evil', '\\img', '\\attr']) {
        const html = typesetLatex(use, { displayMode: false, macros: evil });
        expect(findActiveContent(html), use).toEqual([]);
      }
    });

    it('survives a macro that expands forever', () => {
      const html = typesetLatex('\\loop', { displayMode: false, macros: '\\def\\loop{\\loop x}' });
      expect(html).toContain('katex-error');
    });

    it('does not let markup in a macro body through', () => {
      const html = typesetLatex('\\x', {
        displayMode: false,
        macros: '\\def\\x{\\text{<script>alert(1)</script>}}',
      });
      expect(html).not.toContain('<script');
    });
  });
});
