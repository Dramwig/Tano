// SPDX-License-Identifier: Apache-2.0
import { resolveActivationHints, type ActivationQuery } from '../kernel-host/factory/composition';
import { t } from '../i18n/i18n';
import type { WorkbenchPluginsService } from '../shell/contributions/types';
import type { CompositionSession } from './session';

function candidates(session: CompositionSession, query: ActivationQuery) {
  const ids = resolveActivationHints(session.product, session.context, session.enabled, query);
  return session.product.modules.filter(item => ids.includes(item.id) &&
    item.origin !== 'workspace' && !session.context.denied?.includes(item.id));
}

function propose(session: CompositionSession, enable: readonly string[], reason: string) {
  if (session.busy.value || enable.some(id => session.enabled.includes(id))) return;
  return session.propose({ enable, disable: [], reason }, false);
}

/** Ephemeral search results. No registration or command dispatch. */
export function activationSearch(session: CompositionSession | undefined, query: string, plugins?: WorkbenchPluginsService) {
  const commandSearch = query.trim().replace(/^>\s*/, '');
  if (!commandSearch) return [];
  if (!session) return (plugins?.discoverFactoryPlugins?.({ commandSearch }) ?? []).map(({ id, name, open }) => ({
    id: 'enable:' + id, source: name, showSource: true, shortcut: '', keywords: commandSearch,
    label: t('查看{0}以启用此功能', [name]), run: open,
  }));
  return candidates(session, { commandSearch }).map(({ id, name }) => ({
    id: 'enable:' + id, source: id, showSource: true, shortcut: '', keywords: commandSearch,
    label: `启用 ${name || id} 以使用此命令`,
    run: () => propose(session, [id], '命令搜索 · ' + id),
  }));
}

interface Action { label: string; run(): unknown }
const notices = new WeakMap<object, HTMLElement>();

function notice(
  owner: object, kind: string, text: string, actions: Action[], session?: CompositionSession,
) {
  if (typeof document === 'undefined') return () => {};
  let stack = notices.get(owner);
  if (!stack) {
    stack = document.createElement('div');
    stack.style.cssText = 'position:fixed;z-index:10000;bottom:16px;right:16px;width:min(420px,90vw);display:grid;gap:10px';
    notices.set(owner, stack);
  }
  if (!stack.isConnected) document.body.append(stack);
  stack.querySelector('[data-discovery="' + kind + '"]')?.remove();
  const box = document.createElement('section');
  box.dataset.discovery = kind;
  box.setAttribute('role', 'status');
  box.style.cssText = 'background:Canvas;color:CanvasText;padding:16px;border:1px solid #8886;border-radius:12px;box-shadow:0 6px 30px #0002;overflow-wrap:anywhere;white-space:pre-line;max-height:35vh;overflow:auto';
  box.textContent = text;
  const close = () => {
    box.remove();
    if (!stack.childElementCount) stack.remove();
  };
  const row = document.createElement('div');
  for (const action of [...actions, { label: '关闭', run() {} }]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.style.cssText = 'border:1px solid #8887;border-radius:8px;padding:6px 10px;margin:8px 8px 0 0;cursor:pointer';
    button.textContent = action.label;
    button.onclick = async event => {
      if (!event.isTrusted || !box.isConnected || session?.busy.value) return;
      try { await action.run(); close(); }
      catch (error) {
        if (session) { session.error.value = String(error); session.open.value = true; }
        else box.textContent = String(error);
      }
    };
    row.append(button);
  }
  box.append(row);
  stack.append(box);
  return close;
}

export function clearDiscovery(session: CompositionSession) {
  notices.get(session)?.remove();
  notices.delete(session);
}

export function suggestResource(session: CompositionSession | undefined, resource: string, fallback = true) {
  if (!session) return;
  const entries = candidates(session, { resource });
  if (!entries.length && !fallback) return;
  return notice(session, 'resource', entries.length ? '请选择打开方式' : '没有可用的处理模块。可以请 Agent 生成一个模块。',
    entries.map(({ id, name }) => ({
      label: `用 ${name || id} 打开（需要启用模块 ${id}）`,
      run: () => propose(session, [id], '处理资源 · ' + id),
    })), session);
}

export function suggestModules(
  session: CompositionSession, ids: readonly string[], reason: string, ignore: () => void,
) {
  const pending = ids.filter(id => !session.enabled.includes(id));
  if (!pending.length) return;
  const allowed = session.preview(session.selection).modules.filter(m => m.available && !m.denied);
  const enable = pending.filter(id => allowed.some(m => m.id === id) &&
    session.product.modules.some(m => m.id === id && m.origin !== 'workspace'));
  const unavailable = pending.filter(id => !enable.includes(id));
  return notice(session, 'recommendation', [
    '这个工作区建议启用：' + pending.join('、'),
    reason && '工作区提供的理由：' + reason,
    unavailable.length ? '本机不可用或需单独检查工作区信任：' + unavailable.join('、') : '',
  ].filter(Boolean).join('\n'), [
    ...(enable.length ? [{ label: '预览可用模块', run: () => propose(session, enable, '工作区推荐') }] : []),
    { label: '忽略此版本', run: ignore },
  ], session);
}

/** Standard workbenches direct the user to the extension's existing management page. */
export function suggestMarketplaceResource(plugins: WorkbenchPluginsService | undefined, resource: string) {
  const entries = plugins?.discoverFactoryPlugins?.({ resource }) ?? [];
  if (!plugins || !entries.length) return;
  return notice(plugins, 'resource', t('此文件有可选的插件处理方式。'), entries.map(({ name, open }) => ({
    label: t('查看{0}以启用此功能', [name]), run: open,
  })));
}
