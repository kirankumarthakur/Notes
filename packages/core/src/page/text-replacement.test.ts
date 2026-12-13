import { describe, expect, it } from 'vitest';
import { createSeededRandom } from '../testing/seeded-random';
import { textReplacement } from './text-replacement';

function apply(before: string, after: string): string {
  const replacement = textReplacement(before, after);
  if (replacement === null) {
    return before;
  }
  return (
    before.slice(0, replacement.index) +
    replacement.insertedText +
    before.slice(replacement.index + replacement.deleteCount)
  );
}

describe('textReplacement', () => {
  it('is null for equal strings', () => {
    expect(textReplacement('same', 'same')).toBeNull();
    expect(textReplacement('', '')).toBeNull();
  });

  it('confines the edit to what changed', () => {
    expect(textReplacement('hello world', 'hello brave world')).toEqual({
      index: 6,
      deleteCount: 0,
      insertedText: 'brave ',
    });
    expect(textReplacement('hello brave world', 'hello world')).toEqual({
      index: 6,
      deleteCount: 6,
      insertedText: '',
    });
    expect(textReplacement('abc', 'axc')).toEqual({ index: 1, deleteCount: 1, insertedText: 'x' });
    expect(textReplacement('', 'new')).toEqual({ index: 0, deleteCount: 0, insertedText: 'new' });
    expect(textReplacement('old', '')).toEqual({ index: 0, deleteCount: 3, insertedText: '' });
  });

  it('handles repeated characters around the edit', () => {
    expect(apply('aaa', 'aaaa')).toBe('aaaa');
    expect(apply('aaaa', 'aa')).toBe('aa');
    expect(apply('abab', 'ab')).toBe('ab');
  });

  it('never splits a surrogate pair', () => {
    // Both emoji start with the same high surrogate (U+D83D).
    expect(textReplacement('a😀b', 'a😁b')).toEqual({
      index: 1,
      deleteCount: 2,
      insertedText: '😁',
    });
    // These two share only their low surrogate (U+DE00).
    expect(textReplacement('a😀b', 'a𝘀b')).toEqual({
      index: 1,
      deleteCount: 2,
      insertedText: '𝘀',
    });
  });

  it('always produces the target, for random edits', () => {
    const random = createSeededRandom(99);
    const pieces = ['a', 'b', ' ', '😀', '😁', '𝘀', 'é', '\n', 'ab'];
    const randomText = (): string => {
      let text = '';
      for (let length = random.integer(8); length > 0; length -= 1) {
        text += random.pick(pieces);
      }
      return text;
    };
    for (let round = 0; round < 2000; round += 1) {
      const before = randomText();
      const after = random.chance(0.5) ? before + randomText() : randomText() + before.slice(1);
      expect(apply(before, after)).toBe(after);
      const replacement = textReplacement(before, after);
      if (replacement !== null) {
        const kept = before.slice(0, replacement.index);
        const tail = before.slice(replacement.index + replacement.deleteCount);
        expect(/[\ud800-\udbff]$/.test(kept)).toBe(false);
        expect(/^[\udc00-\udfff]/.test(tail)).toBe(false);
      }
    }
  });
});
