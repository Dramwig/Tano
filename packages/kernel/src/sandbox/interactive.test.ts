// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createContext, runInContext } from 'node:vm';
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_OBSERVE_MS } from '../kernel';
import { createKernelWorkerPrelude } from '../sandbox-glue/worker-prelude';
import {
  createKernel, KERNEL_ABI_VERSION, SANDBOX_LIMITS,
  type ModuleContext, type ModuleManifest, type SandboxedModulePackage, type SandboxHost,
} from '../index';

afterEach(() => { vi.useRealTimers(); });

function manifest(requires: string[]): ModuleManifest {
  return {
    id: 'test.interactive', version: '1', abi: KERNEL_ABI_VERSION, origin: 'user', domain: 'sandboxed',
    requires: requires.map(name => ({ name })),
  };
}

it('passes the interactive methods of declared providers to the sandbox host', async () => {
  vi.useFakeTimers();
  const hosts: SandboxHost[] = [];
  const kernel = createKernel({
    sandboxExecutor: {
      start(_pkg, host) {
        hosts.push(host);
        return {
          ready: Promise.resolve(), call: async () => null, ping: async () => {},
          probe: async () => undefined, terminate: () => {},
        };
      },
    },
    bootGuard: { read: () => [], setPending: () => {} },
    moduleStore: { ids: () => [], history: () => [], save: () => {} },
    approve: async () => true,
  });
  kernel.attachRoot(document.createElement('div'));
  await kernel.load({
    manifest: { id: 'factory', version: '1', abi: KERNEL_ABI_VERSION, origin: 'factory', domain: 'trusted',
      provides: ['decisions', 'plain', 'unused'] },
    activate(ctx: ModuleContext) {
      ctx.provide('decisions', { confirm: () => true, read: () => 1 }, { reads: ['read'], interactive: ['confirm'] });
      ctx.provide('plain', { write: () => true });
      ctx.provide('unused', { wait: () => true }, { interactive: ['wait'] });
    },
  });
  const pkg: SandboxedModulePackage = { manifest: manifest(['decisions', 'plain']), worker: '// worker' };
  const stage = await kernel.stage(pkg);
  if (!stage.ok) throw new Error(stage.error);
  const installing = kernel.install(stage.draftId);
  await vi.advanceTimersByTimeAsync(DEFAULT_OBSERVE_MS);
  await expect(installing).resolves.toMatchObject({ ok: true });
  expect(hosts[0].interactive).toEqual({ decisions: ['confirm'] });
});

function runPrelude(prelude: string) {
  const posted: unknown[] = [];
  const timers: number[] = [];
  const context = createContext({
    TextEncoder,
    postMessage: (message: unknown) => { posted.push(message); },
    addEventListener: () => {},
    setTimeout: (_fn: () => void, ms: number) => { timers.push(ms); return timers.length; },
    clearTimeout: () => {},
  });
  runInContext(prelude, context);
  const kernel = runInContext('kernel', context) as {
    capability(name: string): Record<string, (...args: unknown[]) => Promise<unknown>>;
  };
  return { kernel, timers, posted };
}

it('keeps the approval deadline for interactive methods only', () => {
  const prelude = createKernelWorkerPrelude(manifest(['decisions', 'plain']), {
    decisions: ['confirm', 'not a method'],
    undeclared: ['confirm'],
  });
  expect(prelude).toContain('const interactive = {"decisions":["confirm"]};');
  const { kernel, timers } = runPrelude(prelude);
  void kernel.capability('decisions').confirm();
  void kernel.capability('decisions').read();
  void kernel.capability('plain').write();
  void kernel.capability('undeclared').confirm();
  expect(timers).toEqual([
    SANDBOX_LIMITS.approvalMs + SANDBOX_LIMITS.startupMs,
    SANDBOX_LIMITS.startupMs,
    SANDBOX_LIMITS.startupMs,
    SANDBOX_LIMITS.startupMs,
  ]);
});

it('uses the startup deadline when a custom host omits interactive methods', () => {
  const { kernel, timers } = runPrelude(createKernelWorkerPrelude(manifest(['decisions'])));
  void kernel.capability('decisions').confirm();
  expect(timers).toEqual([SANDBOX_LIMITS.startupMs]);
});
