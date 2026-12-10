import { describe, expect, it } from 'vitest';
import { buildConflictSegments, resolveConflictSegments } from './conflict-merge';

describe('buildConflictSegments & resolveConflictSegments', () => {
  it('auto-merges non-overlapping edits and isolates overlapping hunks', () => {
    const base = 'line 1\nline 2\nline 3\nline 4\nline 5\n';
    const ours = 'line 1 (ours)\nline 2\nline 3 (ours conflict)\nline 4\nline 5\n';
    const theirs = 'line 1\nline 2\nline 3 (theirs conflict)\nline 4\nline 5 (theirs)\n';

    const { segments, conflictCount } = buildConflictSegments(base, ours, theirs);
    expect(conflictCount).toBe(1);
    expect(segments).toHaveLength(3);
    expect(segments[0]).toEqual({
      kind: 'context',
      lines: ['line 1 (ours)\n', 'line 2\n'],
    });
    expect(segments[1]).toMatchObject({
      kind: 'conflict',
      id: 'conflict-0',
      ours: ['line 3 (ours conflict)\n'],
      theirs: ['line 3 (theirs conflict)\n'],
    });
    expect(segments[2]).toEqual({
      kind: 'context',
      lines: ['line 4\n', 'line 5 (theirs)\n'],
    });

    expect(resolveConflictSegments(segments, { 'conflict-0': 'ours' })).toBe(
      'line 1 (ours)\nline 2\nline 3 (ours conflict)\nline 4\nline 5 (theirs)\n',
    );
    expect(resolveConflictSegments(segments, { 'conflict-0': 'theirs' })).toBe(
      'line 1 (ours)\nline 2\nline 3 (theirs conflict)\nline 4\nline 5 (theirs)\n',
    );
    expect(resolveConflictSegments(segments, { 'conflict-0': 'both' })).toBe(
      'line 1 (ours)\nline 2\nline 3 (ours conflict)\nline 3 (theirs conflict)\nline 4\nline 5 (theirs)\n',
    );
  });

  it('handles multiple independent conflict hunks in one document', () => {
    const base = 'a\nb\nc\nd\n';
    const ours = 'a-ours\nb\nc\nd-ours\n';
    const theirs = 'a-theirs\nb\nc\nd-theirs\n';

    const { segments, conflictCount } = buildConflictSegments(base, ours, theirs);
    expect(conflictCount).toBe(2);
    expect(
      resolveConflictSegments(segments, {
        'conflict-0': 'ours',
        'conflict-1': 'theirs',
      }),
    ).toBe('a-ours\nb\nc\nd-theirs\n');
  });

  it('inserts a newline when keeping both sides without trailing newlines', () => {
    const base = 'hello';
    const ours = 'hello ours';
    const theirs = 'hello theirs';

    const { segments, conflictCount } = buildConflictSegments(base, ours, theirs);
    expect(conflictCount).toBe(1);
    expect(resolveConflictSegments(segments, { 'conflict-0': 'both' })).toBe(
      'hello ours\nhello theirs',
    );
  });

  it('falls back to a whole-document conflict hunk when diff limits are exceeded', () => {
    const base = 'a\nb\nc\n';
    const ours = 'x\ny\nz\n';
    const theirs = 'p\nq\nr\n';
    const { segments, conflictCount } = buildConflictSegments(base, ours, theirs, {
      timeout: 0,
      maxEditLength: 0,
    });
    expect(conflictCount).toBe(1);
    expect(segments).toEqual([
      {
        kind: 'conflict',
        id: 'conflict-0',
        base: ['a\n', 'b\n', 'c\n'],
        ours: ['x\n', 'y\n', 'z\n'],
        theirs: ['p\n', 'q\n', 'r\n'],
      },
    ]);
  });

  it('throws if a conflict hunk has no chosen resolution', () => {
    const { segments } = buildConflictSegments('a\n', 'b\n', 'c\n');
    expect(() => resolveConflictSegments(segments, {})).toThrow(/Unresolved conflict hunk/);
  });
});
