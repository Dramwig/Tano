// SPDX-License-Identifier: Apache-2.0
import type { Workspace, WorkspaceAdapter } from '@tano.page/protocol';

type WorkspaceOpener = (path: string, mode?: 'mount') => Promise<Workspace>;
export const openerKey = Symbol('native-workspace-adapter');
const openers = new WeakMap<object, Map<string, WorkspaceOpener>>();
function keyFor(adapter: WorkspaceAdapter) {
  // A composing host proxies the adapter and binds methods to its actual
  // instance. A per-instance object is stable through that forwarding layer.
  return (adapter as WorkspaceAdapter & { [openerKey]?: object })[openerKey] ?? adapter;
}

/** Bound by the module that owns a URI scheme, for this adapter instance only. */
export function registerWorkspaceOpener(adapter: WorkspaceAdapter, scheme: string, open: WorkspaceOpener) {
  if (!/^[a-z][a-z0-9+.-]+$/.test(scheme)) throw new Error('无效的工作区协议');
  const handlers = openers.get(keyFor(adapter)) ?? new Map<string, WorkspaceOpener>();
  if (handlers.has(scheme)) throw new Error('工作区协议已被占用');
  handlers.set(scheme, open);
  openers.set(keyFor(adapter), handlers);
  const key = keyFor(adapter);
  listeners.get(key)?.(scheme, true);
  return () => {
    if (handlers.get(scheme) !== open) return;
    handlers.delete(scheme);
    listeners.get(key)?.(scheme, false);
  };
}

const listeners = new WeakMap<object, (scheme: string, available: boolean) => void>();

export function trackOpeners(adapter: WorkspaceAdapter, listener: (scheme: string, available: boolean) => void) {
  listeners.set(keyFor(adapter), listener);
}

export function workspaceOpener(adapter: WorkspaceAdapter, scheme: string) {
  return openers.get(keyFor(adapter))?.get(scheme);
}
