import { describe, expect, it } from 'vitest';
import { cssColorToTypst } from './typst-color';

describe('cssColorToTypst', () => {
  it('reads hex colours of every length', () => {
    expect(cssColorToTypst('#1c1b19')).toBe('rgb(28, 27, 25, 255)');
    expect(cssColorToTypst('#FFF')).toBe('rgb(255, 255, 255, 255)');
    expect(cssColorToTypst('#f008')).toBe('rgb(255, 0, 0, 136)');
    expect(cssColorToTypst('#00000080')).toBe('rgb(0, 0, 0, 128)');
  });

  it('reads rgb() and rgba() as getComputedStyle reports them', () => {
    expect(cssColorToTypst('rgb(28, 27, 25)')).toBe('rgb(28, 27, 25, 255)');
    expect(cssColorToTypst('rgba(28, 27, 25, 0.5)')).toBe('rgb(28, 27, 25, 128)');
    expect(cssColorToTypst(' RGB(0,0,0) ')).toBe('rgb(0, 0, 0, 255)');
  });

  it('reads the space-separated and percentage forms', () => {
    expect(cssColorToTypst('rgb(28 27 25 / 50%)')).toBe('rgb(28, 27, 25, 128)');
    expect(cssColorToTypst('rgb(100% 0% 50%)')).toBe('rgb(255, 0, 128, 255)');
  });

  it('clamps components that are out of range', () => {
    expect(cssColorToTypst('rgb(300, -5, 0, 7)')).toBe('rgb(255, 0, 0, 255)');
  });

  it('throws RangeError for what it cannot read', () => {
    for (const color of ['', 'red', '#12', '#12345', 'rgb(1, 2)', 'rgb(a, b, c)', 'hsl(0 0% 0%)']) {
      expect(() => cssColorToTypst(color), color).toThrow(RangeError);
    }
  });

  it('never lets Typst code through', () => {
    for (const color of [
      '#000") #read("/etc/passwd',
      'rgb(0, 0, 0)) #pagebreak() #text(fill: rgb(0, 0, 0',
      'rgb(1, 2, 3); #import "x"',
      'rgb(1e1000, sys.inputs, 3)',
    ]) {
      let converted: string | null = null;
      try {
        converted = cssColorToTypst(color);
      } catch (error) {
        expect(error).toBeInstanceOf(RangeError);
      }
      if (converted !== null) expect(converted).toMatch(/^rgb\(\d+, \d+, \d+, \d+\)$/);
    }
  });
});
