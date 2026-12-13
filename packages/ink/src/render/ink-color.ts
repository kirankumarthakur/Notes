/** An ink colour taken apart for painting. */
export interface InkColorParts {
  /** `#rrggbb`. */
  readonly opaqueColor: string;
  /** Opacity, 0…1. */
  readonly alpha: number;
  readonly red: number;
  readonly green: number;
  readonly blue: number;
}

/**
 * Turns the colour a stroke is stored with into the colour it is shown with. Renderers apply
 * one to every stroke; the default leaves colours as they are.
 */
export type InkColorMap = (color: string) => string;

/** Shows ink in the colours it was drawn with. */
export const STORED_INK_COLORS: InkColorMap = (color) => color;

const HEX_COLOR = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})?$/i;
const FALLBACK_COLOR: InkColorParts = {
  opaqueColor: '#000000',
  alpha: 1,
  red: 0,
  green: 0,
  blue: 0,
};

function hexByte(value: number): string {
  return Math.min(255, Math.max(0, Math.round(value)))
    .toString(16)
    .padStart(2, '0');
}

/**
 * Splits a stroke colour (`#rrggbbaa`, or `#rrggbb` meaning opaque) into an opaque colour and
 * an alpha. A stroke may come from another replica with a colour this cannot read; it is then
 * drawn in opaque black rather than not at all.
 */
export function parseInkColor(color: string): InkColorParts {
  const match = HEX_COLOR.exec(color);
  if (match === null) {
    return FALLBACK_COLOR;
  }
  const [, red = '00', green = '00', blue = '00', alpha] = match;
  return {
    opaqueColor: `#${red}${green}${blue}`.toLowerCase(),
    alpha: alpha === undefined ? 1 : Number.parseInt(alpha, 16) / 255,
    red: Number.parseInt(red, 16),
    green: Number.parseInt(green, 16),
    blue: Number.parseInt(blue, 16),
  };
}

/** Channels may differ by this much (of 255) for a colour to still count as a grey. */
const GREY_CHROMA_LIMIT = 32;
/** A grey this dark or darker is "near black"… */
const NEAR_BLACK_LIMIT = 80;
/** …and one this light or lighter is "near white". */
const NEAR_WHITE_LIMIT = 175;

/**
 * The colour to show an ink with on a dark page: near-black and near-white inks swap
 * lightness, so ordinary writing stays legible, and every other colour — its alpha included —
 * is left alone. Ink is always stored as drawn; this is a display-time mapping only.
 */
export const darkThemeInkColor: InkColorMap = (color) => {
  const match = HEX_COLOR.exec(color);
  if (match === null) {
    return color;
  }
  const { red, green, blue } = parseInkColor(color);
  const lightest = Math.max(red, green, blue);
  const darkest = Math.min(red, green, blue);
  const isGrey = lightest - darkest <= GREY_CHROMA_LIMIT;
  if (!isGrey || (lightest > NEAR_BLACK_LIMIT && darkest < NEAR_WHITE_LIMIT)) {
    return color;
  }
  const alpha = match[4] ?? '';
  return `#${hexByte(255 - red)}${hexByte(255 - green)}${hexByte(255 - blue)}${alpha.toLowerCase()}`;
};
