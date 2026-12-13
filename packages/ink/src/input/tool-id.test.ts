import { describe, expect, it } from 'vitest';
import { isInkTool, TOOL_IDS } from './tool-id';

describe('tool ids', () => {
  it('lists every tool once', () => {
    expect(new Set(TOOL_IDS).size).toBe(TOOL_IDS.length);
    expect(TOOL_IDS).toHaveLength(7);
  });

  it('counts as ink tools those that create or edit ink', () => {
    expect(TOOL_IDS.filter(isInkTool)).toEqual([
      'pen',
      'highlighter',
      'eraser',
      'lasso',
      'insert-space',
    ]);
  });
});
