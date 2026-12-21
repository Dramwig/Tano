// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from 'vitest';
import { createCapabilityBridge } from '../../kernel-host/factory/capability-bridge';
import {
  invokePluginAssistantTool, invokePluginCommandOrMessage, queryPluginAssistantContext,
  invokePluginCrossService, invokePluginServiceFromTrusted, type PluginDispatchRuntime } from './plugin-dispatcher';
import type { PluginHostSession } from './session-projection';

function fixture() {
  const caller = new AbortController();
  const session = (status: string) => ({
    manifest: {
      id: 'notes', services: [{ name: 'resolve' }],
      assistantTools: [{ name: 'add', parameters: { type: 'object' } }],
      assistantContextProviders: [{ id: 'read' }],
    },
    controller: new AbortController(), state: { status }, inFlightInvocations: 0,
  }) as unknown as PluginHostSession;
  const source = session('running');
  let current = session('idle');
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  const call = vi.fn(async () => 'ok');
  const runtime: PluginDispatchRuntime = {
    getSession: id => id === 'source' ? source : current,
    assertSession: target => {
      if ((target !== current && target !== source) || target.controller.signal.aborted) throw new Error('retired');
    },
    ensureActivated: vi.fn(async () => { await gate; current.state.status = 'running'; }),
    getInstance: () => ({ call }) as unknown as ReturnType<PluginDispatchRuntime['getInstance']>,
    stopSession: vi.fn(), log: vi.fn(), hasKernelCapability: () => false,
  };
  const bridge = createCapabilityBridge();
  const detach = bridge.attachSandboxDispatcher({
    isAvailable: () => true,
    invoke: (...args) => invokePluginServiceFromTrusted(runtime, ...args),
  });
  const start = (timeoutMs = 2000) => bridge.callSandboxService(
    'tano.plans', ['resolve'], 'notes', 'resolve', { create: true }, { timeoutMs, signal: caller.signal },
  );
  return { runtime, caller, start, call, resume, detach, replace: () => { current = session('running'); } };
}

it.each(['caller', 'provider', 'timeout', 'detach', 'normal'])('bounds lazy service activation by %s lifetime', async mode => {
  const { caller, start, call, resume, replace, detach } = fixture();
  const outcome = Promise.allSettled([start(mode === 'timeout' ? 10 : 2000)]);
  if (mode === 'caller') caller.abort();
  if (mode === 'provider') replace();
  if (mode === 'detach') detach();
  if (mode === 'timeout') expect((await outcome)[0]).toMatchObject({ reason: { code: 'TIMEOUT' } });
  resume();
  const [result] = await outcome;
  await new Promise(resolve => setTimeout(resolve, 0));
  expect.soft(result.status).toBe(mode === 'normal' ? 'fulfilled' : 'rejected');
  expect(call).toHaveBeenCalledTimes(mode === 'normal' ? 1 : 0);
});

it.each(['command', 'context', 'tool', 'cross-service'])('does not redirect a pending %s to another instance', async mode => {
  const { runtime, call, replace, resume } = fixture();
  const context = { workspaceId: 'test' };
  const pending = mode === 'command' ? invokePluginCommandOrMessage(runtime, 'notes', 'command', 'add')
    : mode === 'context' ? queryPluginAssistantContext(runtime, 'notes', 'read', '', context)
    : mode === 'tool' ? invokePluginAssistantTool(runtime, 'notes', 'add', {}, context)
    : invokePluginCrossService(runtime, runtime.getSession('source')!, 'notes', 'resolve', {});
  expect(runtime.ensureActivated).toHaveBeenCalledOnce();
  replace();
  resume();
  await expect(pending).rejects.toThrow('retired');
  expect(call).not.toHaveBeenCalled();
});
