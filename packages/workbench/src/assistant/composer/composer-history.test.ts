import { describe, expect, it } from 'vitest';
import { createComposerHistory } from './composer-history';

describe('composer-history', () => {
  it('coalesces continuous typing across long delays (like key repeat) into one undo step', () => {
    let clock = 1000;
    const history = createComposerHistory('', { now: () => clock });

    history.record({ text: '1', start: 1, end: 1 }, 'insert');
    clock += 900; // exceeds Windows key-repeat initial delay
    history.record({ text: '11', start: 2, end: 2 }, 'insert');
    clock += 1500;
    history.record({ text: '111111', start: 6, end: 6 }, 'insert');

    expect(history.canUndo()).toBe(true);
    expect(history.undo()).toEqual({ text: '', start: 0, end: 0 });
    expect(history.canUndo()).toBe(false);
    expect(history.canRedo()).toBe(true);
    expect(history.redo()).toEqual({ text: '111111', start: 6, end: 6 });
    expect(history.canRedo()).toBe(false);
  });

  it('splits undo steps on caret move, direction change, newlines, and discrete operations', () => {
    const history = createComposerHistory('');

    history.record({ text: 'hello', start: 5, end: 5 }, 'insert');
    // Moving caret breaks coalescing
    history.syncSelection(2, 2);
    history.record({ text: 'hexllo', start: 3, end: 3 }, 'insert');
    // Discrete operation (e.g. mention completion) breaks coalescing
    history.record({ text: 'hexllo @doc.md ', start: 15, end: 15 }, 'discrete');

    expect(history.undo()).toEqual({ text: 'hexllo', start: 3, end: 3 });
    expect(history.undo()).toEqual({ text: 'hello', start: 2, end: 2 });
    expect(history.undo()).toEqual({ text: '', start: 0, end: 0 });
    expect(history.undo()).toBeNull();
  });

  it('truncates redo branch after recording a new edit following undo', () => {
    const history = createComposerHistory('@a.md ');
    history.record({ text: '@a.md @b.md ', start: 12, end: 12 }, 'discrete');
    history.record({ text: '@a.md ', start: 6, end: 6 }, 'discrete');

    expect(history.undo()).toEqual({ text: '@a.md @b.md ', start: 12, end: 12 });
    history.record({ text: '@a.md @b.md 帮我总结', start: 16, end: 16 }, 'insert');
    expect(history.canRedo()).toBe(false);
    expect(history.undo()).toEqual({ text: '@a.md @b.md ', start: 12, end: 12 });
  });

  it('preserves updated selection before discrete edits and enforces limit', () => {
    const history = createComposerHistory('hello world', { limit: 3 });
    history.syncSelection(5, 5);
    history.record({ text: 'hello! world', start: 6, end: 6 }, 'discrete');
    expect(history.undo()).toEqual({ text: 'hello world', start: 5, end: 5 });

    history.record({ text: '1', start: 1, end: 1 }, 'discrete');
    history.record({ text: '2', start: 1, end: 1 }, 'discrete');
    history.record({ text: '3', start: 1, end: 1 }, 'discrete');
    expect(history.undo()?.text).toBe('2');
    expect(history.undo()?.text).toBe('1');
    expect(history.undo()).toBeNull();
  });

  it('amends the current step without adding one', () => {
    const history = createComposerHistory('');
    history.record({ text: 'a', start: 1, end: 1 }, 'insert');
    history.amend({ text: 'a!', start: 2, end: 2 });
    expect(history.current()).toEqual({ text: 'a!', start: 2, end: 2 });
    expect(history.undo()?.text).toBe('');
    expect(history.redo()?.text).toBe('a!');
  });
});
