import type MarkdownIt from 'markdown-it';
import type { StateCore, Token } from 'markdown-it';
import type { ProtectedMath } from './math-placeholders';
import { asRenderState } from './render-state';

/** Token types for math, as children of an inline token. `content` is the math body. */
export const MATH_INLINE = 'math_inline';
export const MATH_DISPLAY = 'math_display';

/**
 * The core rule that undoes {@link protectMath} after parsing. A placeholder that ended up in
 * running text becomes a math token; one that ended up anywhere else — a code span or block, a
 * link destination, an image description — was not math after all, and gets its source back.
 */
export function restoreMath(state: StateCore): void {
  const { math } = asRenderState(state.env);
  for (const token of state.tokens) {
    if (token.type === 'fence' || token.type === 'code_block') {
      token.content = math.restore(token.content);
      token.info = math.restore(token.info);
    } else if (token.type === 'inline' && token.children !== null) {
      token.content = math.restore(token.content);
      token.children = restoreInlineTokens(token.children, math, state);
    }
  }
}

function restoreInlineTokens(children: Token[], math: ProtectedMath, state: StateCore): Token[] {
  const restored: Token[] = [];
  for (const child of children) {
    if (child.type === 'text') {
      for (const part of math.split(child.content)) {
        const isText = typeof part === 'string';
        const type = isText ? 'text' : part.display === 'display' ? MATH_DISPLAY : MATH_INLINE;
        const token = new state.Token(type, '', 0);
        token.level = child.level;
        token.content = isText ? part : part.body;
        if (!isText) token.markup = part.display === 'display' ? '$$' : '$';
        restored.push(token);
      }
      continue;
    }
    if (child.type === 'code_inline') {
      child.content = math.restore(child.content);
    } else if (child.type === 'link_open' || child.type === 'image') {
      restoreAttributes(child, math, state.md);
      child.content = math.restore(child.content);
      // An image's children are its description, which is rendered as plain text.
      for (const described of child.children ?? []) {
        described.content = math.restore(described.content);
      }
    }
    restored.push(child);
  }
  return restored;
}

function restoreAttributes(token: Token, math: ProtectedMath, md: MarkdownIt): void {
  for (const attribute of token.attrs ?? []) {
    const [name, value] = attribute;
    const restored = math.restore(value);
    if (restored === value) continue;
    // Destinations were normalised with the placeholder in them; redo that for the real text.
    attribute[1] = name === 'href' || name === 'src' ? md.normalizeLink(restored) : restored;
  }
}
