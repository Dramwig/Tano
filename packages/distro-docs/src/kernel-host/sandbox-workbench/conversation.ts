// SPDX-License-Identifier: Apache-2.0
import type { CapabilityCaller, ModuleContext, SandboxExecutor, SandboxInstance, SandboxCall } from '@tano.page/kernel';
import { createConversationSession, createConversationChrome, registerConversationChrome,
  sampleConversation, sampleUser, sampleReply } from '../../assistant/conversation';
import type { Pinia } from 'pinia';
import { registerDefaultConversationFactory } from '@tano.page/workbench/kernel-host/kernel/client-kernel';
import { createOverlayLayout, createViewOverlay } from '@tano.page/workbench/kernel-host/sandbox-workbench/overlay';

const id = 'agent.chat';
const bindingName = 'assistant.conversation';
const sessionName = 'assistant.session';
const required = ['setDraft', 'send', 'applyProposal', 'answerQuestion'];
const reads = ['snapshot', 'readDraft', 'searchMentions', 'readPart', 'loadEarlier'];
const writes = ['setDraft', 'writeDraftChunk', 'finishDraft', 'send', 'stop', 'newSession', 'setViewState', 'openReference',
  'applyProposal', 'rejectProposal', 'undoProposal', 'openProposal', 'answerQuestion'];
// A user-origin view waits for the trusted confirmation before these intents run.
const interactive = ['applyProposal', 'undoProposal'];

export type ClientConversation = ReturnType<typeof createClientConversation>;
export function createClientConversation(doc: Document, enable: () => Promise<void>, restore: () => Promise<void>) {
  const layout = createOverlayLayout(doc);
  const chrome = createConversationChrome(layout.anchor(id), enable, restore);
  type View = { instance: SandboxInstance; active: (v: boolean) => void; record?: (name: string) => void };
  const views = new WeakMap<AbortSignal, View>();
  let bound: View | undefined;
  function wrapExecutor(executor: SandboxExecutor): SandboxExecutor {
    return { start(pkg, host) {
      if (!pkg.manifest.requires?.some(r => r.name === bindingName)) return executor.start(pkg, host);
      if (pkg.manifest.id !== id || !pkg.ui) throw new Error('对话绑定需要 agent.chat 的 UI 文件');
      const overlay = createViewOverlay(doc, id, id, () => '');
      const position = layout.track(id, overlay);
      let view: View | undefined;
      async function onCall(call: SandboxCall) {
        const recording = view?.record;
        const value = await host.onCall(call);
        if (recording && view?.record === recording && call.kind === 'capability' && call.name === sessionName &&
          (value as { reason?: string })?.reason === 'staged') recording(call.method);
        return value;
      }
      function release() { position.dispose(); views.delete(host.signal); }
      try {
        const instance = executor.start(pkg, { ...host, uiHost: overlay.element, onCall });
        view = { instance, active: position.setActive };
        views.set(host.signal, view);
        return { ...instance,
          terminate() { try { instance.terminate(); } finally { release(); } },
          async dispose() { try { if (instance.dispose) await instance.dispose(); else instance.terminate(); } finally { release(); } },
        };
      } catch (error) { release(); throw error; }
    } };
  }
  function find(caller: CapabilityCaller) {
    const view = views.get(caller.signal);
    if (!view) throw new Error('对话视图已关闭');
    return view;
  }
  function provide(ctx: ModuleContext, pinia: Pinia) {
    ctx.onDispose(registerConversationChrome(pinia, chrome));
    const session = createConversationSession(pinia, chrome);
    ctx.onDispose(session.destroy);
    ctx.provide(sessionName, { forCaller: session.forCaller }, { reads, writes, interactive,
      documentation: { description: '对话协议 1。snapshot 返回会话，conversation.snapshot/patch 传递更新。候选只读样例，写入暂存。send 与 setDraft 接收文本和引用 ID 数组。' } });
    ctx.provide(bindingName, {}, { documentation: {
      description: 'agent.chat 专用的对话正文。UI 运行在 scripts-only iframe，未委派异步 Clipboard API 写权限。复制助手正文应使用 text 部件的纯文本，由用户点击时通过浏览器的文本选区执行复制。conversation.probe 要求依次调用 setDraft、send、applyProposal、answerQuestion。',
      configSchema: { type: 'object', additionalProperties: false, properties: { title: { type: 'string', maxLength: 80 } } },
    }, binding: {
      validate(config, manifest) {
        if (manifest.id !== id || manifest.domain !== 'sandboxed' || manifest.surfaces?.includes('root') ||
          !manifest.requires?.some(r => r.name === sessionName && !r.optional) || manifest.requires.some(r => r.name === 'workbench.views') ||
          !config || typeof config !== 'object' || Array.isArray(config) ||
          Object.entries(config).some(([k,v]) => k !== 'title' || typeof v !== 'string' || v.length > 80))
          throw new Error('对话绑定仅支持带 UI 的 agent.chat，需申请 assistant.session，不能同时使用 root 或 workbench.views。');
      },
      describe(_, manifest) {
        return ['将成为你与助手对话的界面', ...(manifest.origin === 'factory' ? [] : ['采纳修改前需要你在宿主界面再次确认'])];
      },
      async probe(_, __, caller) {
        const view = find(caller);
        const emit = (event: string, value: unknown) => view.instance.emitEvent?.(event, value);
        const delay = () => new Promise<void>(resolve => setTimeout(resolve, 25));
        emit('conversation.snapshot', sampleConversation());
        const until = Date.now() + 1450;
        let visible = false;
        while (!visible && Date.now() < until) {
          caller.signal.throwIfAborted();
          const result = await view.instance.probe();
          visible = !!result && !result.emptyRender && [sampleUser, sampleReply].every(text => result.textPreview?.includes(text));
          if (!visible) await delay();
        }
        if (!visible) throw new Error('缺少样例用户消息或助手文本');
        let step = 0;
        view.record = name => { if (required[step] === name) step++; };
        try {
          emit('conversation.probe', { steps: required });
          while (step < required.length && Date.now() < until + 300) { caller.signal.throwIfAborted(); await delay(); }
          if (step < required.length) throw new Error('对话探针缺少 ' + required[step]);
        } finally { view.record = undefined; }
      },
      bind(_, __, caller) {
        const view = find(caller);
        const previous = { view: bound, version: chrome.version.value, selected: chrome.selected.value };
        bound?.active(false);
        bound = view;
        view.active(true);
        chrome.version.value = caller.manifest.version;
        chrome.select(true);
        let stop: (() => void) | undefined;
        void session.prepare().then(() => {
          if (!caller.signal.aborted && bound === view) stop = session.subscribe(caller, (event, value) => view.instance.emitEvent?.(event, value));
        }).catch(error => { if (!caller.signal.aborted) ctx.log('error', String(error)); });
        return () => {
          stop?.();
          view.active(false);
          if (bound !== view) return;
          const old = previous.view;
          bound = caller.phase === 'candidate' ? old : undefined;
          bound?.active(true);
          chrome.version.value = bound ? previous.version : '';
          chrome.select(!!bound && previous.selected);
        };
      },
    } });
  }
  return { wrapExecutor, provide };
}

registerDefaultConversationFactory(createClientConversation);
