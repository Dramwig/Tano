// SPDX-License-Identifier: Apache-2.0
import type { ModuleScope } from '../scope.js';
import type { ModuleContext } from '../types.js';
import { isSandboxMethod, SANDBOX_LIMITS, type SandboxedModulePackage, type SandboxExecutor, type SandboxInstance } from './index.js';
import { watchSandbox } from './watchdog.js';

export function activateSandbox(
  executor: SandboxExecutor,
  pkg: SandboxedModulePackage,
  scope: ModuleScope,
  context: ModuleContext,
  callCapability: (name: string, method: string, args: readonly unknown[]) => unknown,
  onFailure: (error: unknown) => void,
  interactive: Readonly<Record<string, readonly string[]>> = {},
  subscriptions?: {
    subscribe: (
      name: string,
      event: string,
      deliver: (payload: unknown) => void,
      dispatch?: (payload: unknown, deadlineMs: number) => Promise<unknown>,
    ) => void;
    unsubscribe: (name: string, event: string) => void;
  },
) {
  let uiHost: HTMLElement | undefined;
  for (const slot of context.manifest.surfaces ?? []) {
    context.mount(slot, host => { if (slot === 'root') uiHost = host; });
  }
  let instance: SandboxInstance | undefined;
  let failed = false;
  let terminated = false;
  function terminate() {
    if (!instance || terminated) return;
    terminated = true;
    instance.terminate();
  }
  function fail(error: unknown) {
    if (failed || scope.signal.aborted) return;
    failed = true;
    try {
      terminate();
    } finally {
      onFailure(error);
    }
  }
  const sandbox = executor.start(pkg, {
    signal: scope.signal,
    uiHost,
    interactive,
    async onCall(request) {
      scope.signal.throwIfAborted();
      if (request.kind === 'capability') return callCapability(request.name, request.method, request.args);
      if (request.kind === 'subscribe') {
        if (!subscriptions) throw new Error('Capability event subscriptions are unavailable');
        subscriptions.subscribe(
          request.name,
          request.event,
          payload => {
            if (!terminated && !scope.signal.aborted) {
              sandbox.emitCapabilityEvent?.(request.name, request.event, payload);
            }
          },
          sandbox.dispatchCapabilityEvent
            ? async (payload, deadlineMs) => {
                if (terminated || scope.signal.aborted) return undefined;
                return sandbox.dispatchCapabilityEvent!(request.name, request.event, payload, deadlineMs);
              }
            : undefined,
        );
        return null;
      }
      if (request.kind === 'unsubscribe') {
        subscriptions?.unsubscribe(request.name, request.event);
        return null;
      }
      if (request.kind !== 'provide' || !Array.isArray(request.methods) || request.methods.length === 0 ||
        request.methods.length > SANDBOX_LIMITS.concurrent || request.methods.some(method => !isSandboxMethod(method)) ||
        new Set(request.methods).size !== request.methods.length) {
        throw new Error('Invalid sandbox capability registration');
      }
      // A sandbox provider cannot certify that its callbacks are read-only.
      const methods = request.methods.map(method => [method, (...args: unknown[]) => sandbox.call(request.name, method, args)] as const);
      context.provide(request.name, Object.freeze(Object.fromEntries(methods)));
      return null;
    },
    onLog: context.log,
    onFailure: fail,
  });
  instance = sandbox;
  scope.addCleanup(() => {
    if (terminated) return;
    if (failed || !sandbox.dispose) terminate();
    else return sandbox.dispose();
  });
  scope.signal.throwIfAborted();
  return { ...watchSandbox(sandbox, scope.signal, fail), terminate };
}
