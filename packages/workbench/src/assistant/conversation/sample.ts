// SPDX-License-Identifier: Apache-2.0
import type { ConversationSnapshot } from '@tano.page/protocol/assistant-conversation';

export const sampleUser = '样例用户：整理会议笔记';
export const sampleReply = '样例助手：已整理摘要';
export function sampleConversation(): ConversationSnapshot {
  return {
    protocol: 1, revision: 0, session: { id: 'sample', title: '样例会话' },
    run: { state: 'idle', queued: 0, canStop: false }, locale: 'zh-CN', readOnly: false,
    draft: { text: '', mentions: [] }, starters: [], viewState: null, hasEarlier: false,
    messages: [
      { id: 'sample-user', role: 'user', parts: [{ kind: 'text', text: sampleUser, html: '<p>' + sampleUser + '</p>', truncated: false }] },
      { id: 'sample-assistant', role: 'assistant', parts: [
        { kind: 'text', text: sampleReply, html: '<p>' + sampleReply + '</p>', truncated: false },
        { kind: 'tool', id: 'sample-call', label: '读取文件', status: 'succeeded', summary: '会议.md' },
        { kind: 'proposal', id: 'sample-proposal', category: 'edit', title: '会议.md', summary: '整理标题',
          custom: false, status: 'pending', changes: [{ path: '会议.md', before: '会议', after: '# 会议', truncated: false }], canApply: true, canUndo: false },
        { kind: 'question', id: 'sample-input', status: 'pending',
          questions: [{ id: 'format', title: '选择格式', options: ['列表', '段落'], multiple: false }] },
      ] },
    ],
  };
}
