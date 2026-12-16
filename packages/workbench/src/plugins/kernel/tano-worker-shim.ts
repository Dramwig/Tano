// SPDX-License-Identifier: Apache-2.0
import type { ModuleManifest } from '@tano.page/kernel';
import { tanoPluginDispatchCapability } from './capability-map';

/**
 * Generates a classic Worker compatibility wrapper that runs inside `@tano.page/kernel`'s
 * `createKernelWorkerPrelude` environment (`globalThis.kernel`) and exposes the exact
 * legacy Plugin V2 `tano.*` global API shape without modifying plugin author code.
 *
 * Lifecycle (two-phase so `@tano.page/kernel` candidate staging never blocks plugin activation writes):
 * 1. Top-level script defines `globalThis.tano`, bridges `console.*`, registers the kernel
 *    dispatch provider `tano.plugin.dispatch.<id>`, and completes immediately so `ready` fires.
 * 2. After `@tano.page/kernel` commits the module (`phase === 'active'`), the host invokes
 *    `dispatch.activate()` which executes the unmodified Plugin V2 `pluginSource`.
 */
export function createTanoWorkerCompatSource(
  manifest: Pick<ModuleManifest, 'id' | 'version' | 'requires'>,
  pluginSource: string,
): string {
  const dispatchCapability = tanoPluginDispatchCapability(manifest.id);
  const declaredEventCapabilities = (manifest.requires ?? [])
    .map((req) => req.name)
    .filter(
      (name) =>
        name === 'tano.runtime' ||
        name === 'tano.documents.read' ||
        name === 'tano.objects.read' ||
        name === 'tano.relations.read',
    );
  return `
const __tanoCompat = (() => {
  const declaredEventCapabilities = ${JSON.stringify(declaredEventCapabilities)};
  const commands = new Map();
  const actions = new Map();
  const viewMessages = new Map();
  const uiTreeProviders = new Map();
  const assistantTools = new Map();
  const assistantContextProviders = new Map();
  const services = new Map();
  const listeners = new Set();
  const settingsListeners = new Set();
  const deactivators = new Set();
  const eventUnsubscribers = [];
  let domainEventsSubscribed = false;
  let settingsUnsubscribe = null;
  let settingsSubscribed = false;
  let activated = false;

  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    console[level] = (...values) => {
      const message = values.map(value => {
        try { return value instanceof Error ? value.stack || String(value) : typeof value === 'string' ? value : JSON.stringify(value); }
        catch { return String(value); }
      }).join(' ').slice(0, 1500);
      kernel.log(level === 'error' || level === 'warn' ? level : 'info', message);
    };
  }

  kernel.onDispose(async () => {
    for (const unsub of eventUnsubscribers.splice(0)) {
      try { unsub(); } catch {}
    }
    if (settingsUnsubscribe) {
      try { settingsUnsubscribe(); } catch {}
      settingsUnsubscribe = null;
    }
    for (const handler of [...deactivators]) {
      try { await handler(); } catch (error) { kernel.log('warn', String(error)); }
    }
    deactivators.clear();
  });

  function ensureDomainEventSubscriptions() {
    if (domainEventsSubscribed) return;
    domainEventsSubscribed = true;
    for (const capabilityName of declaredEventCapabilities) {
      const unsub = kernel.events.subscribe(capabilityName, 'changed', event => {
        for (const listener of [...listeners]) {
          Promise.resolve().then(() => listener(event)).catch(error => kernel.log('error', String(error)));
        }
      });
      eventUnsubscribers.push(unsub);
    }
  }

  const capCache = new Map();
  const cap = name => {
    let handle = capCache.get(name);
    if (!handle) {
      handle = kernel.capability(name);
      capCache.set(name, handle);
    }
    return handle;
  };

  const callCap = async (capabilityName, methodName, params = {}) => {
    try {
      return await cap(capabilityName)[methodName](params);
    } catch (rawError) {
      const err = rawError instanceof Error ? rawError : new Error(String(rawError));
      if (typeof err.code === 'string' && !err.name.includes('TanoPluginError')) {
        err.name = 'TanoPluginError';
        err.retryable = Boolean(err.retryable);
      }
      throw err;
    }
  };

  const tano = Object.freeze({
    context: () => callCap('tano.runtime', 'context', {}),
    settings: Object.freeze({
      get: key => callCap('tano.runtime', 'settingsGet', key === undefined ? {} : { key }),
      set: (key, value) => callCap('tano.runtime', 'settingsSet', { key, value }),
      onDidChange: handler => {
        if (typeof handler !== 'function') throw new Error('设置变更回调必须提供处理函数');
        settingsListeners.add(handler);
        if (!settingsSubscribed) {
          settingsSubscribed = true;
          settingsUnsubscribe = kernel.events.subscribe('tano.runtime', 'settings.changed', payload => {
            if (payload?.pluginId && payload.pluginId !== kernel.manifest.id) return;
            const event = { keys: Array.isArray(payload?.keys) ? payload.keys : [] };
            for (const listener of [...settingsListeners]) {
              Promise.resolve().then(() => listener(event)).catch(error => kernel.log('error', String(error)));
            }
          });
          void callCap('tano.runtime', 'settingsSubscribed', {}).catch(() => {});
        }
        return () => settingsListeners.delete(handler);
      },
    }),
    hostInfo: () => callCap('tano.runtime', 'hostInfo', {}),
    lifecycle: Object.freeze({
      onDeactivate: handler => {
        if (typeof handler !== 'function') throw new Error('卸载回调必须提供处理函数');
        deactivators.add(handler);
        return () => deactivators.delete(handler);
      },
    }),
    assets: Object.freeze({
      list: () => callCap('tano.runtime', 'assetsList', {}),
      read: path => callCap('tano.runtime', 'assetsRead', { path }),
    }),
    attachments: Object.freeze({
      read: (fileId, offset = 0, revision) => callCap('tano.attachments.read', 'read', { fileId, offset, revision }),
      write: request => callCap('tano.attachments.write', 'write', { request }),
    }),
    documents: Object.freeze({
      list: () => callCap('tano.documents.read', 'list', {}),
      query: options => callCap('tano.documents.read', 'query', { options }),
      search: (query, options) => callCap('tano.documents.read', 'search', { options: { ...options, query } }),
      read: fileId => callCap('tano.documents.read', 'read', { fileId }),
      write: (fileId, content, baseHash) => callCap('tano.documents.write', 'write', { fileId, content, baseHash }),
      edit: (fileId, edits, baseHash) => callCap('tano.documents.write', 'edit', { fileId, edits, baseHash }),
      create: (path, content, options) => callCap('tano.documents.write', 'create', options === undefined ? { path, content } : { path, content, options }),
      move: (fileId, destination, baseHash) => callCap('tano.documents.move', 'move', { fileId, destination, baseHash }),
      trash: (fileId, baseHash) => callCap('tano.documents.trash', 'trash', { fileId, baseHash }),
      open: fileId => callCap('tano.documents.read', 'open', { fileId }),
      frontmatter: Object.freeze({
        read: fileId => callCap('tano.documents.read', 'frontmatterRead', { fileId }),
        update: (fileId, patch, baseHash) => callCap('tano.documents.write', 'frontmatterUpdate', { fileId, patch, baseHash }),
      }),
    }),
    editor: Object.freeze({
      active: () => callCap('tano.documents.read', 'editorActive', {}),
      insert: text => callCap('tano.documents.write', 'editorInsert', { text }),
      replaceSelection: text => callCap('tano.documents.write', 'editorReplaceSelection', { text }),
      setDecorations: (fileId, decorations) => callCap('tano.documents.read', 'editorSetDecorations', { fileId, decorations }),
      clearDecorations: fileId => callCap('tano.documents.read', 'editorClearDecorations', fileId === undefined ? {} : { fileId }),
    }),
    objects: Object.freeze({
      list: () => callCap('tano.objects.read', 'list', {}),
      query: options => callCap('tano.objects.read', 'query', { options }),
      read: objectId => callCap('tano.objects.read', 'read', { objectId }),
      create: object => callCap('tano.objects.write', 'create', { object }),
      update: (object, baseHash) => callCap('tano.objects.write', 'update', { object, baseHash }),
    }),
    relations: Object.freeze({
      list: () => callCap('tano.relations.read', 'list', {}),
      query: options => callCap('tano.relations.read', 'query', { options }),
      add: relation => callCap('tano.relations.write', 'add', { relation }),
      remove: relation => callCap('tano.relations.write', 'remove', { relation }),
    }),
    storage: Object.freeze({
      get: key => callCap('tano.storage', 'get', { key }),
      set: (key, value) => callCap('tano.storage', 'set', { key, value }),
      remove: key => callCap('tano.storage', 'remove', { key }),
      usage: () => callCap('tano.storage', 'usage', {}),
    }),
    network: Object.freeze({
      get: url => callCap('tano.network', 'get', { url }),
    }),
    connections: Object.freeze({
      request: (origin, request) => callCap('tano.connections', 'request', { origin, request }),
    }),
    native: Object.freeze({
      invoke: (command, args) => callCap('tano.native', 'invoke', { command, args }),
    }),
    commands: Object.freeze({
      register: async (id, handler) => {
        if (typeof handler !== 'function') throw new Error('命令必须提供处理函数');
        commands.set(id, handler);
        await callCap('tano.runtime', 'commandsRegister', { id });
      },
    }),
    views: Object.freeze({
      render: (id, tree) => callCap('tano.runtime', 'viewsRender', { id, tree }),
      setHeader: (id, header) => callCap('tano.ui', 'setHeader', { id, header }),
      renderCustom: (id, state) => callCap('tano.ui', 'renderCustom', { id, state }),
      open: id => callCap('tano.runtime', 'viewsOpen', { id }),
      onMessage: (id, handler) => { viewMessages.set(id, handler); return () => viewMessages.delete(id); },
      onAction: (id, handler) => { actions.set(id, handler); return () => actions.delete(id); },
      registerUiTreeProvider: (id, provider) => {
        if (!provider || typeof provider.provideChildren !== 'function') throw new Error('UI 树提供者必须实现 provideChildren');
        uiTreeProviders.set(id, provider);
        void callCap('tano.runtime', 'viewsRegisterUiTreeProvider', { id }).catch(() => {});
        return () => {
          if (uiTreeProviders.get(id) === provider) {
            uiTreeProviders.delete(id);
            void callCap('tano.runtime', 'viewsUnregisterUiTreeProvider', { id }).catch(() => {});
          }
        };
      },
    }),
    ui: Object.freeze({
      pick: options => callCap('tano.runtime', 'uiPick', { options }),
      prompt: options => callCap('tano.runtime', 'uiPrompt', { options }),
      confirm: options => callCap('tano.runtime', 'uiConfirm', { options }),
      toast: (message, tone) => callCap('tano.runtime', 'uiToast', tone === undefined ? { message } : { message, tone }),
      setStatusBar: item => callCap('tano.runtime', 'uiSetStatusBar', { item }),
      removeStatusBar: id => callCap('tano.runtime', 'uiRemoveStatusBar', { id }),
    }),
    ai: Object.freeze({
      complete: request => callCap('tano.ai', 'complete', { request }),
      structured: request => callCap('tano.ai', 'structured', { request }),
    }),
    assistant: Object.freeze({
      registerTool: async (name, handler) => {
        if (typeof handler !== 'function') throw new Error('助手工具必须提供处理函数');
        assistantTools.set(name, handler);
        await callCap('tano.runtime', 'assistantRegisterTool', { name });
      },
      registerContextProvider: async (id, handler) => {
        if (typeof handler !== 'function') throw new Error('助手上下文提供者必须提供处理函数');
        assistantContextProviders.set(id, handler);
        await callCap('tano.runtime', 'assistantRegisterContextProvider', { id });
      },
    }),
    services: Object.freeze({
      register: async (name, handler) => {
        if (typeof handler !== 'function') throw new Error('插件服务必须提供处理函数');
        services.set(name, handler);
        await callCap('tano.runtime', 'servicesRegister', { name });
      },
      call: (pluginId, service, payload = null) => callCap('tano.runtime', 'servicesCall', { pluginId, service, payload }),
      available: (pluginId, service) => callCap('tano.runtime', 'servicesAvailable', { pluginId, service }),
    }),
    events: Object.freeze({
      subscribe: (handler, options = {}) => {
        if (typeof handler !== 'function') throw new Error('事件必须提供处理函数');
        ensureDomainEventSubscriptions();
        const listener = event => {
          if (options.types && !options.types.includes(event.type)) return;
          if (options.ids && event.changes && !event.reset) {
            const changes = event.changes.filter(change => options.ids.includes(change.id));
            if (!changes.length) return;
            return handler({ ...event, changes });
          }
          return handler(event);
        };
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    }),
    notify: message => callCap('tano.runtime', 'notify', { message }),
  });

  async function invoke(kind, name, payload) {
    if (kind === 'assistant-tool') {
      const handler = assistantTools.get(name);
      if (!handler) throw new Error('插件助手工具处理函数尚未注册');
      return await handler(payload?.args ?? {}, payload?.context ?? {});
    }
    if (kind === 'assistant-context') {
      const handler = assistantContextProviders.get(name);
      if (!handler) throw new Error('插件助手上下文提供者尚未注册');
      return await handler(payload?.query ?? '', payload?.context ?? {});
    }
    if (kind === 'service') {
      const handler = services.get(name);
      if (!handler) throw new Error('插件服务处理函数尚未注册');
      return await handler(payload?.args ?? null, { pluginId: payload?.callerPluginId ?? '' });
    }
    if (kind === 'ui-tree-provide') {
      const provider = uiTreeProviders.get(name);
      if (!provider) throw new Error('插件视图 UI 树提供者尚未注册');
      return await provider.provideChildren(payload?.context);
    }
    if (kind === 'ui-tree-act') {
      const provider = uiTreeProviders.get(name);
      if (!provider || typeof provider.executeAction !== 'function') throw new Error('插件视图 UI 树提供者未实现 executeAction');
      return await provider.executeAction(
        payload?.nodeId ?? '',
        payload?.action ?? '',
        payload?.args ?? {},
        payload?.context,
      );
    }
    const handler = kind === 'command' ? commands.get(name) : kind === 'message' ? viewMessages.get(name) : actions.get(name);
    if (!handler) throw new Error('插件处理函数尚未注册');
    await handler(payload);
    return null;
  }

  async function activatePluginBody() {
    if (activated) return null;
    activated = true;
    await (async () => {
${pluginSource}
    })();
    return null;
  }

  return { tano, invoke, activatePluginBody };
})();
const tano = __tanoCompat.tano;
await kernel.provide(${JSON.stringify(dispatchCapability)}, {
  activate: () => __tanoCompat.activatePluginBody(),
  invoke: (kind, name, payload) => __tanoCompat.invoke(kind, name, payload),
});
`;
}
