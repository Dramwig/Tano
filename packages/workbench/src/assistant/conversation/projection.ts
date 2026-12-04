// SPDX-License-Identifier: Apache-2.0
import type { AssistantMessage, AssistantProposal } from '@tano/protocol';
import type { ConversationMessage, ConversationPart } from '@tano/protocol/assistant-conversation';
import { assistantToolLabel } from '../results';

const encoder = new TextEncoder();
export const wireBytes = (value: unknown) => encoder.encode(JSON.stringify(value)).length;
export function proposalPart(p: AssistantProposal, custom: boolean, canWrite: boolean, undone: boolean): ConversationPart {
  const before = p.preview?.before ?? p.applied?.before ?? p.base;
  const after = p.preview?.after ?? p.applied?.after ?? p.content;
  return { kind: 'proposal', id: p.id, category: p.kind, title: p.path.slice(0, 1024),
    summary: p.reason.slice(0, 1024), custom, status: undone ? 'undone' : p.status === 'applied' || p.status === 'rejected' ? p.status : 'pending',
    changes: custom ? [] : [{ path: p.path.slice(0, 1024), before: before.slice(0, 600), after: after.slice(0, 600), truncated: before.length > 600 || after.length > 600 }],
    canApply: canWrite && p.status === 'ready' && !p.suggestionGroupId, canUndo: canWrite && !undone && !!p.applied };
}
export function projectMessage(m: AssistantMessage, render: (s: string) => string, proposal: (p: AssistantProposal) => ConversationPart): ConversationMessage {
  const parts: ConversationPart[] = [];
  if (m.content) {
    let text = m.content.slice(0, 2000);
    let html = render(text);
    while (text.length && wireBytes({ text, html }) > 12000) {
      text = text.slice(0, Math.floor(text.length / 2));
      html = render(text);
    }
    parts.push({ kind: 'text', text, html, truncated: text.length < m.content.length });
    for (const match of m.content.matchAll(/!\[([^\]]{0,200})\]\((data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]{1,8000})\)/g)) {
      parts.push({ kind: 'image', alt: match[1], url: match[2] });
    }
  }
  for (const [index, tool] of (m.activity ?? []).entries()) {
    if (tool.kind !== 'tool') continue;
    parts.push({ kind: 'tool', id: m.id + '-' + index, label: assistantToolLabel(tool.name), status: tool.status,
      summary: m.toolResults?.[tool.resultIndex ?? -1]?.error?.slice(0, 512) ?? '' });
  }
  for (const p of m.proposals ?? []) parts.push(proposal(p));
  for (const q of m.userInputs ?? []) parts.push({ kind: 'question', id: q.id, status: q.status,
    questions: q.questions.map(item => ({ id: item.id, title: item.question, options: item.options ?? [], multiple: item.multiple === true })) });
  if (m.error) parts.push({ kind: 'notice', level: 'error', text: m.error.slice(0, 1024) });
  const result: ConversationMessage = { id: m.id, role: m.role, parts: [] };
  let bytes = wireBytes(result);
  for (const part of parts) {
    bytes += wireBytes(part) + 1;
    if (bytes > 24000 || result.parts.length >= 127) {
      result.parts.push({ kind: 'notice', level: 'info', text: '其余内容可在出厂界面查看' });
      break;
    }
    result.parts.push(part);
  }
  return result;
}
