// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createKernel } from '../kernel';
import type { ModuleVersion, StageCheck } from '../modules/index';
import type { SandboxedModulePackage, SandboxHost } from '../sandbox/index';
import { KERNEL_ABI_VERSION } from '../types';
import {
  AGENT_HARNESS, AGENT_SUITE_CONTRACT, AGENT_SUITE_ID, MODULES_CAPABILITY, REQUIRED_AGENT_TOOLS,
  type AgentSuiteEvent,
} from './contract';

const staged = { ok: false, reason: 'staged' };

function suite(version = '1', origin: 'factory' | 'user' = 'user'): SandboxedModulePackage {
  return {
    manifest: {
      abi: KERNEL_ABI_VERSION, id: AGENT_SUITE_ID, version, domain: 'sandboxed', origin,
      requires: [{ name: MODULES_CAPABILITY }], provides: [AGENT_HARNESS],
    },
    worker: `// Worker for ${version}`,
  };
}

function fixture(fault?: { version: string; step: 'contract' | 'read' | 'stage' | 'install' | 'receipt' | 'execute' }, stageCheck?: StageCheck) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  const approve = vi.fn().mockResolvedValue(true);
  const saved = new Map<string, readonly ModuleVersion[]>();
  const pending = new Set<string>();
  const hosts = new Map<string, SandboxHost>();
  const stopped = vi.fn();
  const kernel = createKernel({
    approve, stageCheck,
    factoryAgentSuite: suite('1', 'factory'),
    bootGuard: {
      read: () => [...pending],
      setPending(id, active) { if (active) pending.add(id); else pending.delete(id); },
    },
    moduleStore: {
      ids: () => [...saved.keys()],
      history: id => saved.get(id) ?? [],
      save(id, versions) { saved.set(id, versions); },
    },
    sandboxExecutor: {
      start(pkg, host) {
        const { id, version } = pkg.manifest;
        hosts.set(version, host);
        const step = fault?.version === version ? fault.step : undefined;
        const invoke = (method: string, ...args: unknown[]) =>
          host.onCall({ kind: 'capability', name: MODULES_CAPABILITY, method, args });
        const onTool = (name: string, args: unknown) => {
          const values = args as Record<string, unknown>;
          switch (name) {
            case 'kernel_inspect': return invoke('inspect');
            case 'kernel_read_module_source': return invoke('readSource', values.id);
            case 'kernel_stage': return invoke('stage', values.pkg);
            case 'kernel_install': return invoke('install', values.draftId);
            default: throw new Error('Unknown tool');
          }
        };
        async function selfTest() {
          const current = await onTool('kernel_read_module_source', { id: step === 'read' ? 'factory' : AGENT_SUITE_ID }) as SandboxedModulePackage;
          const copy = {
            ...current,
            manifest: { ...current.manifest, version: current.manifest.version + '.probe' },
            ...(step === 'stage' && { worker: '// probe changed the Worker source' }),
          };
          const stage = await onTool('kernel_stage', { pkg: copy }) as { draftId: string };
          const install = await onTool('kernel_install', { draftId: step === 'install' ? 'not-the-probe-draft' : stage.draftId });
          return { readSource: { id: AGENT_SUITE_ID, version: current.manifest.version },
            stage: step === 'receipt' ? { ...stage, draftId: 'forged' } : stage, install };
        }
        return {
          ready: id === AGENT_SUITE_ID
            ? host.onCall({ kind: 'provide', name: AGENT_HARNESS, methods: ['describe', 'execute', 'selfTest'] }).then(() => {})
            : Promise.resolve(),
          ping: async () => {},
          probe: async () => undefined,
          terminate: () => stopped(version),
          async call(_capability, method, args) {
            switch (method) {
              case 'describe': return {
                contract: step === 'contract' ? 2 : AGENT_SUITE_CONTRACT, version, promptHints: ['suite ' + version],
                tools: REQUIRED_AGENT_TOOLS.map(name => ({ name, description: name, parameters: { type: 'object' } })),
              };
              case 'selfTest': return selfTest();
              case 'execute':
                if (step === 'execute') throw new Error('Worker could not handle the first call');
                return onTool(args[0] as string, args[1]);
              default: throw new Error('Unknown harness method');
            }
          },
        };
      },
    },
  });
  return { kernel, approve, saved, pending, hosts, stopped };
}

type TestKernel = ReturnType<typeof createKernel>;

async function boot(kernel: TestKernel) {
  await settle(kernel.restoreAfterBoot());
  const turn = kernel.harness()!;
  expect(turn.version.version).toBe('1');
  await turn.finish(true);
}

async function draft(kernel: TestKernel, pkg: SandboxedModulePackage) {
  const stage = await kernel.stage(pkg);
  if (!stage.ok) throw new Error(stage.error);
  return stage.draftId;
}

