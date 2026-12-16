import { expect, it } from 'vitest';
import type { FileEntry } from '@tano.page/protocol';
import { indexFileTree, withFileTreeDropPreview } from './file-tree-model';

function entry(id: string, path: string): FileEntry {
  return { id, path, name: path.split('/').at(-1)!, kind: 'file', size: 0, modified: 0 };
}

it('adds sorted drop slots without changing the workspace index or unrelated folder lists', () => {
  const note = entry('note', 'target/note-10.md');
  const other = entry('other', 'other/note.md');
  const slot = entry('drop-preview:target:other', 'target/note-2.md');
  const base = indexFileTree([note, other]);

  const folders = withFileTreeDropPreview(base, [slot]);

  expect(folders.get('target')).toEqual([slot, note]);
  expect(folders.get('other')).toBe(base.get('other'));
  expect(base.get('target')).toEqual([note]);
  expect(withFileTreeDropPreview(base, [])).toBe(base);
});
