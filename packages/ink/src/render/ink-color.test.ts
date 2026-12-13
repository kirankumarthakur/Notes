import { describe, expect, it } from 'vitest';
import { STORED_INK_COLORS, darkThemeInkColor, parseInkColor } from './ink-color';

describe('parseInkColor', () => {
  it('splits a stored colour into an opaque colour and an alpha', () => {
    expect(parseInkColor('#ffe06680')).toEqual({
      opaqueColor: '#ffe066',
      alpha: 128 / 255,
      red: 255,
      green: 224,
      blue: 102,
    });
    expect(parseInkColor('#1a1a1aff').alpha).toBe(1);
    expect(parseInkColor('#00000000').alpha).toBe(0);
  });

  it('reads a colour without alpha as opaque, in either case', () => {
    expect(parseInkColor('#FFE066')).toMatchObject({ opaqueColor: '#ffe066', alpha: 1 });
  });

  it('draws a colour it cannot read in opaque black', () => {
    for (const color of ['', 'red', '#12345', '#12345g78', 'rgb(1, 2, 3)']) {
      expect(parseInkColor(color)).toMatchObject({ opaqueColor: '#000000', alpha: 1 });
    }
  });
});

describe('darkThemeInkColor', () => {
  it('swaps the lightness of near-black and near-white inks, keeping the alpha', () => {
    expect(darkThemeInkColor('#000000ff')).toBe('#ffffffff');
    expect(darkThemeInkColor('#1a1a1aff')).toBe('#e5e5e5ff');
    expect(darkThemeInkColor('#ffffff80')).toBe('#00000080');
    expect(darkThemeInkColor('#f0f0e8ff')).toBe('#0f0f17ff');
  });

  it('leaves coloured inks and mid greys alone', () => {
    for (const color of ['#d32f2fff', '#1565c0ff', '#ffe06680', '#808080ff', '#2e7d32ff']) {
      expect(darkThemeInkColor(color)).toBe(color);
    }
  });

  it('leaves a dark but saturated ink alone', () => {
    expect(darkThemeInkColor('#000050ff')).toBe('#000050ff');
  });

  it('is its own inverse on the inks it changes', () => {
    for (const color of ['#000000ff', '#1a1a1aff', '#fafafaff', '#20242aff']) {
      expect(darkThemeInkColor(darkThemeInkColor(color))).toBe(color);
    }
  });

  it('passes through what it cannot read', () => {
    expect(darkThemeInkColor('black')).toBe('black');
  });
});

describe('STORED_INK_COLORS', () => {
  it('shows ink as stored', () => {
    expect(STORED_INK_COLORS('#123456ff')).toBe('#123456ff');
  });
});
