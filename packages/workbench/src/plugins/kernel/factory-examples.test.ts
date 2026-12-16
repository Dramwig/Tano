// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { provideTanoSdkCapabilities, tanoSdkCapabilityNames } from '../../kernel-host/kernel/tano-sdk-capabilities';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { createKernel, KERNEL_ABI_VERSION, type ModuleVersion, type SandboxExecutor } from '@tano.page/kernel';
import { parsePluginPackage } from '@tano.page/protocol';
import { findDistroSandboxModule } from '@tano.page/distro-docs/kernel-host/factory/distro-manifest';
import { convertPluginToKernelSandboxPackage } from '../runtime/kernel-plugin-bridge';

it.each(['kanban', 'task-insights', 'github-importer', 'daily-report'])('%s swaps an edited notification and keeps it after an observation failure', async id => {
  const entry = findDistroSandboxModule(id)!;
  expect(entry).toMatchObject({ origin: 'factory', domain: 'sandboxed', enabledByDefault: false });
  const original = (await entry.sandboxLoader!.load()).pluginPackage!;
  const convert = async (version: string, extra = '') => {
    const edited = parsePluginPackage(JSON.stringify({
      ...original, manifest: { ...original.manifest, version }, source: original.source + extra,
    }));
    return (await convertPluginToKernelSandboxPackage(edited, { origin: 'user' })).pkg;
  };
  const initial = await convert('1.1.0');
  const history = new Map<string, readonly ModuleVersion[]>();
  const labels = new Map<string, string>();
  // Only the SDK and executor are doubles. Execute this repository's bundled Worker
  // against empty fixtures, including the delayed exception of the faulty edit.
  const sandboxExecutor: SandboxExecutor = {
    start(pkg, host) {
      const version = pkg.manifest.version;
      const noop = () => {};
      const tano = {
        lifecycle: { onDeactivate: noop }, events: { subscribe: noop },
        settings: { get: noop, onDidChange: noop }, context: () => ({ settings: {} }),
        hostInfo: () => ({ platform: 'web', capabilities: [] }),
        commands: { register: noop }, services: { register: noop, available: () => false },
        objects: { query: () => ({ items: [] }) }, documents: { query: () => ({ items: [] }) },
        assistant: { registerTool: noop, registerContextProvider: noop },
        views: { render: noop, renderCustom: noop, onMessage: noop, onAction: noop, setHeader: noop },
        notify: (label: string) => labels.set(version, label),
      };
      const timer = (callback: () => void) => setTimeout(() => {
        try { callback(); } catch (error) { host.onFailure(new Error(String(error))); }
      }, 5);
      const ready = runInNewContext('(async () => { ' + pkg.worker + '\n})()', { tano, setTimeout: timer, clearTimeout });
      return { ready, call: async () => null, ping: async () => {}, probe: async () => undefined,
        terminate: () => { labels.delete(version); } };
    },
  };
  const kernel = createKernel({
    sandboxExecutor, sandboxObserveMs: 60, approve: async () => true,
    bootGuard: { read: () => [], setPending: vi.fn() },
    moduleStore: { ids: () => [...history.keys()], history: key => history.get(key) ?? [],
      save: (key, versions) => { history.set(key, versions); } },
  });
  const extra = (initial.manifest.requires ?? []).map(r => r.name).filter(name => !tanoSdkCapabilityNames.includes(name));
  const provides = [...tanoSdkCapabilityNames, ...extra];
  await kernel.load({
    manifest: { id: 'test.host', version: '1', abi: KERNEL_ABI_VERSION, domain: 'trusted', origin: 'factory', provides },
    activate(ctx) { provideTanoSdkCapabilities(ctx, {}); for (const name of extra) ctx.provide(name, {}); },
  });
  await kernel.load(initial);
  const swap = async (version: string, extra: string) => {
    const stage = await kernel.stage(await convert(version, extra));
    if (!stage.ok) throw new Error(stage.error);
    return kernel.install(stage.draftId);
  };
  expect(await swap('1.1.1', '\nawait tano.notify("已切换到预览版");')).toMatchObject({ ok: true });
  expect(labels.get('1.1.1')).toBe('已切换到预览版');
  expect(await swap('1.1.2', '\nsetTimeout(() => { throw new Error("regression"); }, 5);'))
    .toMatchObject({ ok: false, phase: 'observe' });
  expect(kernel.inspect().modules.find(m => m.manifest.id === id)?.manifest.version).toBe('1.1.1');
  expect(labels.get('1.1.1')).toBe('已切换到预览版');
  await kernel.unload(id);
  expect(labels.size).toBe(0);
});
