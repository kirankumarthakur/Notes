import { defaultKeymap } from '@codemirror/commands';
import { Compartment, EditorSelection, EditorState, Prec } from '@codemirror/state';
import type { Extension } from '@codemirror/state';
import { EditorView, keymap, placeholder } from '@codemirror/view';
import type { ElementId, MathSyntax, PageDocument } from '@inkleaf/core';
import type { TypstCompiler } from '@inkleaf/markdown';
import { TextBlockBinding } from './collaboration';
import { markdownKeymap } from './commands';
import { focusChange } from './editor-focus';
import { editorTheme } from './editor-theme';
import { livePreview } from './live-preview/live-preview';
import { setTypesettingOptions } from './live-preview/preview-state';
import { markdownLanguage } from './markdown-language';

/**
 * A live-preview Markdown editor for one text block.
 *
 * The same editor renders the block whether or not it is being edited: syntax marks are hidden
 * except around the cursor and math is shown typeset, so focusing a block changes no geometry.
 * See docs/adr/0006-live-preview-editor.md.
 */
export interface MarkdownEditor {
  /** The element CodeMirror renders into; a child of the `parent` given at creation. */
  readonly dom: HTMLElement;
  readonly hasFocus: boolean;
  /**
   * Puts the caret in the editor: at the end, at the position nearest a viewport point, or —
   * with no argument — where it last was. Has no effect while the editor is read-only.
   */
  focus(position?: 'end' | { clientX: number; clientY: number }): void;
  blur(): void;
  /** While read-only the editor is inert: no caret, no input, links and checkboxes still work. */
  setReadOnly(isReadOnly: boolean): void;
  /**
   * Applies notebook-level typesetting settings. Every formula is typeset again, so this is
   * also what to call after the colour scheme changed: Typst output has its colour baked in.
   */
  setTypesetting(typesetting: TypesettingOptions): void;
  /** Releases the editor and its binding to the text block. */
  destroy(): void;
}

/** Notebook-level inputs to math typesetting. */
export interface TypesettingOptions {
  /** KaTeX macro definitions, as TeX source. */
  readonly latexMacros: string;
  /** Typst source prepended to every Typst fragment. */
  readonly typstPreamble: string;
}

export interface MarkdownEditorOptions {
  /** Where to mount the editor. */
  readonly parent: HTMLElement;
  /** The page that owns the text block; the editor joins its single undo history. */
  readonly page: PageDocument;
  /** The text block to edit. */
  readonly textBlockId: ElementId;
  /** How `$…$` in this block is typeset. Fixed for the block's lifetime. */
  readonly mathSyntax: MathSyntax;
  readonly typesetting: TypesettingOptions;
  /** Compiles Typst; loaded lazily by the caller. Typst spans show their source without it. */
  readonly typstCompiler: TypstCompiler | null;
  readonly isReadOnly: boolean;
  /** Shown, dimmed, while the block is empty. */
  readonly placeholder?: string;
  /** Turns an `asset:<sha256>` image reference into a displayable URL, or `null` if unavailable. */
  readonly resolveAssetUrl: (assetHash: string) => string | null;
  /** The rendered size may have changed (typing, a widget finished loading). */
  readonly onLayoutChange: () => void;
  readonly onFocusChange: (hasFocus: boolean) => void;
  /** Escape was pressed, or Backspace in an empty block: the caller may blur or remove the block. */
  readonly onExitRequest: (reason: 'escape' | 'empty-backspace') => void;
  /** A link was activated. `href` is the raw link target (`https:`, `inkleaf:page/…`). */
  readonly onLinkOpen: (href: string) => void;
}

/** What makes an editor inert: no caret, no input, no selection — and a class for the theme. */
function readOnlyExtension(isReadOnly: boolean): Extension {
  return [
    EditorState.readOnly.of(isReadOnly),
    EditorView.editable.of(!isReadOnly),
    EditorView.editorAttributes.of(isReadOnly ? { class: 'il-inert' } : {}),
  ];
}

/**
 * Creates the editor for one text block and mounts it in `options.parent`.
 *
 * @throws TypeError if `options.page` was not made by `createPageDocument()`.
 * @throws RangeError if the page has no text block `options.textBlockId`.
 */
export function createMarkdownEditor(options: MarkdownEditorOptions): MarkdownEditor {
  const binding = new TextBlockBinding(options.page, options.textBlockId);
  const readOnly = new Compartment();
  let isDestroyed = false;

  const view = new EditorView({
    parent: options.parent,
    state: EditorState.create({
      doc: binding.initialDocument,
      extensions: [
        readOnly.of(readOnlyExtension(options.isReadOnly)),
        // Ahead of the default bindings, which would otherwise take Enter, Backspace and Tab.
        Prec.high(keymap.of(markdownKeymap(options.onExitRequest))),
        binding.extension,
        keymap.of(defaultKeymap),
        markdownLanguage(),
        livePreview(
          {
            mathSyntax: options.mathSyntax,
            typstCompiler: options.typstCompiler,
            resolveAssetUrl: options.resolveAssetUrl,
            onLinkOpen: options.onLinkOpen,
          },
          options.typesetting,
        ),
        editorTheme(),
        options.placeholder === undefined ? [] : placeholder(options.placeholder),
        EditorView.contentAttributes.of({ spellcheck: 'true', autocapitalize: 'sentences' }),
        EditorView.updateListener.of((update) => {
          const hasFocus = focusChange(update);
          if (hasFocus !== null) options.onFocusChange(hasFocus);
          if (update.heightChanged || update.geometryChanged) options.onLayoutChange();
        }),
      ],
    }),
  });
  binding.attach(view);

  return {
    dom: view.dom,
    get hasFocus() {
      return view.hasFocus;
    },
    focus(position) {
      if (isDestroyed || view.state.readOnly) return;
      if (position === 'end') {
        view.dispatch({ selection: EditorSelection.cursor(view.state.doc.length) });
      } else if (position !== undefined) {
        const offset = view.posAtCoords({ x: position.clientX, y: position.clientY }, false);
        view.dispatch({ selection: EditorSelection.cursor(offset) });
      }
      view.focus();
    },
    blur() {
      view.contentDOM.blur();
    },
    setReadOnly(isReadOnly) {
      if (isDestroyed || view.state.readOnly === isReadOnly) return;
      if (isReadOnly) view.contentDOM.blur();
      view.dispatch({ effects: readOnly.reconfigure(readOnlyExtension(isReadOnly)) });
    },
    setTypesetting(typesetting) {
      if (isDestroyed) return;
      view.dispatch({ effects: setTypesettingOptions.of(typesetting) });
    },
    destroy() {
      if (isDestroyed) return;
      isDestroyed = true;
      binding.destroy();
      view.destroy();
    },
  };
}
