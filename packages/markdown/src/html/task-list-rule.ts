import type { StateCore, Token } from 'markdown-it';

const TASK_MARKER = /^\[([ xX])\](?: |$)/;

/**
 * The core rule for GitHub-style task lists: a list item whose text starts with `[ ]` or `[x]`
 * gets a disabled checkbox in place of the marker. The item is classed `task-list-item` and its
 * list `contains-task-list`, for a stylesheet to drop the bullets.
 */
export function markTaskLists(state: StateCore): void {
  const tokens = state.tokens;
  for (let index = 2; index < tokens.length; index += 1) {
    const item = tokens[index - 2];
    const paragraph = tokens[index - 1];
    const inline = tokens[index];
    if (
      item?.type !== 'list_item_open' ||
      paragraph?.type !== 'paragraph_open' ||
      inline?.type !== 'inline'
    ) {
      continue;
    }
    const first = inline.children?.[0];
    if (first === undefined || first.type !== 'text') continue;
    const marker = TASK_MARKER.exec(first.content);
    if (marker === null) continue;

    first.content = first.content.slice(marker[0].length);
    const checkbox = new state.Token('task_checkbox', 'input', 0);
    checkbox.attrSet('class', 'task-list-item-checkbox');
    checkbox.attrSet('type', 'checkbox');
    checkbox.attrSet('disabled', '');
    if (marker[1] !== ' ') checkbox.attrSet('checked', '');
    inline.children?.unshift(checkbox);

    item.attrJoin('class', 'task-list-item');
    const list = findEnclosingList(tokens, index - 2);
    if (list !== null && !(list.attrGet('class') ?? '').includes('contains-task-list')) {
      list.attrJoin('class', 'contains-task-list');
    }
  }
}

function findEnclosingList(tokens: readonly Token[], itemIndex: number): Token | null {
  const item = tokens[itemIndex];
  if (item === undefined) return null;
  for (let index = itemIndex - 1; index >= 0; index -= 1) {
    const token = tokens[index];
    if (token === undefined) break;
    const isListOpen = token.type === 'bullet_list_open' || token.type === 'ordered_list_open';
    if (isListOpen && token.level === item.level - 1) return token;
  }
  return null;
}
