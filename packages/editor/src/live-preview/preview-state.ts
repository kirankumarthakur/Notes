import { Facet, StateEffect, StateField } from '@codemirror/state';
import type { EditorState, Extension } from '@codemirror/state';
import type { MathSyntax } from '@inkleaf/core';
import type { TypstCompiler } from '@inkleaf/markdown';
import { editorFocus, isEditorFocused } from '../editor-focus';
import type { TypesettingOptions } from '../markdown-editor';
import { createLatexRenderer, createTypstRenderer } from './math-renderer';
import type { MathRenderer } from './math-renderer';

/** What the live preview needs to know about the text block; fixed for the editor's lifetime. */
export interface LivePreviewConfig {
  readonly mathSyntax: MathSyntax;
  readonly typstCompiler: TypstCompiler | null;
  readonly resolveAssetUrl: (assetHash: string) => string | null;
  readonly onLinkOpen: (href: string) => void;
}

const DEFAULT_CONFIG: LivePreviewConfig = {
  mathSyntax: 'latex',
  typstCompiler: null,
  resolveAssetUrl: () => null,
  onLinkOpen: () => undefined,
};

export const livePreviewConfig = Facet.define<LivePreviewConfig, LivePreviewConfig>({
  combine: (values) => values[0] ?? DEFAULT_CONFIG,
});

/**
 * The typesetters in force. A new object is made whenever the settings change, so comparing by
 * identity tells a widget or a cache that its output is stale.
 */
export interface Typesetting {
  readonly options: TypesettingOptions;
  /** Renders `$…$` and `$$…$$`; `null` when the block is Typst and no compiler was given. */
  readonly mathRenderer: MathRenderer | null;
  /** Renders fenced `typst` blocks; `null` without a compiler. */
  readonly typstMarkupRenderer: MathRenderer | null;
}

function createTypesetting(config: LivePreviewConfig, options: TypesettingOptions): Typesetting {
  const typstRenderer =
    config.typstCompiler === null
      ? null
      : createTypstRenderer(config.typstCompiler, options.typstPreamble);
  return {
    options,
    mathRenderer:
      config.mathSyntax === 'latex' ? createLatexRenderer(options.latexMacros) : typstRenderer,
    typstMarkupRenderer: typstRenderer,
  };
}

/** Replaces the typesetting settings; every formula is typeset again, in the current colours. */
export const setTypesettingOptions = StateEffect.define<TypesettingOptions>();

const INITIAL_TYPESETTING_OPTIONS = Facet.define<TypesettingOptions, TypesettingOptions>({
  combine: (values) => values[0] ?? { latexMacros: '', typstPreamble: '' },
});

export const typesettingField = StateField.define<Typesetting>({
  create: (state) =>
    createTypesetting(state.facet(livePreviewConfig), state.facet(INITIAL_TYPESETTING_OPTIONS)),
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setTypesettingOptions)) {
        return createTypesetting(transaction.state.facet(livePreviewConfig), effect.value);
      }
    }
    return value;
  },
});

/** The state every live-preview decoration is derived from. */
export function livePreviewState(
  config: LivePreviewConfig,
  typesetting: TypesettingOptions,
): Extension {
  return [
    livePreviewConfig.of(config),
    INITIAL_TYPESETTING_OPTIONS.of(typesetting),
    typesettingField,
    editorFocus,
  ];
}

/** A stretch of the document, both ends inclusive for the purpose of "the cursor is here". */
export interface DocumentRange {
  readonly from: number;
  readonly to: number;
}

/**
 * The selection ranges that reveal the source of what they touch, or `null` while nothing is
 * revealed: an editor that is read-only or without focus shows every block fully rendered.
 */
export function revealingRanges(state: EditorState): readonly DocumentRange[] | null {
  if (state.readOnly || !isEditorFocused(state)) return null;
  return state.selection.ranges;
}

/** True if a revealing range touches `[from, to]`: the cursor is in the node or at its edge. */
export function isRevealed(
  ranges: readonly DocumentRange[] | null,
  from: number,
  to: number,
): boolean {
  if (ranges === null) return false;
  for (const range of ranges) {
    if (range.from <= to && range.to >= from) return true;
  }
  return false;
}

/**
 * Identifies how the revealing ranges fall on `[from, to]`, relative to `from`: two states with
 * the same key reveal the same things inside the range.
 */
export function revealKey(
  ranges: readonly DocumentRange[] | null,
  from: number,
  to: number,
): string {
  if (ranges === null) return '';
  let key = '';
  for (const range of ranges) {
    if (range.from <= to && range.to >= from) key += `${range.from - from}:${range.to - from},`;
  }
  return key;
}
