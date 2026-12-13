import { describe, expect, it } from 'vitest';
import { EDITOR_METRICS, EDITOR_THEME_RULES } from './editor-theme';

/** Properties that may differ between a focused, an unfocused and a read-only editor. */
const STATE_DEPENDENT_PROPERTIES = new Set(['outline', 'cursor', 'userSelect']);
const STATE_SELECTOR = /cm-focused|il-inert|:focus|:hover|:active/;

describe('the editor theme', () => {
  it('changes no geometry with focus or with being read-only', () => {
    // ADR 0006: a block looks the same focused and unfocused. The only rules that may mention
    // the editor's state are those that cannot move anything.
    const stateRules = Object.entries(EDITOR_THEME_RULES).filter(([selector]) =>
      STATE_SELECTOR.test(selector),
    );
    expect(stateRules.length).toBeGreaterThan(0);
    for (const [selector, declarations] of stateRules) {
      for (const property of Object.keys(declarations)) {
        expect(STATE_DEPENDENT_PROPERTIES.has(property), `${selector} { ${property} }`).toBe(true);
      }
    }
  });

  it('sets every size in page units, not relative to the reader’s settings', () => {
    const sizeProperties = new Set(['fontSize', 'lineHeight', 'width', 'height', 'padding']);
    for (const [selector, declarations] of Object.entries(EDITOR_THEME_RULES)) {
      for (const [property, value] of Object.entries(declarations)) {
        if (!sizeProperties.has(property)) continue;
        expect(value, `${selector} { ${property} }`).not.toMatch(/\d(?:rem|vw|vh)\b/);
      }
    }
  });

  it('falls back to the metrics of the design tokens', () => {
    expect(EDITOR_THEME_RULES['&']?.['fontSize']).toBe(
      `var(--document-body-size, ${EDITOR_METRICS.bodySizePx}px)`,
    );
    expect(EDITOR_THEME_RULES['.cm-scroller']?.['lineHeight']).toBe(
      `var(--document-body-line-height, ${EDITOR_METRICS.bodyLineHeightPx}px)`,
    );
    EDITOR_METRICS.headings.forEach((metrics, index) => {
      const rule = EDITOR_THEME_RULES[`.il-heading-${index + 1}`];
      expect(rule?.['fontSize']).toContain(`${metrics.sizePx}px`);
      expect(rule?.['lineHeight']).toContain(`${metrics.lineHeightPx}px`);
    });
    expect(EDITOR_THEME_RULES['.il-gap']?.['lineHeight']).toContain(
      `${EDITOR_METRICS.blockGapPx}px`,
    );
  });

  it('keeps lines free of padding of their own, so text starts at the block’s edge', () => {
    expect(EDITOR_THEME_RULES['.cm-line']?.['padding']).toBe('0');
    expect(EDITOR_THEME_RULES['.cm-content']?.['padding']).toBe('0');
  });
});