async function settle<T>(operation: Promise<T>): Promise<T> {
  let settled = false;
  const complete = () => { settled = true; };
  void operation.then(complete, complete);
  const deadline = performance.now() + 1000;
  while (!settled && performance.now() < deadline) {
    await new Promise<void>(resolve => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(250);
  }
  expect(settled).toBe(true);
  return operation;
}

afterEach(() => { vi.useRealTimers(); });

it('restores a privileged approval with the scoped module capability and rejects a stripped approval', async () => {
  const first = fixture();
  await boot(first.kernel);
  await settle(first.kernel.install(await draft(first.kernel, suite('2'))));
  const history = first.saved.get(AGENT_SUITE_ID)!;
  expect(history[0].privileged).toBe(true);
  const next = fixture();
  next.saved.set(AGENT_SUITE_ID, history);
  await settle(next.kernel.restoreAfterBoot());
  const turn = next.kernel.harness()!;
  expect(turn.version.version).toBe('2');
  await turn.finish(true);
  const invalid = fixture();
  invalid.saved.set(AGENT_SUITE_ID, [{ ...history[0], privileged: undefined }]);
  await boot(invalid.kernel);
});

it('uses the real factory source through the same staged probe without persisting its draft', async () => {
  const { kernel, approve, saved, pending, hosts } = fixture();
  await boot(kernel);
  expect(approve).not.toHaveBeenCalled();
  expect(saved.size).toBe(0);
  expect(pending.size).toBe(0);
  const host = hosts.get('1')!;
  await expect(host.onCall({ kind: 'capability', name: MODULES_CAPABILITY, method: 'readSource', args: [AGENT_SUITE_ID] }))
    .resolves.toEqual(suite('1', 'factory'));
  await expect(host.onCall({ kind: 'capability', name: MODULES_CAPABILITY, method: 'readSource', args: ['tano.workbench'] }))
    .resolves.toBeNull();
  await expect(kernel.stage(suite('2', 'factory'))).resolves.toMatchObject({ ok: false, phase: 'stage' });
});

it('requires a fresh privilege approval and rejects undeclared access', async () => {
  const { kernel, approve, hosts } = fixture();
  await boot(kernel);
  const unrelated: SandboxedModulePackage = {
    manifest: { abi: KERNEL_ABI_VERSION, id: 'test.other', version: 'other', domain: 'sandboxed', origin: 'user' },
    worker: '',
  };
  await expect(settle(kernel.install(await draft(kernel, unrelated)))).resolves.toMatchObject({ ok: true });
  await expect(hosts.get('other')!.onCall({ kind: 'capability', name: MODULES_CAPABILITY, method: 'inspect', args: [] }))
    .rejects.toThrow(/did not declare/i);
  const privileged = { ...unrelated,
    manifest: { ...unrelated.manifest, version: 'privileged', requires: [{ name: MODULES_CAPABILITY }] } };
  approve.mockResolvedValueOnce(false);
  await expect(settle(kernel.install(await draft(kernel, privileged)))).resolves.toMatchObject({ ok: false, phase: 'approval' });
  expect(approve).toHaveBeenLastCalledWith(expect.objectContaining({ privileged: true }), undefined);
  expect(hosts.has('privileged')).toBe(false);
});

it('stages a private copy as user source and retains it through a failed check and install', async () => {
  const { kernel, hosts, approve } = fixture(undefined, pkg => ({
    errors: pkg.worker === '// invalid' ? [{ code: 'test', location: 'worker', message: 'invalid source' }] : [],
    warnings: [],
  }));
  await boot(kernel);
  const host = hosts.get('1')!;
  const call = (method: string, ...args: unknown[]) =>
    host.onCall({ kind: 'capability', name: MODULES_CAPABILITY, method, args });
  const { copyId } = await call('checkout', AGENT_SUITE_ID) as { copyId: string };
  const { hash } = await call('readFile', copyId, 'manifest.json') as { hash: string };
  await expect(call('stage', { copyId })).resolves.toMatchObject({ ok: false, error: expect.stringContaining('version') });
  await expect(call('stage', { pkg: {}, copyId })).resolves.toMatchObject({ ok: false, phase: 'stage' });
  expect(await call('editFile', copyId, 'manifest.json', '"version": "1"', '"version": "2"', hash))
    .toMatchObject({ ok: true });
  const worker = await call('readFile', copyId, 'worker.js') as { hash: string };
  const invalid = await call('writeFile', copyId, 'worker.js', '// invalid', worker.hash) as { hash: string };
  await expect(call('stage', { copyId })).resolves.toMatchObject({ ok: false, error: 'invalid source' });
  await call('editFile', copyId, 'worker.js', '// invalid', '// repaired', invalid.hash);
  const staged = await call('stage', { copyId }) as { ok: boolean; draftId: string };
  expect(staged.ok).toBe(true);
  approve.mockResolvedValueOnce(false);
  await expect(call('install', staged.draftId)).resolves.toMatchObject({ ok: false, phase: 'approval' });
  expect(approve).toHaveBeenCalledWith(expect.objectContaining({
    manifest: expect.objectContaining({ version: '2', origin: 'user' }),
  }), expect.any(AbortSignal));
  await expect(call('stage', { copyId })).resolves.toMatchObject({ ok: true });
  await kernel.unload(AGENT_SUITE_ID);
  await expect(call('outline', copyId)).rejects.toThrow();
});

it('keeps predecessor copies private and permits private edits in the staged candidate scope', async () => {
  const { kernel, hosts } = fixture();
  await boot(kernel);
  const external = {
    ...suite('other'), manifest: { ...suite('other').manifest, id: 'test.other', provides: [] },
  };
  await settle(kernel.install(await draft(kernel, external)));
  const bind = (version: string) => (method: string, ...args: unknown[]) => hosts.get(version)!
    .onCall({ kind: 'capability', name: MODULES_CAPABILITY, method, args });
  const current = bind('1');
  const { copyId } = await current('checkout', AGENT_SUITE_ID) as { copyId: string };
  await expect(Promise.resolve().then(() => bind('other')('outline', copyId))).rejects.toThrow(/Working cop/i);
  const manifest = await current('readFile', copyId, 'manifest.json') as { hash: string };
  await current('editFile', copyId, 'manifest.json', '"agent.suite",\n  "version": "1"', '"test.other",\n  "version": "2"', manifest.hash);
  await expect(current('stage', { copyId })).resolves.toMatchObject({ ok: false, error: expect.stringContaining('id') });

  const turn = kernel.harness()!;
  await expect(settle(kernel.install(await draft(kernel, suite('2'))))).resolves.toMatchObject({ pending: 'turn-end' });
  const candidate = bind('2');
  const own = await candidate('checkout', AGENT_SUITE_ID) as { copyId: string };
  const worker = await candidate('readFile', own.copyId, 'worker.js') as { hash: string };
  await expect(candidate('editFile', own.copyId, 'worker.js', 'Worker', 'candidate Worker', worker.hash))
    .resolves.toMatchObject({ ok: true });
  await expect(Promise.resolve().then(() => current('outline', own.copyId))).rejects.toThrow(/Working cop/i);
  await expect(candidate('discard', own.copyId)).resolves.toMatchObject({ discarded: true });
  await turn.finish(true);
});

it.each(['contract', 'read', 'stage', 'install', 'receipt'] as const)('rolls back when the %s check fails', async step => {
  const { kernel, saved, pending, stopped } = fixture({ version: '2', step });
  await boot(kernel);
  const outcome = await settle(kernel.install(await draft(kernel, suite('2'))));
  expect(outcome).toMatchObject({ ok: false, phase: 'self-test', error: expect.any(String) });
  expect(saved.size).toBe(0);
  expect(pending.size).toBe(0);
  expect(stopped).toHaveBeenCalledWith('2');
  expect(stopped).not.toHaveBeenCalledWith('1');
  const turn = kernel.harness()!;
  expect(turn.description.version).toBe('1');
  await turn.finish(true);
});

it('keeps one harness for the conversation and publishes the replacement at its end', async () => {
  const { kernel, saved, pending, stopped, approve } = fixture();
  await boot(kernel);
  const turn = kernel.harness()!;
  const events = vi.fn<(event: AgentSuiteEvent) => void>();
  turn.onSwitched(events);
  const draftId = await draft(kernel, suite('2'));
  const result = await settle(turn.execute('kernel_install', { draftId }));
  expect(result).toMatchObject({ ok: true, pending: 'turn-end', version: '2' });
  expect(turn.description.version).toBe('1');
  expect(await turn.execute('kernel_read_module_source', { id: AGENT_SUITE_ID })).toMatchObject({ manifest: { version: '1' } });
  expect(pending.has(AGENT_SUITE_ID)).toBe(true);
  expect(saved.size).toBe(0);
  expect(events).not.toHaveBeenCalled();
  expect(stopped).not.toHaveBeenCalled();
  expect(approve).toHaveBeenLastCalledWith(expect.objectContaining({ privileged: true, operation: 'replace' }), expect.any(AbortSignal));
  await turn.finish(true);
  expect(pending.size).toBe(0);
  expect(events).toHaveBeenCalledWith(expect.objectContaining({ kind: 'switched', version: '2' }));
  expect(saved.get(AGENT_SUITE_ID)?.[0].pkg.manifest.version).toBe('2');
  expect(stopped).toHaveBeenCalledWith('1');
  const next = kernel.harness()!;
  expect(next.description.version).toBe('2');
  await next.finish(true);
});

it('discards pending candidates on abort and retains the prior harness', async () => {
  const { kernel, saved, pending, stopped } = fixture();
  await boot(kernel);
  const controller = new AbortController();
  const turn = kernel.harness(controller.signal)!;
  const events = vi.fn();
  turn.onSwitched(events);
  const result = await settle(turn.execute('kernel_install', { draftId: await draft(kernel, suite('2')) }));
  expect(result).toMatchObject({ ok: true, pending: 'turn-end' });
  controller.abort(new Error('Cancelled'));
  await turn.finish(false);
  expect(events).toHaveBeenCalledWith(expect.objectContaining({ kind: 'discarded', version: '2' }));
  expect(saved.size).toBe(0);
  expect(pending.size).toBe(0);
  expect(stopped).toHaveBeenCalledWith('2');
  const next = kernel.harness()!;
  expect(next.description.version).toBe('1');
  await next.finish(true);
});

it('discards the previous pending candidate when another install is requested in the same turn', async () => {
  const { kernel, saved, stopped } = fixture();
  await boot(kernel);
  const turn = kernel.harness()!;
  const events = vi.fn();
  turn.onSwitched(events);
  for (const version of ['2', '3']) {
    const result = await settle(turn.execute('kernel_install', { draftId: await draft(kernel, suite(version)) }));
    expect(result).toMatchObject({ ok: true, pending: 'turn-end', version });
  }
  expect(stopped).toHaveBeenCalledWith('2');
  expect(events).toHaveBeenCalledWith(expect.objectContaining({ kind: 'discarded', version: '2' }));
  expect(saved.size).toBe(0);
  await turn.finish(true);
  expect(saved.get(AGENT_SUITE_ID)?.map(item => item.pkg.manifest.version)).toEqual(['3']);
  expect(events).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'switched', version: '3' }));
});

