/**
 * `@inkleaf/editor` — the live-preview Markdown editor that renders every text block of a page,
 * whether or not it is being edited. See docs/adr/0006-live-preview-editor.md.
 */
export { createMarkdownEditor } from './markdown-editor';
export type { MarkdownEditor, MarkdownEditorOptions, TypesettingOptions } from './markdown-editor';
export { EDITOR_METRICS } from './editor-theme';
