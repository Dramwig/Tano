// SPDX-License-Identifier: Apache-2.0
import type { CapabilityCaller } from '@tano.page/kernel';
import {
  CONVERSATION_WINDOW, isViewState, type ConversationIntents, type ConversationMessage,
  type ConversationSnapshot, type Json,
} from '@tano.page/protocol/assistant-conversation';
import { sampleConversation } from './sample';

export interface SeedChatIntents {
  send(text: string): Promise<string>;
  stop(): void;
}

const denied = (reason: string) => ({ ok: false, reason });
const ok = { ok: true };
const unavailable = () => denied('种子会话没有此能力');
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
const chunk = (body: string | undefined, offset: number) => {
  if (body === undefined || !Number.isSafeInteger(offset) || offset < 0 || offset > body.length) throw new Error('片段位置无效');
  const text = body.slice(offset, offset + 2048);
  return { text, next: offset + text.length < body.length ? offset + text.length : null };
};

interface RecordMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
}

function project({ id, role, text }: RecordMessage): ConversationMessage {
  const visible = text.slice(0, 1536);
  const escaped = visible.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return { id, role, parts: [{ kind: 'text', text: visible, html: '<pre>' + escaped + '</pre>', truncated: visible.length < text.length }] };
}

export function createSeedSession(intents: SeedChatIntents, confirm: (text: string) => boolean) {
  const history: RecordMessage[] = [];
  const pending: string[] = [];
  const attempts: number[] = [];
  const subscribers = new Set<() => void>();
  let destroyed = false;
  let running = false;
  let stopping = false;
  let revision = 0;
  let draft = '';
  let draftVersion = 0;
  let viewState: Json = null;
  let sequence = 0;
  let sessionId = crypto.randomUUID();
  let scheduled: ReturnType<typeof setTimeout> | undefined;

  function changed() {
    revision++;
    if (destroyed) return;
    scheduled ??= setTimeout(() => {
      scheduled = undefined;
      subscribers.forEach(publish => publish());
    }, 25);
  }

  function page(end: number, budget: number) {
    const messages: ConversationMessage[] = [];
    for (let i = end - 1; i >= 0 && messages.length < CONVERSATION_WINDOW; i--) {
      const entry = project(history[i]);
      budget -= bytes(entry) + 1;
      if (budget < 0) break;
      messages.unshift(entry);
    }
    return messages;
  }

  function snapshot(): ConversationSnapshot {
    const state: ConversationSnapshot = {
      protocol: 1, revision, session: { id: sessionId, title: '生成工具' }, readOnly: false, locale: 'zh-CN',
      run: { state: stopping ? 'stopping' : running ? 'running' : 'idle', canStop: running && !stopping, queued: pending.length },
      draft: { text: draft.slice(0, 2048), mentions: [], ...(draft.length > 2048 && { continuation: String(draftVersion) }) },
      messages: [], hasEarlier: false, starters: [], viewState,
    };
    state.messages = page(history.length, 56000 - bytes(state));
    state.hasEarlier = state.messages.length < history.length;
    return state;
  }

  function subscribe(caller: CapabilityCaller, emit: (name: string, value: unknown) => void) {
    const publish = () => {
      if (!destroyed && !caller.signal.aborted && caller.phase === 'active') emit('conversation.snapshot', snapshot());
    };
    subscribers.add(publish);
    changed();
    return () => subscribers.delete(publish);
  }

  function append(role: RecordMessage['role'], text: string) {
    history.push({ role, text, id: String(++sequence) });
    changed();
  }

  function clearQueue() {
    if (!pending.length) return;
    pending.length = 0;
    changed();
  }

  async function drain() {
    if (running || destroyed) return;
    running = true;
    try {
      while (!destroyed && pending.length) {
        const prompt = pending.shift()!;
        append('user', prompt);
        let answer: string;
        try { answer = await intents.send(prompt); }
        catch { answer = '请求未完成，请检查模型授权、预算与工具链。'; }
        if (destroyed) return;
        append('assistant', stopping ? '已停止。' : answer);
        stopping = false;
      }
    } finally {
      running = stopping = false;
      changed();
    }
  }

  function forCaller(caller: CapabilityCaller) {
    if (caller.manifest.id !== 'agent.chat' || caller.manifest.domain !== 'sandboxed' ||
        !caller.manifest.requires?.some(r => r.name === 'assistant.conversation' && r.config !== undefined)) {
      throw new Error('仅已绑定的对话界面可访问会话');
    }
    let transfer: { key: string; text: string; version: number } | undefined;
    function live() {
      caller.signal.throwIfAborted();
      if (destroyed || caller.phase !== 'active') throw new Error('对话界面未启用');
    }
    const valid = (text: string, ids: string[]) => typeof text === 'string' && text.length <= 512000 && Array.isArray(ids) && ids.length === 0;
    const api: ConversationIntents & { snapshot(): ConversationSnapshot } = {
      snapshot() {
        if (caller.phase === 'candidate') return sampleConversation();
        live();
        return snapshot();
      },
      setDraft(text, ids) {
        live();
        if (!valid(text, ids)) return denied('无效草稿或引用');
        draftVersion++;
        draft = text;
        changed();
        return ok;
      },
      readDraft(key, offset) {
        live();
        if (key !== String(draftVersion)) throw new Error('草稿已变化');
        return chunk(draft, offset);
      },
      writeDraftChunk(key, offset, text) {
        live();
        if (typeof key !== 'string' || !key || key.length > 128 || typeof text !== 'string' || text.length > 2048) return denied('无效草稿片段');
        if (offset === 0) transfer = { key, text: '', version: draftVersion };
        if (!transfer || transfer.key !== key || transfer.text.length !== offset || offset + text.length > 512000) return denied('无效草稿片段');
        transfer.text += text;
        return ok;
      },
      finishDraft(key, method, ids) {
        live();
        const copy = transfer;
        transfer = undefined;
        if (!copy || key !== copy.key || draftVersion !== copy.version) return denied('草稿已变化');
        if (method === 'setDraft') return api.setDraft(copy.text, ids);
        if (method === 'send') return api.send(copy.text, ids);
        return unavailable();
      },
      send(text, ids) {
        live();
        if (!valid(text, ids) || !text.trim()) return denied('请提供目标文本');
        const now = Date.now();
        while (attempts.length && now - attempts[0] >= 60000) attempts.shift();
        if (attempts.length >= 6 || pending.length >= 5) return denied('请求过多，请稍后再试');
        attempts.push(now);
        // Replacing the view never grants it permission to spend the model budget.
        if (caller.manifest.origin !== 'factory' && !confirm(text)) return denied('已拒绝发送');
        live();
        pending.push(text);
        api.setDraft('', []);
        void drain();
        return ok;
      },
      stop() {
        live();
        clearQueue();
        if (running && !stopping) {
          stopping = true;
          changed();
          intents.stop();
        }
        return ok;
      },
      loadEarlier(id) {
        live();
        return page(history.findIndex(m => m.id === id), 48000);
      },
      readPart(id, index, offset) {
        live();
        return chunk(index === 0 ? history.find(m => m.id === id)?.text : undefined, offset);
      },
      setViewState(value) {
        live();
        if (!isViewState(value)) return denied('视图状态超过限制或格式错误');
        viewState = structuredClone(value);
        return ok;
      },
      newSession() {
        live();
        if (running || pending.length) return denied('已有任务正在运行');
        history.length = 0;
        sessionId = crypto.randomUUID();
        viewState = null;
        return api.setDraft('', []);
      },
      searchMentions: () => [],
      openReference: unavailable, applyProposal: unavailable, rejectProposal: unavailable,
      undoProposal: unavailable, openProposal: unavailable, answerQuestion: unavailable,
    };
    return api;
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    clearTimeout(scheduled);
    subscribers.clear();
    pending.length = history.length = 0;
    draft = '';
    viewState = null;
    if (running && !stopping) intents.stop();
  }
  return { forCaller, subscribe, prepare: async () => {}, clearQueue, destroy };
}
