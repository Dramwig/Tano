import { describe, expect, it } from 'vitest';
import {
  MAX_QUEUED_MESSAGES,
  createQueuedMessage,
  dequeueQueuedMessage,
  enqueueQueuedMessage,
  queuedMessagePreview,
  removeQueuedMessage,
  reorderQueuedMessage,
  takeLastQueuedMessage,
  type AssistantDraftSnapshot,
} from './message-queue';

function draft(prompt: string, extra: Partial<AssistantDraftSnapshot> = {}): AssistantDraftSnapshot {
  return {
    prompt,
    files: [],
    selection: null,
    attachments: [],
    pluginContextKeys: [],
    promptOrigin: 'user',
    ...extra,
  };
}

describe('assistant message queue helpers', () => {
  it('enqueues and dequeues in FIFO order while cloning draft snapshots', () => {
    const files = ['f1', 'f1', 'f2'];
    const first = createQueuedMessage(draft('  第一条任务  ', { files }), 100, 'q1');
    const second = createQueuedMessage(draft('第二条任务'), 200, 'q2');
    files.push('mutated');

    expect(first.prompt).toBe('第一条任务');
    expect(first.files).toEqual(['f1', 'f2']);

    const r1 = enqueueQueuedMessage([], first);
    const r2 = enqueueQueuedMessage(r1.queue, second);
    expect(r1.added).toBe(true);
    expect(r2.queue.map(item => item.id)).toEqual(['q1', 'q2']);

    const d1 = dequeueQueuedMessage(r2.queue);
    expect(d1.item?.id).toBe('q1');
    expect(d1.queue.map(item => item.id)).toEqual(['q2']);
  });

  it('enforces the maximum queue length', () => {
    let queue = [] as ReturnType<typeof createQueuedMessage>[];
    for (let i = 0; i < MAX_QUEUED_MESSAGES; i++) {
      const res = enqueueQueuedMessage(queue, createQueuedMessage(draft(`msg-${i}`), i, `id-${i}`));
      expect(res.added).toBe(true);
      queue = res.queue;
    }
    const overflow = enqueueQueuedMessage(queue, createQueuedMessage(draft('overflow'), 999, 'id-overflow'));
    expect(overflow.added).toBe(false);
    expect(overflow.queue).toHaveLength(MAX_QUEUED_MESSAGES);
  });

  it('removes by id and takes the last queued message', () => {
    const q = [
      createQueuedMessage(draft('one'), 1, 'q1'),
      createQueuedMessage(draft('two'), 2, 'q2'),
      createQueuedMessage(draft('three'), 3, 'q3'),
    ];
    const removed = removeQueuedMessage(q, 'q2');
    expect(removed.item?.id).toBe('q2');
    expect(removed.queue.map(item => item.id)).toEqual(['q1', 'q3']);

    const last = takeLastQueuedMessage(removed.queue);
    expect(last.item?.id).toBe('q3');
    expect(last.queue.map(item => item.id)).toEqual(['q1']);
  });

  it('reorders queued messages cleanly and clamps out-of-range targets', () => {
    const q = [
      createQueuedMessage(draft('one'), 1, 'q1'),
      createQueuedMessage(draft('two'), 2, 'q2'),
      createQueuedMessage(draft('three'), 3, 'q3'),
    ];
    expect(reorderQueuedMessage(q, 'q1', 2).map(item => item.id)).toEqual(['q2', 'q3', 'q1']);
    expect(reorderQueuedMessage(q, 'q3', 0).map(item => item.id)).toEqual(['q3', 'q1', 'q2']);
    expect(reorderQueuedMessage(q, 'q1', 99).map(item => item.id)).toEqual(['q2', 'q3', 'q1']);
    expect(reorderQueuedMessage(q, 'q3', -5).map(item => item.id)).toEqual(['q3', 'q1', 'q2']);
    expect(reorderQueuedMessage(q, 'q2', 1).map(item => item.id)).toEqual(['q1', 'q2', 'q3']);
    expect(reorderQueuedMessage(q, 'missing', 0).map(item => item.id)).toEqual(['q1', 'q2', 'q3']);
  });

  it('formats single-line previews for text and attachment-only queued messages', () => {
    expect(queuedMessagePreview(createQueuedMessage(draft('第一行\n\n  第二行 ')))).toBe('第一行 第二行');
    const file = new File(['abc'], 'diagram.png', { type: 'image/png' });
    const attachmentOnly = createQueuedMessage(draft('', {
      attachments: [{ id: 'a1', name: 'diagram.png', kind: 'image', mime: 'image/png', file }],
    }));
    expect(queuedMessagePreview(attachmentOnly)).toBe('diagram.png');
  });
});
