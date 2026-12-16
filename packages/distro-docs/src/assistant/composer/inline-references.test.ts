import { describe, expect, it } from 'vitest';
import {
  appendInlineReferences,
  findInlineReferences,
  indexInlineTargets,
  insertInlineReference,
  padInlineReferences,
  paddedInlineRanges,
  REFERENCE_PAD,
  removeInlineReferences,
  splitInlineReferences,
  type InlineReferenceTarget,
} from './inline-references';

const targets: InlineReferenceTarget[] = [
  { kind: 'file', id: 'a', token: '@新建文档 5.md' },
  { kind: 'file', id: 'b', token: '@notes/plan.md' },
  { kind: 'file', id: 'c', token: '@notes/plan.md.bak' },
  { kind: 'plugin', id: 'p:board', token: '@board' },
];
const index = indexInlineTargets(targets);

describe('inline references', () => {
  it('finds tokens with spaces, prefers the longest match and respects boundaries', () => {
    const text = '看看 @新建文档 5.md 和 @notes/plan.md.bak，再问 @board。mail@board 不算';
    expect(findInlineReferences(text, index).map(range => range.target.id)).toEqual(['a', 'c', 'p:board']);
    expect(findInlineReferences('@notes/plan.mdx', index)).toEqual([]);
  });

  it('splits text into plain and reference segments', () => {
    const text = '测试 @board 一下';
    expect(splitInlineReferences(text, findInlineReferences(text, index))).toEqual([
      { kind: 'text', text: '测试 ' },
      { kind: 'reference', text: '@board', target: targets[3] },
      { kind: 'text', text: ' 一下' },
    ]);
  });

  it('gives every reference its own EN SPACE padding', () => {
    const P = REFERENCE_PAD;
    expect(insertInlineReference('测试', 2, 2, '@board')).toEqual({ text: `测试${P}@board${P}`, caret: 10 });
    expect(insertInlineReference('测试 ', 3, 3, '@board')).toEqual({ text: `测试${P}@board${P}`, caret: 10 });
    expect(appendInlineReferences('', ['@board'])).toBe(`${P}@board${P}`);
    expect(appendInlineReferences('总结 ', ['@board', '@notes/plan.md'])).toBe(`总结${P}@board${P}${P}@notes/plan.md${P}`);
    // 手打的引用：普通空格变成内边距，缺的补上，相邻引用各占一份。
    const typed = '@board @notes/plan.md 的内容';
    const padded = padInlineReferences(typed, findInlineReferences(typed, index));
    expect(padded.text).toBe(`${P}@board${P}${P}@notes/plan.md${P}的内容`);
    expect(padded.map(6)).toBe(7);
    expect(padInlineReferences(padded.text, findInlineReferences(padded.text, index)).text).toBe(padded.text);
    const ranges = paddedInlineRanges(padded.text, findInlineReferences(padded.text, index));
    expect(ranges.map(range => [range.start, range.end])).toEqual([[0, 8], [8, 24]]);
    expect(removeInlineReferences(padded.text, [ranges[0]!])).toBe(`${P}@notes/plan.md${P}的内容`);
  });
});
