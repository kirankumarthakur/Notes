import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { GAP_CLASS, LIST_INDENT_PX } from './live-preview/block-styles';

/**
 * The type scale of a text block, in page units. These are the values the app's design tokens
 * (`--document-*`) carry; the theme reads the tokens and falls back to these, so an editor
 * mounted without the app's stylesheet has the same geometry.
 */
export const EDITOR_METRICS = {
  bodySizePx: 16,
  bodyLineHeightPx: 26,
  headings: [
    { sizePx: 28, lineHeightPx: 36 },
    { sizePx: 22, lineHeightPx: 30 },
    { sizePx: 18, lineHeightPx: 26 },
    { sizePx: 16, lineHeightPx: 26 },
    { sizePx: 14, lineHeightPx: 22 },
    { sizePx: 13, lineHeightPx: 22 },
  ],
  codeSizePx: 14,
  /** The height of the blank line between two blocks. */
  blockGapPx: 10,
} as const;

const FONT_DOCUMENT = "var(--font-document, 'Inter Variable', 'Inter', system-ui, sans-serif)";
const FONT_MONO =
  "var(--font-mono, 'JetBrains Mono Variable', 'JetBrains Mono', ui-monospace, monospace)";
const BODY_SIZE = `var(--document-body-size, ${EDITOR_METRICS.bodySizePx}px)`;
const BODY_LINE_HEIGHT = `var(--document-body-line-height, ${EDITOR_METRICS.bodyLineHeightPx}px)`;
const CODE_SIZE = `var(--document-code-size, ${EDITOR_METRICS.codeSizePx}px)`;
/** Code inside running text, relative to it so that it also fits a heading. */
const INLINE_CODE_SIZE = `${EDITOR_METRICS.codeSizePx / EDITOR_METRICS.bodySizePx}em`;

const COLOR = {
  text: 'var(--color-text, #1c1b19)',
  muted: 'var(--color-text-muted, #6b6963)',
  faint: 'var(--color-text-faint, #9c9a93)',
  accent: 'var(--color-accent, #2b4acb)',
  danger: 'var(--color-danger, #c62f2f)',
  success: 'var(--color-success, #23804a)',
  warning: 'var(--color-warning, #a8690a)',
  sunken: 'var(--color-surface-sunken, #efede8)',
  tint: 'var(--color-surface-hover, rgb(28 27 25 / 6%))',
  border: 'var(--color-border, rgb(28 27 25 / 12%))',
  borderStrong: 'var(--color-border-strong, rgb(28 27 25 / 22%))',
} as const;

type StyleRules = Record<string, Record<string, string>>;

function headingRules(): StyleRules {
  const rules: StyleRules = {
    '.il-heading': {
      fontWeight: 'var(--document-heading-weight, 650)',
      letterSpacing: '-0.011em',
    },
  };
  EDITOR_METRICS.headings.forEach((metrics, index) => {
    const level = index + 1;
    rules[`.il-heading-${level}`] = {
      fontSize: `var(--document-heading-${level}-size, ${metrics.sizePx}px)`,
      lineHeight: `var(--document-heading-${level}-line-height, ${metrics.lineHeightPx}px)`,
    };
  });
  rules['.il-heading-6'] = { ...rules['.il-heading-6'], color: COLOR.muted };
  return rules;
}

/**
 * How a text block looks. Nothing in here depends on focus or on being editable: ADR 0006 has a
 * block keep its geometry when it is focused, so every size is fixed, in page units, and the
 * only rules that mention the inert state change the mouse cursor.
 */
