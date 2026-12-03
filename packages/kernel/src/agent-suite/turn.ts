// SPDX-License-Identifier: Apache-2.0
import { errorMessage } from '../scope.js';
import type { SwapResult } from '../types.js';
import type { AgentHarnessSession, AgentSuiteEvent, AgentSuiteVersion } from './contract.js';

export interface AgentSwitch {
  version: AgentSuiteVersion;
  commit(): Promise<SwapResult>;
  discard(reason: string): Promise<void>;
}

export function createAgentTurn(
  harness: Pick<AgentHarnessSession, 'description' | 'version' | 'rollback'>,
  invoke: (name: string, args: unknown, notify: (event: AgentSuiteEvent) => void, signal: AbortSignal) => Promise<unknown>,
  onClosed: () => void,
  external?: AbortSignal,
) {
  const controller = new AbortController();
  const { signal } = controller;
  const listeners = new Set<(event: AgentSuiteEvent) => void>();
  let pending: AgentSwitch | undefined;
  let closing: Promise<void> | undefined;

  function notify(event: AgentSuiteEvent) {
    for (const listener of listeners) {
      try { listener(event); } catch { /* Conversation observers do not control activation. */ }
    }
  }

  async function discard(reason: string) {
    if (!pending) return;
    const swap = pending;
    pending = undefined;
    await swap.discard(reason);
    notify({ ...swap.version, kind: 'discarded', reason });
  }

  function finish(completed: boolean) {
    if (closing) return closing;
    closing = Promise.resolve().then(async () => {
      try {
        if (!completed || signal.aborted) {
          controller.abort(external?.reason);
          await discard(signal.reason ? errorMessage(signal.reason) : 'The conversation did not complete');
        } else if (pending) {
          const swap = pending;
          pending = undefined;
          const result = await swap.commit();
          notify(result.ok ? { ...swap.version, kind: 'switched' }
            : { ...swap.version, kind: 'discarded', reason: result.error });
        }
      } finally {
        controller.abort();
        external?.removeEventListener('abort', cancel);
        listeners.clear();
        onClosed();
      }
    });
    return closing;
  }

  function cancel() {
    controller.abort(external?.reason);
    void finish(false);
  }

  external?.addEventListener('abort', cancel, { once: true });
  const session: AgentHarnessSession = {
    ...harness,
    async execute(name, args) {
      signal.throwIfAborted();
      if (closing) throw new Error('This agent conversation has finished');
      if (!harness.description.tools.some(tool => tool.name === name)) throw new Error(`Unknown agent tool: ${name}`);
      return invoke(name, args, notify, signal);
    },
    onSwitched(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    finish,
  };
  return {
    session, signal, discard,
    defer(swap: AgentSwitch) {
      if (closing || signal.aborted || pending) throw new Error('The conversation cannot accept another agent switch');
      pending = swap;
    },
  };
}
