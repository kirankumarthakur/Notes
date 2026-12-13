const HEX_COLOR = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB_FUNCTION = /^rgba?\(\s*([^()]*?)\s*\)$/i;
const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

/**
 * Converts a CSS colour to a Typst `rgb(…)` expression with four 0–255 integer components.
 *
 * Reads hex notation (`#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`) and `rgb()`/`rgba()` with number
 * or percentage components, comma- or space-separated — which covers what `getComputedStyle`
 * reports for sRGB colours. The output is built from parsed numbers only, so no part of the input
 * reaches the Typst source.
 *
 * @throws RangeError for anything else: named colours and other colour functions are not read.
 */
export function cssColorToTypst(cssColor: string): string {
  const components = parseHexColor(cssColor.trim()) ?? parseRgbFunction(cssColor.trim());
  if (components === null) {
    throw new RangeError(
      `Cannot read the colour ${JSON.stringify(cssColor)}: use hex or rgb()/rgba() notation`,
    );
  }
  return `rgb(${components.join(', ')})`;
}

function parseHexColor(text: string): number[] | null {
  const digits = HEX_COLOR.exec(text)?.[1];
  if (digits === undefined) return null;
  const isShort = digits.length <= 4;
  const width = isShort ? 1 : 2;
  const components: number[] = [];
  for (let offset = 0; offset < digits.length; offset += width) {
    const part = digits.slice(offset, offset + width);
    components.push(Number.parseInt(isShort ? part + part : part, 16));
  }
  if (components.length === 3) components.push(255);
  return components;
}

function parseRgbFunction(text: string): number[] | null {
  const body = RGB_FUNCTION.exec(text)?.[1];
  if (body === undefined) return null;
  const parts = body.split(/\s*[,/]\s*|\s+/);
  if (parts.length !== 3 && parts.length !== 4) return null;

  const components: number[] = [];
  for (const [index, part] of parts.entries()) {
    const isPercentage = part.endsWith('%');
    const digits = isPercentage ? part.slice(0, -1) : part;
    if (!NUMBER.test(digits)) return null;
    const value = Number(digits);
    // Colour channels count to 255 and alpha to 1; a percentage is a fraction of either.
    const fraction = isPercentage ? value / 100 : index === 3 ? value : value / 255;
    components.push(Math.round(Math.min(1, Math.max(0, fraction)) * 255));
  }
  if (components.length === 3) components.push(255);
  return components;
}
