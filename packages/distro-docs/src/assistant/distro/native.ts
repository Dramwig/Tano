// SPDX-License-Identifier: Apache-2.0
import { getActivePinia, type Pinia } from 'pinia';
import { claimNativeActivation, nativeInvoke, type InvokeArgs } from '@tano.page/workbench/platform/native-bridge';
import type { FactoryCapabilityContext } from '@tano.page/workbench/shell/contributions/types';

const catalog = new Set([
  'assistant_protocol_version', 'assistant_connections', 'assistant_connection_key',
  'assistant_connection_save', 'assistant_connection_remove', 'assistant_cc_switch_scan',
  'assistant_cc_switch_import', 'assistant_quota', 'assistant_quota_save', 'assistant_models',
  'assistant_transcribe', 'assistant_catalog_cancel',
]);
export type AssistantOwner = 'tano.models-extensions' | 'tano.agent-harness';
export function assistantOwner(command: string): AssistantOwner {
  return catalog.has(command) ? 'tano.models-extensions' : 'tano.agent-harness';
}
type Lease = ReturnType<typeof claimNativeActivation>;
const contexts = new WeakMap<Pinia, Map<AssistantOwner, Lease>>();
// A lazy callback may bind the first activation only. In particular a callback
// retained across an empty slot cannot acquire a replacement's permissions.
const retired = new WeakMap<Pinia, Set<AssistantOwner>>();

// A scan must not claim work without its catalog or silently switch owners
// between loading a connection and starting the task.
export function captureCatalog(pinia?: Pinia) {
  const map = pinia && contexts.get(pinia);
  const lease = map?.get('tano.models-extensions');
  return () => !map || (!!lease && map.get('tano.models-extensions') === lease);
}

// Keep session state in Pinia, but never recycle a protocol check or an
// activation-bound method after an owner is disabled or replaced.
const revisions = new WeakMap<Pinia, number>();
function changed(pinia: Pinia) { revisions.set(pinia, (revisions.get(pinia) ?? 0) + 1); }

export function currentAssistantTransport<T extends object>(pinia: Pinia, create: () => T): T {
  let revision = revisions.get(pinia);
  let current = create();
  return new Proxy(current, {
    get(_, key) {
      if (revision !== revisions.get(pinia)) {
        revision = revisions.get(pinia);
        current = create();
      }
      return Reflect.get(current, key);
    },
  });
}

export function activateAssistantNative(pinia: Pinia, id: AssistantOwner, ctx: FactoryCapabilityContext, onLost?: () => void) {
  const map = contexts.get(pinia) ?? new Map<AssistantOwner, Lease>();
  if (map.has(id)) throw new Error('助手原生模块已处于激活状态');
  function detach() {
    if (map.get(id) !== lease) return false;
    map.delete(id);
    const removed = retired.get(pinia) ?? new Set<AssistantOwner>();
    removed.add(id);
    retired.set(pinia, removed);
    changed(pinia);
    return true;
  }
  const lease = claimNativeActivation(id, () => {
    if (!detach()) return;
    try {
      onLost?.();
    } finally {
      ctx.requestDeactivation?.();
      ctx.reportFailure(new Error('助手原生模块授权已失效'));
    }
  });
  map.set(id, lease);
  contexts.set(pinia, map);
  changed(pinia);
  ctx.waitUntilReady?.(lease.ready);
  const dispose = () => {
    detach();
    return lease.release();
  };
  ctx.onDispose(dispose);
  return dispose;
}

/** Capture active owners now, and late arrivals on first use. Retained callbacks
 * cannot pick up the successor's authority after a disable/enable sequence. */
export function assistantInvoker(pinia?: Pinia) {
  const captured = new Map<AssistantOwner, Lease>(pinia ? contexts.get(pinia) : undefined);
  return async function invoke<T>(command: string, args?: InvokeArgs): Promise<T> {
    const id = assistantOwner(command);
    const lease = captured.get(id) ?? (pinia && !retired.get(pinia)?.has(id) ? contexts.get(pinia)?.get(id) : undefined);
    if (lease) {
      if (pinia && contexts.get(pinia)?.get(id) !== lease) {
        throw new Error('[tano-host:capability-absent] retired ' + id);
      }
      captured.set(id, lease);
      return lease.invoke<T>(command, args);
    }
    if (pinia && contexts.has(pinia)) throw new Error('[tano-host:capability-absent] ' + id);
    // Older unscoped hosts still enforce their own static command table.
    return args === undefined ? nativeInvoke<T>(command) : nativeInvoke<T>(command, args);
  };
}

export function invokeHarness<T>(command: string, args?: InvokeArgs): Promise<T> {
  if (assistantOwner(command) !== 'tano.agent-harness') return Promise.reject(new Error('此命令不属于 Agent 运行环境'));
  return assistantInvoker(getActivePinia())<T>(command, args);
}