export const EDITOR_THEME_RULES: Readonly<StyleRules> = {
  '&': {
    color: COLOR.text,
    backgroundColor: 'transparent',
    fontSize: BODY_SIZE,
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': {
    fontFamily: FONT_DOCUMENT,
    lineHeight: BODY_LINE_HEIGHT,
    // The block is as tall as its text and never scrolls; a scroll container would clip the
    // caret of a gap line and the overhang of a formula.
    overflow: 'visible',
  },
  '.cm-content': {
    padding: '0',
    caretColor: COLOR.text,
    fontKerning: 'normal',
    fontVariantLigatures: 'none',
    '--il-quote-bar-color': COLOR.borderStrong,
    '--il-quote-bar-width': '3px',
  },
  '.cm-line': { padding: '0' },
  // A list or quote line hangs its marker with a negative text-indent, which would otherwise
  // be inherited by every inline-block inside the line (KaTeX is made of them).
  '.cm-line > *': { textIndent: '0' },
  '.cm-placeholder': { color: COLOR.faint },
  '&.il-inert .cm-content': { cursor: 'default', userSelect: 'none' },
  '&.il-inert .il-link': { cursor: 'pointer' },

  ...headingRules(),
  [`.${GAP_CLASS}`]: { lineHeight: `var(--document-block-gap, ${EDITOR_METRICS.blockGapPx}px)` },

  '.il-syntax': { color: COLOR.faint, fontWeight: '400', fontStyle: 'normal' },
  // Code colours are for code; Markdown's own syntax stays quiet.
  '.il-syntax *, .il-raw *': { color: 'inherit', fontStyle: 'inherit' },
  '.il-emphasis': { fontStyle: 'italic' },
  '.il-strong': { fontWeight: 'var(--document-strong-weight, 650)' },
  '.il-strikethrough': { textDecoration: 'line-through', color: COLOR.muted },
  '.il-inline-code': {
    fontFamily: FONT_MONO,
    fontSize: INLINE_CODE_SIZE,
    backgroundColor: COLOR.tint,
    borderRadius: '4px',
    padding: '1px 4px',
  },
  '.il-link': {
    color: COLOR.accent,
    textDecoration: 'underline',
    textDecorationThickness: '1px',
    textUnderlineOffset: '3px',
  },
  '.il-url': { fontFamily: FONT_MONO, fontSize: INLINE_CODE_SIZE },
  '.il-raw': { fontFamily: FONT_MONO, fontSize: INLINE_CODE_SIZE, color: COLOR.muted },

  // Markers at the start of a line sit in boxes of fixed width; see block-styles.ts.
  '.il-prefix': { display: 'inline-block', whiteSpace: 'pre', textIndent: '0' },
  '.il-prefix-hidden, .il-prefix-hidden *': { color: 'transparent' },
  '.il-bullet': { width: `${LIST_INDENT_PX}px`, textAlign: 'center', color: COLOR.muted },
  '.il-list-mark': { textAlign: 'center' },
  '.il-list-number': {
    textAlign: 'right',
    color: COLOR.muted,
    fontVariantNumeric: 'tabular-nums',
  },
  '.il-task': { display: 'inline-block', width: `${LIST_INDENT_PX}px`, textIndent: '0' },
  '.il-task-checkbox': {
    width: '15px',
    height: '15px',
    margin: '0 0 0 2px',
    verticalAlign: '-2px',
    accentColor: COLOR.accent,
    cursor: 'pointer',
  },
  '.il-task-done': { color: COLOR.muted },
  '.il-quote-mark': { textAlign: 'left' },

  '.il-code': {
    fontFamily: FONT_MONO,
    fontSize: CODE_SIZE,
    backgroundColor: COLOR.sunken,
    paddingLeft: '14px',
    paddingRight: '14px',
    fontVariantLigatures: 'none',
  },
  '.il-code-first': { borderTopLeftRadius: '8px', borderTopRightRadius: '8px' },
  '.il-code-last': { borderBottomLeftRadius: '8px', borderBottomRightRadius: '8px' },
  '.il-fence-hidden': { opacity: '0' },
  // The same size as the code: a smaller label would sit on a different baseline and make
  // the fence line a pixel taller than it is with the fence showing.
  '.il-code-info': { color: COLOR.faint },
  '.il-table': { fontFamily: FONT_MONO, fontSize: CODE_SIZE },
  '.il-rule': {
    backgroundImage: `linear-gradient(${COLOR.borderStrong}, ${COLOR.borderStrong})`,
    backgroundSize: '100% 1px',
    backgroundPosition: 'center',
    backgroundRepeat: 'no-repeat',
  },
  '.il-rule-hidden': { opacity: '0' },

  '.il-math-source': { fontFamily: FONT_MONO, fontSize: INLINE_CODE_SIZE, color: COLOR.muted },
  '.il-math-display, .il-math-markup': {
    display: 'inline-block',
    width: '100%',
    textAlign: 'center',
    overflowX: 'auto',
    overflowY: 'hidden',
    // An inline-block that clips takes its bottom edge as its baseline; keep it off the
    // line's baseline so the line is exactly as tall as the formula.
    verticalAlign: 'top',
  },
  '.il-math-markup': { textAlign: 'left' },
  '.il-math .katex-display': { margin: '0.35em 0' },
  '.il-math .typst-display': { display: 'block', lineHeight: '0', padding: '0.35em 0' },
  '.il-math .typst-image': { maxWidth: 'none' },
  '.il-math-preview': { backgroundColor: COLOR.tint, borderRadius: '6px' },
  '.il-math-preview.il-math-inline': { marginLeft: '6px', padding: '1px 6px' },
  '.il-math-state-pending, .il-math-state-unavailable': {
    fontFamily: FONT_MONO,
    fontSize: INLINE_CODE_SIZE,
    color: COLOR.faint,
    whiteSpace: 'pre-wrap',
  },
  '.il-math .typst-error': {
    fontFamily: FONT_MONO,
    fontSize: INLINE_CODE_SIZE,
    color: COLOR.danger,
  },

  '.il-image': { maxWidth: '100%', verticalAlign: 'bottom', borderRadius: '4px' },
  '.il-image-unavailable': {
    color: COLOR.faint,
    border: `1px dashed ${COLOR.borderStrong}`,
    borderRadius: '4px',
    padding: '0 6px',
    fontSize: INLINE_CODE_SIZE,
  },
};

const theme = EditorView.theme(EDITOR_THEME_RULES);

/**
 * Colours for highlighted code in fenced blocks, all taken from the app's tokens. Tags that the
 * Markdown grammar itself assigns (`meta` for its marks, `atom` for task markers) are left out:
 * Markdown is styled by the live preview, not by the highlighter.
 */
const codeHighlightStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.operatorKeyword, tags.modifier], color: COLOR.accent },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: COLOR.success },
  { tag: [tags.number, tags.bool, tags.null], color: COLOR.warning },
  { tag: tags.comment, color: COLOR.faint, fontStyle: 'italic' },
  { tag: [tags.typeName, tags.className, tags.namespace], color: COLOR.danger },
  {
    tag: [tags.definition(tags.variableName), tags.function(tags.variableName)],
    color: COLOR.text,
  },
  { tag: [tags.propertyName, tags.attributeName], color: COLOR.muted },
  { tag: tags.invalid, color: COLOR.danger },
]);

/** The editor's whole appearance: document typography, live-preview styles and code colours. */
export function editorTheme(): Extension {
  return [theme, EditorView.lineWrapping, syntaxHighlighting(codeHighlightStyle)];
}
