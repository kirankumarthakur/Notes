/**
 * The tools a user can select. `text` selects and types and is the default for mouse and
 * keyboard users; every other tool acts on the page surface through the ink engine.
 */
export type ToolId = 'text' | 'pen' | 'highlighter' | 'eraser' | 'lasso' | 'insert-space' | 'pan';

/** Every tool, in toolbar order. */
export const TOOL_IDS: readonly ToolId[] = [
  'text',
  'pen',
  'highlighter',
  'eraser',
  'lasso',
  'insert-space',
  'pan',
];

/** The tools that lay down ink; both are one draw tool configured by a pen preset. */
export type DrawToolId = 'pen' | 'highlighter';

const INK_TOOL_IDS: ReadonlySet<ToolId> = new Set<ToolId>([
  'pen',
  'highlighter',
  'eraser',
  'lasso',
  'insert-space',
]);

/**
 * True for the tools that create or edit ink. While one is selected the page is a drawing
 * surface: text is not selectable and the secondary mouse button means lasso.
 */
export function isInkTool(tool: ToolId): boolean {
  return INK_TOOL_IDS.has(tool);
}
