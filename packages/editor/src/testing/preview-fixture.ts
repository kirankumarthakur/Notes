import { EditorSelection, EditorState } from '@codemirror/state';
import type { Range } from '@codemirror/state';
import type { Decoration, DecorationSet, WidgetType } from '@codemirror/view';
import type { MathSyntax } from '@inkleaf/core';
import type { TypstCompiler } from '@inkleaf/markdown';
import { setEditorFocused } from '../editor-focus';
import { livePreview } from '../live-preview/live-preview';
import { markdownLanguage } from '../markdown-language';

/** How a state for a decoration test is set up. */
export interface PreviewFixtureOptions {
  /** Where the cursor is; giving it also focuses the editor. An array `[anchor, head]` selects. */
  readonly cursor?: number | readonly [number, number];
  readonly isReadOnly?: boolean;
  readonly mathSyntax?: MathSyntax;
  readonly typstCompiler?: TypstCompiler | null;
  readonly resolveAssetUrl?: (assetHash: string) => string | null;
  readonly latexMacros?: string;
}

/** An editor state with the live preview installed, as an editor would have it. */
export function createPreviewState(doc: string, options: PreviewFixtureOptions = {}): EditorState {
  const { cursor } = options;
  const selection =
    cursor === undefined
      ? EditorSelection.cursor(0)
      : typeof cursor === 'number'
        ? EditorSelection.cursor(cursor)
        : EditorSelection.range(cursor[0], cursor[1]);
  const state = EditorState.create({
    doc,
    selection,
    extensions: [
      EditorState.readOnly.of(options.isReadOnly ?? false),
      markdownLanguage(),
      livePreview(
        {
          mathSyntax: options.mathSyntax ?? 'latex',
          typstCompiler: options.typstCompiler ?? null,
          resolveAssetUrl: options.resolveAssetUrl ?? (() => null),
          onLinkOpen: () => undefined,
        },
        { latexMacros: options.latexMacros ?? '', typstPreamble: '' },
      ),
    ],
  });
  if (cursor === undefined) return state;
  return state.update({ effects: setEditorFocused.of(true) }).state;
}

/** One decoration, in terms a test can assert on. */
export interface DescribedDecoration {
  readonly kind: 'line' | 'mark' | 'hidden' | 'widget';
  readonly from: number;
  readonly to: number;
  /** The text the decoration covers. */
  readonly text: string;
  readonly classes: readonly string[];
  readonly style: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly widget: WidgetType | null;
}

function describeDecoration(state: EditorState, range: Range<Decoration>): DescribedDecoration {
  const spec = range.value.spec as {
    class?: string;
    attributes?: Record<string, string>;
    widget?: WidgetType;
  };
  const widget = spec.widget ?? null;
  const isPoint = range.value.point;
  const kind =
    widget !== null ? 'widget' : !isPoint ? 'mark' : range.from === range.to ? 'line' : 'hidden';
  return {
    kind,
    from: range.from,
    to: range.to,
    text: state.sliceDoc(range.from, range.to),
    classes: (spec.class ?? '').split(' ').filter((name) => name !== ''),
    style: spec.attributes?.['style'] ?? '',
    attributes: spec.attributes ?? {},
    widget,
  };
}

/** Every decoration of a set, in document order. */
export function describeDecorations(
  state: EditorState,
  decorations: DecorationSet,
): DescribedDecoration[] {
  const described: DescribedDecoration[] = [];
  for (const cursor = decorations.iter(); cursor.value !== null; cursor.next()) {
    described.push(describeDecoration(state, cursor.value.range(cursor.from, cursor.to)));
  }
  return described;
}
