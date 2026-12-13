import type { ElementId, MathSyntax, PageDocument } from '@inkleaf/core';
import type { TypstCompiler } from '@inkleaf/markdown';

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
  /** Puts the caret in the editor: at the end, or at the position nearest a viewport point. */
  focus(position?: 'end' | { clientX: number; clientY: number }): void;
  blur(): void;
  /** While read-only the editor is inert: no caret, no input, links and checkboxes still work. */
  setReadOnly(isReadOnly: boolean): void;
  /** Applies notebook-level typesetting settings that changed. */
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
