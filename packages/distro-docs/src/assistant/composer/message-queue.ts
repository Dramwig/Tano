import type { AssistantDraftAttachment } from '../context/attachments';
import type { AssistantPromptOrigin } from '../language';

export const MAX_QUEUED_MESSAGES = 20;

export interface AssistantDraftSelection {
  fileId: string;
  text: string;
  from?: number;
  to?: number;
}

export interface AssistantDraftSnapshot {
  prompt: string;
  files: string[];
  selection: AssistantDraftSelection | null;
  attachments: AssistantDraftAttachment[];
  pluginContextKeys: string[];
  promptOrigin: AssistantPromptOrigin;
}

export interface AssistantQueuedMessage extends AssistantDraftSnapshot {
  id: string;
  createdAt: number;
}

export function hasDraftContent(draft: Pick<AssistantDraftSnapshot, 'prompt' | 'attachments'>): boolean {
  return !!(draft.prompt.trim() || draft.attachments.length);
}

export function cloneDraftSnapshot(draft: AssistantDraftSnapshot): AssistantDraftSnapshot {
  return {
    prompt: draft.prompt.trim(),
    files: [...new Set(draft.files)],
    selection: draft.selection ? { ...draft.selection } : null,
    attachments: [...draft.attachments],
    pluginContextKeys: [...new Set(draft.pluginContextKeys)],
    promptOrigin: draft.promptOrigin,
  };
}

export function createQueuedMessage(
  draft: AssistantDraftSnapshot,
  now = Date.now(),
  id: string = crypto.randomUUID(),
): AssistantQueuedMessage {
  return {
    id,
    createdAt: now,
    ...cloneDraftSnapshot(draft),
  };
}

export function enqueueQueuedMessage(
  queue: readonly AssistantQueuedMessage[],
  item: AssistantQueuedMessage,
  limit = MAX_QUEUED_MESSAGES,
): { queue: AssistantQueuedMessage[]; added: boolean } {
  if (queue.length >= limit) {
    return { queue: [...queue], added: false };
  }
  return { queue: [...queue, item], added: true };
}

export function dequeueQueuedMessage(
  queue: readonly AssistantQueuedMessage[],
): { item: AssistantQueuedMessage | undefined; queue: AssistantQueuedMessage[] } {
  if (!queue.length) return { item: undefined, queue: [] };
  const [item, ...rest] = queue;
  return { item, queue: rest };
}

export function removeQueuedMessage(
  queue: readonly AssistantQueuedMessage[],
  id: string,
): { item: AssistantQueuedMessage | undefined; queue: AssistantQueuedMessage[] } {
  const index = queue.findIndex(entry => entry.id === id);
  if (index < 0) return { item: undefined, queue: [...queue] };
  const next = [...queue];
  const [item] = next.splice(index, 1);
  return { item, queue: next };
}

export function takeLastQueuedMessage(
  queue: readonly AssistantQueuedMessage[],
): { item: AssistantQueuedMessage | undefined; queue: AssistantQueuedMessage[] } {
  if (!queue.length) return { item: undefined, queue: [] };
  const next = [...queue];
  const item = next.pop();
  return { item, queue: next };
}

export function reorderQueuedMessage(
  queue: readonly AssistantQueuedMessage[],
  id: string,
  toIndex: number,
): AssistantQueuedMessage[] {
  const fromIndex = queue.findIndex(entry => entry.id === id);
  if (fromIndex < 0 || queue.length < 2) return [...queue];
  const clamped = Math.max(0, Math.min(queue.length - 1, Math.trunc(toIndex)));
  if (fromIndex === clamped) return [...queue];
  const next = [...queue];
  const [item] = next.splice(fromIndex, 1);
  next.splice(clamped, 0, item!);
  return next;
}

export function queuedMessagePreview(item: AssistantQueuedMessage): string {
  const normalized = item.prompt.replace(/\s+/g, ' ').trim();
  if (normalized) return normalized;
  if (item.attachments.length === 1) return item.attachments[0]!.name;
  if (item.attachments.length > 1) return `${item.attachments[0]!.name} (+${item.attachments.length - 1})`;
  return '';
}
