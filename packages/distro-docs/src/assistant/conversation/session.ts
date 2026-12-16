// SPDX-License-Identifier: Apache-2.0
import { SANDBOX_LIMITS, type CapabilityCaller } from '@tano.page/kernel';
import type { Pinia } from 'pinia';
import { watch } from 'vue';
import { isDataTableFilePath, parseAssistantAnswers, type AssistantProposal } from '@tano.page/protocol';
import { CONVERSATION_WINDOW, isViewState, type ConversationMention, type ConversationIntents,
  type ConversationMessage, type ConversationSnapshot, type ConversationPatch } from '@tano.page/protocol/assistant-conversation';
import { t, uiLocale } from '@tano.page/workbench/i18n/i18n';
import { useWorkbenchRuntime, resolveAssistantExtension } from '@tano.page/workbench/runtime';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { useAssistantStore } from '../store';
import { assistantCopy } from '../language';
import { welcomeStarters } from '../composer/welcome-starters';
import { isAssistantFile } from '../context/files';
import type { ConversationChrome } from './host';
import { projectMessage, proposalPart, wireBytes } from './projection';
import { sampleConversation } from './sample';

const SEND_LIMIT = 6;
const ANSWER_LIMIT = 20;
const EVENT_BYTES = 57000;
const denied = (reason: string) => ({ ok: false, reason });
export function createConversationSession(pinia: Pinia, chrome: ConversationChrome) {
  const store = useAssistantStore(pinia);
  const workspace = useWorkspaceStore(pinia);
  const runtime = useWorkbenchRuntime(pinia);
  const rate = { send: [] as number[], answer: [] as number[] };
  function canUndo(p: AssistantProposal) {
    if (p.undone || !p.applied || p.status !== 'applied') return false;
    if (p.kind === 'plugin' || p.kind === 'extension') return !!resolveAssistantExtension(runtime)?.canUndoProposal?.(p);
    return p.kind === 'edit' || (p.kind === 'create' && !isDataTableFilePath(p.path));
  }
  let revision = 0;
  let renderer: Awaited<ReturnType<typeof import('@tano.page/editor/headless').createHeadlessMarkdown>> | undefined;
  const rendered = new Map<string, string>();
  async function prepare() {
    renderer ??= await (await import('@tano.page/editor/headless')).createHeadlessMarkdown();
  }
  function render(text: string) {
    const cached = rendered.get(text);
    if (cached !== undefined) return cached;
    let html: string;
    try { html = renderer!.renderSafeHtml(text); }
    catch { const element = document.createElement('p'); element.textContent = text; html = element.outerHTML; }
    if (rendered.size >= 100) rendered.delete(rendered.keys().next().value!);
    rendered.set(text, html);
    return html;
  }
  function current() {
    return workspace.workspace && store.session?.workspaceId === workspace.workspace.id ? store.session : null;
  }
  function mentions(): ConversationMention[] {
    const files: ConversationMention[] = (workspace.workspace?.files ?? []).filter(f => f.kind === 'file' && isAssistantFile(f.path))
      .map(f => ({ id: f.id, title: f.name, path: f.path, type: 'file' }));
    return files.concat(workspace.pluginContextProviders.map(p => ({ id: p.key, title: p.provider.label, path: p.key, type: 'plugin' })));
  }
  function messages(end: number, budget: number) {
    const source = current()?.messages ?? [];
    const projected = [];
    let bytes = 0;
    for (let i = end - 1; i >= Math.max(0, end - CONVERSATION_WINDOW); i--) {
      const m = projectMessage(source[i], render, p => proposalPart(p, !!resolveAssistantExtension(runtime)?.proposalCard?.(p),
        !workspace.workspace?.readOnly && !store.busy && !store.applying, canUndo(p)));
      bytes += wireBytes(m) + 1;
      if (bytes > budget) break;
      projected.unshift(m);
    }
    return projected;
  }
  let draftKey = '';
  let previousDraft = '';
  let draftSession = '';
  function projectDraft(sessionId: string, selected: ConversationMention[]) {
    if (previousDraft !== store.prompt || draftSession !== sessionId) {
      previousDraft = store.prompt;
      draftSession = sessionId;
      draftKey = crypto.randomUUID();
    }
    const text = store.prompt;
    return text.length <= 2048 ? { text, mentions: selected } :
      { text: text.slice(0, 2048), mentions: selected, continuation: draftKey };
  }
  function statusMessage(): ConversationMessage | undefined {
    const parts: ConversationMessage['parts'] = [];
    function notice(level: 'info' | 'error', text?: string) {
      if (text) parts.push({ kind: 'notice', level, text: text.slice(0, 1024) });
    }
    notice('error', store.error);
    if (store.modelsError !== store.error) notice('error', store.modelsError);
    const check = store.connectionCheckResults[store.connectionId];
    if (check?.checkedAt) notice(check.failed ? 'error' : 'info', check.message);
    for (const item of store.connectionQuotaResults[store.connectionId]?.result.items.slice(0, 4) ?? []) {
      const amounts = [item.remaining !== undefined && '剩余 ' + item.remaining,
        item.used !== undefined && '已用 ' + item.used, item.total !== undefined && '总计 ' + item.total].filter(Boolean);
      if (amounts.length) notice('info', item.label + ' · ' + amounts.join(' / ') + ' ' + item.unit);
    }
    if (parts.length) return { id: 'host-notices/' + (current()?.id ?? ''), role: 'assistant', parts };
  }
  function snapshot(): ConversationSnapshot {
    const s = current();
    const attached = new Set([...store.files, ...store.pluginContextKeys]);
    const starters = [...welcomeStarters(workspace.active ? 'document' : 'workspace', assistantCopy(uiLocale.value).starters, t),
      ...(resolveAssistantExtension(runtime)?.starters?.({ demo: store.demo }) ?? []).filter(x => !x.requiresActiveDocument || workspace.active)];
    const result: ConversationSnapshot = { protocol: 1, revision, locale: uiLocale.value, readOnly: !!workspace.workspace?.readOnly,
      session: { id: s?.id ?? '', title: s?.title.slice(0, 1024) ?? '' },
      run: { state: store.stopping ? 'stopping' : store.busy ? 'running' : 'idle', queued: store.queuedMessages.length, canStop: store.busy && !store.stopping },
      draft: projectDraft(s?.id ?? '', mentions().filter(x => attached.has(x.id)).slice(0, 32)),
      messages: [], hasEarlier: false, starters: starters.slice(0, 16).map(x => ({ id: x.id, title: x.label, prompt: x.prompt.slice(0, 1024) })),
      viewState: chrome.states.get(s?.id ?? '') ?? null };
    while (wireBytes(result) > 32000 && result.starters.length) result.starters.pop();
    while (wireBytes(result) > 32000 && result.draft.mentions.length) result.draft.mentions.pop();
    const status = statusMessage();
    result.messages = messages(s?.messages.length ?? 0, EVENT_BYTES - wireBytes(result) - (status ? wireBytes(status) + 1 : 0));
    if (status && result.messages.length === CONVERSATION_WINDOW) result.messages.shift();
    result.hasEarlier = result.messages.length < (s?.messages.length ?? 0);
    if (status) result.messages.push(status);
    return result;
  }
  function subscribe(caller: CapabilityCaller, emit: (name: string, value: unknown) => void) {
    let last: ConversationSnapshot | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function publish() {
      timer = undefined;
      if (caller.signal.aborted || caller.phase !== 'active') return;
      const next = snapshot();
      next.revision = ++revision;
      const meta = ({ messages, revision, run, draft, ...stable }: ConversationSnapshot) => JSON.stringify(stable);
      if (!last || meta(last) !== meta(next)) emit('conversation.snapshot', next);
      else {
        const ops: ConversationPatch['operations'] = [];
        const old = new Map(last.messages.map(m => [m.id, JSON.stringify(m)]));
        for (const m of next.messages) {
          if (old.get(m.id) !== JSON.stringify(m)) ops.push({ op: 'upsert', message: m });
          old.delete(m.id);
        }
        for (const id of old.keys()) ops.push({ op: 'remove', id });
        if (JSON.stringify(last.draft) !== JSON.stringify(next.draft)) ops.push({ op: 'draft', draft: next.draft });
        if (JSON.stringify(last.run) !== JSON.stringify(next.run)) ops.push({ op: 'run', run: next.run });
        const patch: ConversationPatch = { protocol: 1, revision, sessionId: next.session.id, operations: ops };
        if (wireBytes(patch) > EVENT_BYTES) emit('conversation.snapshot', next);
        else emit('conversation.patch', patch);
      }
      last = next;
    }
    const stop = watch(() => [current()?.id, current()?.title, current()?.messages.slice(-CONVERSATION_WINDOW), store.prompt, store.files,
      store.error, store.modelsError, store.connectionCheckResults[store.connectionId], store.connectionQuotaResults[store.connectionId],
      store.pluginContextKeys, workspace.workspace?.files.map(file => [file.id, file.name, file.path]),
      workspace.pluginContextProviders.map(p => [p.key, p.provider.label]), store.busy, store.stopping, store.queuedMessages.length, store.applying, workspace.workspace?.readOnly, uiLocale.value],
      () => { timer ??= setTimeout(publish, 100); }, { deep: true, immediate: true });
    return () => { stop(); clearTimeout(timer); };
  }
  function forCaller(caller: CapabilityCaller) {
    if (caller.manifest.id !== 'agent.chat' || !caller.manifest.requires?.some(r => r.name === 'assistant.conversation' && r.config !== undefined))
      throw new Error('仅已绑定的对话界面可访问会话');
    let transfer: { key: string; text: string; session: string; base: string } | undefined;
    const candidate = () => caller.phase === 'candidate';
    const sample = sampleConversation();
    const live = () => { caller.signal.throwIfAborted(); if (candidate() || !chrome.selected.value || !workspace.workspace) throw new Error('对话界面未启用'); };
    const lookup = (id: string) => current()?.messages.flatMap(m => m.proposals ?? []).find(p => p.id === id && p.workspaceId === workspace.workspace?.id);
    function draft(text: string, ids: string[]) {
      live();
      if (typeof text !== 'string' || !Array.isArray(ids) || ids.length > 32) throw new Error('草稿格式无效');
      const targets = new Map(mentions().map(m => [m.id, m]));
      const selected = [...new Set(ids)].map(id => { const m = targets.get(id); if (!m) throw new Error('引用已失效'); return m; });
      store.prompt = text;
      store.files = selected.filter(m => m.type === 'file').map(m => m.id);
      store.pluginContextKeys = selected.filter(m => m.type === 'plugin').map(m => m.id);
      return { ok: true };
    }
    function allow(key: keyof typeof rate, limit: number) {
      const now = Date.now();
      rate[key] = rate[key].filter(n => now - n < 60000);
      if (rate[key].length >= limit) return false;
      rate[key].push(now);
      return true;
    }
    async function decide(id: string, action: 'apply' | 'undo' | 'details') {
      live();
      const session = current();
      const p = lookup(id);
      if (!session || !p) return denied('unknown_proposal');
      if (action === 'details') { void chrome.inspect(action, p, caller.signal); return { ok: true }; }
      const ready = () => !workspace.workspace?.readOnly && !store.busy && !store.applying && !p.suggestionGroupId &&
        (action === 'apply' ? p.status === 'ready' : canUndo(p));
      if (!ready()) return denied('unavailable');
      if (action === 'apply' && !p.preview) await store.review(p);
      if (current() !== session || lookup(id) !== p || !ready() || (action === 'apply' && !p.preview)) return denied('changed');
      const reviewed = JSON.stringify(p);
      if (caller.manifest.origin !== 'factory') {
        const deadline = AbortSignal.timeout(SANDBOX_LIMITS.approvalMs);
        const accepted = await chrome.inspect(action, p, AbortSignal.any([caller.signal, deadline]));
        if (!accepted) return denied(deadline.aborted ? 'approval_timeout' : 'declined');
      }
      live();
      if (current() !== session || lookup(id) !== p || !ready() || reviewed !== JSON.stringify(p)) return denied('changed');
      if (action === 'apply') await store.review(p, true);
      else await store.undo(p);
      return { ok: action === 'apply' ? p.status === 'applied' : p.undone === true };
    }
    const api: ConversationIntents & { snapshot(): ConversationSnapshot } = {
      snapshot: () => candidate() ? sample : snapshot(),
      readDraft(key, offset) {
        if (candidate() || key !== draftKey || previousDraft !== store.prompt || draftSession !== (current()?.id ?? '') ||
            !Number.isSafeInteger(offset) || offset < 0 || offset > store.prompt.length) throw new Error('草稿已变化');
        const text = store.prompt.slice(offset, offset + 2048);
        return { text, next: offset + text.length < store.prompt.length ? offset + text.length : null };
      },
      writeDraftChunk(key, offset, text) {
        live();
        if (typeof key !== 'string' || !key.length || key.length > 128 || typeof text !== 'string' || text.length > 2048) return denied('invalid_chunk');
        if (offset === 0) transfer = { key, text: '', session: current()?.id ?? '', base: store.prompt };
        if (!transfer || transfer.key !== key || transfer.text.length !== offset || offset + text.length > 512000) return denied('invalid_chunk');
        transfer.text += text;
        return { ok: true };
      },
      finishDraft(key, method, ids) {
        live();
        const copy = transfer;
        if (!copy || copy.key !== key) return denied('unknown_transfer');
        transfer = undefined;
        if ((current()?.id ?? '') !== copy.session || store.prompt !== copy.base) return denied('draft_changed');
        if (method === 'setDraft') return draft(copy.text, ids);
        if (method === 'send') return api.send(copy.text, ids);
        return denied('invalid_method');
      },
      searchMentions(query) {
        if (candidate()) return [];
        if (typeof query !== 'string') return [];
        const needle = query.slice(0, 512).toLowerCase();
        return mentions().filter(m => (m.title + ' ' + m.path).toLowerCase().includes(needle)).slice(0, 20);
      },
      readPart(id, part, offset) {
        if (part !== 0 || !Number.isSafeInteger(offset) || offset < 0) throw new Error('片段位置无效');
        const source = candidate() ? sample.messages.find(m => m.id === id)?.parts[0] : undefined;
        const body = candidate() ? (source?.kind === 'text' ? source.text : undefined) : current()?.messages.find(m => m.id === id)?.content;
        if (body === undefined || offset > body.length) throw new Error('消息不存在');
        const text = body.slice(offset, offset + 2048);
        return { text, next: offset + text.length < body.length ? offset + text.length : null };
      },
      loadEarlier(id) {
        if (candidate()) return [];
        const end = current()?.messages.findIndex(m => m.id === id) ?? -1;
        if (end < 0) throw new Error('消息不存在');
        return messages(end, EVENT_BYTES);
      },
      setDraft: draft,
      send(text, ids) {
        live();
        if (!allow('send', SEND_LIMIT)) return denied('rate_limited');
        draft(text, ids);
        void store.send().catch(e => { store.error = String(e); });
        return { ok: true };
      },
      stop() { live(); store.stop(); return { ok: true }; },
      newSession() { live(); store.newSession(); return { ok: true }; },
      setViewState(json) {
        live();
        if (!isViewState(json)) return denied('invalid_view_state');
        chrome.states.set(current()?.id ?? '', structuredClone(json));
        return { ok: true };
      },
      async openReference(id) {
        live();
        const file = workspace.workspace?.files.find(f => f.id === id && f.kind === 'file' && isAssistantFile(f.path));
        if (!file) return denied('unknown_reference');
        await workspace.openFile(file);
        return { ok: true };
      },
      applyProposal: id => decide(id, 'apply'), undoProposal: id => decide(id, 'undo'), openProposal: id => decide(id, 'details'),
      async rejectProposal(id) { live(); const p = lookup(id); if (!p) return denied('unknown_proposal'); await store.reject(p); return { ok: p.status === 'rejected' }; },
      async answerQuestion(id, answers) {
        live();
        const pending = store.pendingUserInput;
        if (!pending || pending.request.id !== id || !current()?.messages.some(m => m.userInputs?.some(q => q.id === id))) return denied('unknown_question');
        if (!Array.isArray(answers)) return denied('invalid_answers');
        const parsed = parseAssistantAnswers(answers.map((a, i) => {
          if (!Array.isArray(a?.answer)) return a;
          const q = pending.request.questions[i];
          if (!q?.multiple || !a.answer.every(v => q.options?.includes(v))) throw new Error('选项无效');
          return { questionId: a.questionId, answer: a.answer.join('、') };
        }), pending.request.questions);
        if (!allow('answer', ANSWER_LIMIT)) return denied('rate_limited');
        pending.values = parsed.map(a => a.answer ?? '');
        await store.submitUserInput(id);
        return { ok: pending.request.status === 'answered' };
      },
    };
    return api;
  }
  return { forCaller, subscribe, prepare, destroy: () => { rendered.clear(); void renderer?.destroy(); } };
}