it('emits a rollback operation for a first-call failure and preserves user history on factory restore', async () => {
  const { kernel, saved, approve } = fixture({ version: '2', step: 'execute' });
  await boot(kernel);
  expect(await settle(kernel.install(await draft(kernel, suite('2'))))).toMatchObject({ ok: true });
  const turn = kernel.harness()!;
  const events = vi.fn();
  turn.onSwitched(events);
  await expect(turn.execute('kernel_inspect', {})).rejects.toThrow('Worker could not handle the first call');
  expect(events).toHaveBeenCalledWith(expect.objectContaining({ kind: 'first-call-failed', version: '2' }));
  await turn.finish(false);
  const restored = await settle(turn.rollback());
  expect(restored).toMatchObject({ ok: true, version: '1' });
  expect(approve).toHaveBeenLastCalledWith(expect.objectContaining({ operation: 'rollback', privileged: true }), undefined);
  const approvals = approve.mock.calls.length;
  expect(await settle(kernel.restoreFactoryAgent())).toMatchObject({ ok: true, version: '1' });
  expect(approve).toHaveBeenCalledTimes(approvals);
  expect(saved.get(AGENT_SUITE_ID)?.map(item => item.pkg.manifest.version)).toEqual(['2']);
});

it('tests reads and stages in an approved candidate and gates its writes before commit', async () => {
  const { kernel, pending, hosts } = fixture();
  await boot(kernel);
  const pkg: SandboxedModulePackage = {
    manifest: { abi: KERNEL_ABI_VERSION, id: 'test.other', version: 'candidate', domain: 'sandboxed', origin: 'user',
      requires: [{ name: MODULES_CAPABILITY }] },
    worker: '',
  };
  const applying = kernel.install(await draft(kernel, pkg));
  await vi.waitFor(() => expect(pending.has('test.other')).toBe(true));
  const host = hosts.get('candidate')!;
  const call = (method: string, ...args: unknown[]) =>
    host.onCall({ kind: 'capability', name: MODULES_CAPABILITY, method, args });
  await expect(call('history', AGENT_SUITE_ID)).resolves.toEqual([]);
  await expect(call('inspect')).resolves.toMatchObject({ modules: expect.any(Array) });
  await expect(call('readSource', AGENT_SUITE_ID)).resolves.toEqual(suite('1', 'factory'));
  await expect(call('stage', pkg)).resolves.toMatchObject({ ok: true });
  await expect(call('install', 'anything')).resolves.toEqual(staged);
  await expect(call('rollback', AGENT_SUITE_ID)).resolves.toEqual(staged);
  await expect(call('exitTakeover')).resolves.toEqual(staged);
  expect(await settle(applying)).toMatchObject({ ok: true });
});
