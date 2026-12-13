import { describe, expect, it } from 'vitest';
import { scanMathSpans } from '../math/math-scanner';
import { protectMath } from './math-placeholders';

function protect(source: string): ReturnType<typeof protectMath> {
  return protectMath(source, scanMathSpans(source));
}

describe('protectMath', () => {
  it('replaces each span with a lowercase alphanumeric word', () => {
    const { text } = protect('a $x*y$ b $$\n_z_\n$$ c');
    expect(text).toMatch(/^a [a-z0-9]+ b [a-z0-9]+ c$/);
    expect(text).not.toContain('$');
  });

  it('restores the original source', () => {
    const source = 'a $x*y$ b $$\n_z_\n$$ c `$code$`';
    const guarded = protect(source);
    expect(guarded.restore(guarded.text)).toBe(source);
    expect(guarded.restore('no placeholders')).toBe('no placeholders');
  });

  it('splits text into plain strings and math pieces', () => {
    const guarded = protect('a $x$ b $$y$$');
    expect(guarded.split(guarded.text)).toEqual([
      'a ',
      { display: 'inline', body: 'x', source: '$x$' },
      ' b ',
      { display: 'display', body: 'y', source: '$$y$$' },
    ]);
  });

  it('finds a placeholder inside a longer string, repeatedly', () => {
    const guarded = protect('$x$');
    expect(guarded.split(`<${guarded.text}${guarded.text}>`)).toEqual([
      '<',
      expect.objectContaining({ body: 'x' }),
      expect.objectContaining({ body: 'x' }),
      '>',
    ]);
  });

  it('passes source without math through untouched', () => {
    const guarded = protect('costs $5 and $10');
    expect(guarded.text).toBe('costs $5 and $10');
    expect(guarded.split('costs $5')).toEqual(['costs $5']);
    expect(guarded.split('')).toEqual([]);
  });

  it('never uses a prefix that occurs in the source', () => {
    for (let round = 0; round < 50; round += 1) {
      const guarded = protect('math $x$ mathn0e n0e 0e math0n0e');
      const parts = guarded.split(guarded.text);
      expect(parts.filter((part) => typeof part !== 'string')).toHaveLength(1);
      expect(guarded.restore(guarded.text)).toBe('math $x$ mathn0e n0e 0e math0n0e');
    }
  });

  it('leaves a placeholder-like word with an unknown index alone', () => {
    const guarded = protect('$x$');
    const forged = guarded.text.replace(/n0e$/, 'n7e');
    expect(guarded.split(forged)).toEqual([forged]);
    expect(guarded.restore(forged)).toBe(forged);
  });
});
