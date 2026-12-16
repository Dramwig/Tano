// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AGENT_HARNESS,
  KERNEL_ABI_VERSION,
  createKernel,
  type ModuleVersion,
} from '@tano.page/kernel';
import {
  parsePluginManifest,
  parsePluginPackage,
  type ExecutablePluginManifest,
  type PluginJson,
  type PluginPackage,
  type Workspace,
} from '@tano.page/protocol';
import { factoryAgentSuite } from '../../../packages/workbench/src/kernel-host/agent-suite';
import {
  findDistroSandboxModule,
  tanoWorkbenchDistroManifest,
} from '../../../packages/distro-docs/src/kernel-host/factory/distro-manifest';
import { PluginExecutionHost } from '../../../packages/workbench/src/plugins/host';
import { PluginPackageCache } from '../../../packages/workbench/src/plugins/catalog/packages';
import { factorySandboxPlugin } from '../../../packages/workbench/src/plugins/system';
import type { InstalledObjectPlugin } from '../../../packages/workbench/src/plugins/workspace-plugins';
import activateCharts from './main';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: (idx) => [...map.keys()][idx] ?? null,
    removeItem: (key) => {
      map.delete(key);
    },
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

const sampleWorkspace: Workspace = {
  id: 'ws-charts-runtime',
  name: 'Charts Runtime Test',
  path: '/charts-runtime',
  readOnly: false,
  canManageSettings: true,
  files: [],
};

afterEach(() => {
  localStorage.clear();
});

describe('charts factory distro registration & cross-plugin charts.render capability', () => {
  it('registers charts as a default-disabled factory sandboxed module with pinned SHA-256 digest', async () => {
    const entry = findDistroSandboxModule('charts', tanoWorkbenchDistroManifest);
    expect(entry).toBeDefined();
    expect(entry).toMatchObject({
      id: 'charts',
      origin: 'factory',
      domain: 'sandboxed',
      enabledByDefault: false,
      provides: ['tano.service.charts.render'],
    });
    const loaded = await factorySandboxPlugin('charts');
    expect(loaded.enabledByDefault).toBe(false);
    expect(loaded.system).toBe(false);
    expect(loaded.integrity).toMatch(/^[a-f0-9]{64}$/);
    expect(loaded.pkg.manifest.id).toBe('charts');
    expect(loaded.pkg.ui?.['chart-block']).toBeDefined();
  });

  it('allows task-insights consumer module to call charts.render via Plugin V2 services RPC and degrades cleanly when unloaded', async () => {
    const storage = createMemoryStorage();
    const cache = new PluginPackageCache(storage);

    const bundlePath = resolve(import.meta.dirname, '../../../packages/distro-docs/src/plugins/charts/bundle.tano-plugin.json');
    const chartsPkg = parsePluginPackage(await readFile(bundlePath, 'utf8'));
    const chartsManifest = chartsPkg.manifest as ExecutablePluginManifest;

    const consumerManifest = parsePluginManifest({
      manifestVersion: 2,
      apiVersion: 1,
      id: 'task-insights',
      name: '任务统计',
      version: '1.0.0',
      description: '通过 charts.render 复用图表渲染能力',
      objectTypes: [],
      relationTypes: [],
      permissions: [],
      networkOrigins: [],
      nativeCommands: [],
      commands: [],
      views: [],
      usesServices: [{ pluginId: 'charts', service: 'render', optional: true }],
    }) as ExecutablePluginManifest;

    const consumerPkg: PluginPackage = parsePluginPackage(
      JSON.stringify({ packageVersion: 1, manifest: consumerManifest, source: '// task-insights-consumer' }),
    );
    const chartsIntegrity = await cache.put(chartsPkg);
    const consumerIntegrity = await cache.put(consumerPkg);

    let consumerReceive: ((msg: unknown) => void) | undefined;
    const consumerSent: unknown[] = [];

    // Wire charts worker handler directly to real activateCharts() so we execute real service logic
    const registeredServices = new Map<string, (payload: PluginJson, caller: { pluginId: string }) => Promise<PluginJson>>();
    await activateCharts({
      commands: { register: async () => {} },
      views: { renderCustom: async () => {}, onMessage: () => () => {} },
      documents: { read: async () => ({ id: '', path: '', content: '', hash: '' }), edit: async () => ({ id: '', hash: '', status: 'applied' }) },
      editor: { active: async () => null, insert: async () => ({ fileId: '', hash: '', status: 'applied' }) },
      objects: { query: async () => ({ items: [] }) },
      ui: { toast: async () => {}, pick: async () => null },
      services: {
        register: async (name: string, handler: (payload: PluginJson, caller: { pluginId: string }) => Promise<PluginJson>) => {
          registeredServices.set(name, handler);
        },
      },
      assistant: { registerTool: async () => {} },
      events: { subscribe: () => () => {} },
      lifecycle: { onDeactivate: () => () => {} },
    } as never);

    const host = new PluginExecutionHost(
      { call: vi.fn(async () => null) },
      () => {},
      {},
      storage,
      (source, receive) => {
        if (source === '// task-insights-consumer') {
          consumerReceive = receive;
          queueMicrotask(() => receive({ type: 'ready' }));
          return { send: (msg) => consumerSent.push(msg), dispose: () => {} };
        }
        queueMicrotask(() => receive({ type: 'ready' }));
        return {
          send: (msg) => {
            const m = msg as {
              type?: string;
              id?: number;
              kind?: string;
              name?: string;
              payload?: { args: PluginJson; callerPluginId: string };
            };
            if (m.type === 'invoke' && m.kind === 'service' && m.name) {
              const fn = registeredServices.get(m.name);
              if (!fn) {
                receive({ type: 'invoked', id: m.id, error: `Unknown service ${m.name}` });
                return;
              }
              void Promise.resolve(fn(m.payload!.args, { pluginId: m.payload!.callerPluginId })).then(
                (result) => receive({ type: 'invoked', id: m.id, result }),
                (error) => receive({ type: 'invoked', id: m.id, error: String(error) }),
              );
            }
          },
          dispose: () => {},
        };
      },
    );

    const chartsInstalled: InstalledObjectPlugin = {
      manifest: chartsManifest,
      enabled: true,
      authorized: true,
      scope: 'workspace',
      rule: { manifest: chartsManifest, mode: 'recommended', integrity: chartsIntegrity, settings: {} },
    };
    const consumerInstalled: InstalledObjectPlugin = {
      manifest: consumerManifest,
      enabled: true,
      authorized: true,
      scope: 'workspace',
      rule: { manifest: consumerManifest, mode: 'recommended', integrity: consumerIntegrity, settings: {} },
    };

    host.sync(sampleWorkspace, [chartsInstalled, consumerInstalled]);
    await vi.waitFor(() => expect(consumerReceive).toBeDefined());

    let seq = 0;
    const consumerRpc = async (method: string, params: Record<string, unknown>) => {
      const id = ++seq;
      consumerReceive!({ type: 'call', id, method, params });
      await vi.waitFor(() =>
        expect(
          consumerSent.some(
            (msg) => (msg as { id?: number; type?: string }).id === id && (msg as { type?: string }).type === 'result',
          ),
        ).toBe(true),
      );
      return consumerSent.find(
        (msg) => (msg as { id?: number; type?: string }).id === id && (msg as { type?: string }).type === 'result',
      ) as { result?: unknown; error?: string };
    };

    // 1. Check availability
    const avail = await consumerRpc('services.available', { pluginId: 'charts', service: 'render' });
    expect(avail.result).toBe(true);

    // 2. Call charts.render for SVG
    const svgReply = await consumerRpc('services.call', {
      pluginId: 'charts',
      service: 'render',
      payload: {
        spec: {
          type: 'bar',
          title: '任务状态统计',
          labels: ['待办', '进行中', '已完成'],
          series: [{ name: '任务数', data: [4, 2, 9] }],
        },
        format: 'svg',
      },
    });
    expect(svgReply.error).toBeUndefined();
    const svgRes = svgReply.result as { format: string; svg: string; dataUrl: string };
    expect(svgRes.format).toBe('svg');
    expect(svgRes.svg).toContain('任务状态统计');
    expect(svgRes.dataUrl.startsWith('data:image/svg+xml;base64,')).toBe(true);

    // 3. Call charts.render for PNG
    const pngReply = await consumerRpc('services.call', {
      pluginId: 'charts',
      service: 'render',
      payload: {
        spec: { type: 'doughnut', title: '完成率' },
        data: { labels: ['已完成', '未完成'], series: [{ name: '占比', data: [75, 25] }] },
        format: 'png',
        width: 320,
        height: 200,
      },
    });
    expect(pngReply.error).toBeUndefined();
    const pngRes = pngReply.result as { format: string; base64: string; mimeType: string };
    expect(pngRes.format).toBe('png');
    expect(pngRes.mimeType).toBe('image/png');
    expect(Array.from(Buffer.from(pngRes.base64, 'base64').subarray(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);

    // 4. Unload charts -> consumer sees available=false cleanly without crashing
    host.sync(sampleWorkspace, [consumerInstalled]);
    await new Promise((r) => setTimeout(r, 20));
    const afterUnload = await consumerRpc('services.available', { pluginId: 'charts', service: 'render' });
    expect(afterUnload.result).toBe(false);

    host.dispose();
  });
});

describe('agent.suite stage → swap & observation-window auto-rollback acceptance', () => {
  it('stages an agent edit to charts sandbox worker, swaps cleanly, and rolls back automatically when a faulty version throws during observation', async () => {
    const versions = new Map<string, readonly ModuleVersion[]>();
    const activeLabels = new Map<string, string>();
    let currentChartsTag = '';

    const kernel = createKernel({
      factoryAgentSuite,
      sandboxObserveMs: 30,
      approve: async () => true,
      bootGuard: { read: () => [], setPending() {} },
      moduleStore: {
        ids: () => [...versions.keys()],
        history: (id) => versions.get(id) ?? [],
        save: (id, entries) => {
          versions.set(id, entries);
        },
      },
      stageCheck: () => ({ errors: [], warnings: [] }),
      sandboxExecutor: {
        start(pkg, host) {
          let methods: Record<string, (...args: unknown[]) => unknown> = {};
          if (pkg.manifest.id === factoryAgentSuite.manifest.id) {
            const ready = new AsyncFunction('kernel', pkg.worker)({
              manifest: pkg.manifest,
              capability: (name: string) =>
                new Proxy(
                  {},
                  {
                    get:
                      (_, method: string) =>
                      (...args: unknown[]) =>
                        host.onCall({ kind: 'capability', name, method, args }),
                  },
                ),
              async provide(name: string, implementation: typeof methods) {
                methods = implementation;
                await host.onCall({ kind: 'provide', name, methods: Object.keys(methods) });
              },
            });
            return {
              ready,
              ping: async () => {},
              probe: async () => undefined,
              terminate() {},
              async call(name, method, args) {
                if (name !== AGENT_HARNESS) throw new Error('Unexpected provider');
                return methods[method]!(...args);
              },
            };
          }

          // Execute the charts sandbox module worker code inside AsyncFunction
          const ready = (async () => {
            const fn = new AsyncFunction('__reportTag', pkg.worker);
            await fn((tag: string) => {
              currentChartsTag = tag;
              activeLabels.set(pkg.manifest.id, tag);
            });
          })();

          return {
            ready,
            ping: async () => {
              await ready;
            },
            probe: async () => undefined,
            terminate() {},
            async call() {
              return null;
            },
          };
        },
      },
    });

    await kernel.restoreAfterBoot();
    const turn = kernel.harness()!;

    try {
      // Step 1: Install initial v1.0.0 charts sandbox module via agent.suite
      const created = (await turn.execute('kernel_create_module', {
        manifest: {
          id: 'user.charts-sandbox',
          version: '1.0.0',
          origin: 'user',
          domain: 'sandboxed',
          abi: KERNEL_ABI_VERSION,
        },
      })) as { copyId: string };

      const v1Worker = `// charts v1\nconst DEFAULT_TITLE = "季度收支概览";\n__reportTag(DEFAULT_TITLE);\n`;
      await turn.execute('kernel_write_module_file', {
        copyId: created.copyId,
        path: 'worker.js',
        content: v1Worker,
      });
      const stage1 = (await turn.execute('kernel_stage', { copyId: created.copyId })) as { draftId: string };
      const install1 = (await turn.execute('kernel_install', { draftId: stage1.draftId })) as { ok: boolean; version: string };
      expect(install1).toMatchObject({ ok: true, version: '1.0.0' });
      expect(currentChartsTag).toBe('季度收支概览');

      // Step 2: Agent checks out module, edits a visible behavior (default chart title), stages & swaps -> v1.1.0 live
      const checked = (await turn.execute('kernel_checkout', { id: 'user.charts-sandbox' })) as { copyId: string };
      const manifestFile = (await turn.execute('kernel_read_module_file', {
        ref: checked.copyId,
        path: 'manifest.json',
      })) as { baseHash: string };
      const workerFile = (await turn.execute('kernel_read_module_file', {
        ref: checked.copyId,
        path: 'worker.js',
      })) as { baseHash: string };

      await turn.execute('kernel_edit_module_file', {
        copyId: checked.copyId,
        path: 'manifest.json',
        oldText: '"version": "1.0.0"',
        newText: '"version": "1.1.0"',
        baseHash: manifestFile.baseHash,
      });
      await turn.execute('kernel_edit_module_file', {
        copyId: checked.copyId,
        path: 'worker.js',
        oldText: 'const DEFAULT_TITLE = "季度收支概览";',
        newText: 'const DEFAULT_TITLE = "年度经营看板";',
        baseHash: workerFile.baseHash,
      });

      const stage2 = (await turn.execute('kernel_stage', { copyId: checked.copyId })) as { draftId: string };
      const install2 = (await turn.execute('kernel_install', { draftId: stage2.draftId })) as { ok: boolean; version: string };
      expect(install2).toMatchObject({ ok: true, version: '1.1.0' });
      expect(currentChartsTag).toBe('年度经营看板');

      // Step 3: Agent submits a broken v1.2.0 that throws on activation -> observation window rolls back to v1.1.0!
      const brokenCopy = (await turn.execute('kernel_checkout', { id: 'user.charts-sandbox' })) as { copyId: string };
      const manifestV2 = (await turn.execute('kernel_read_module_file', {
        ref: brokenCopy.copyId,
        path: 'manifest.json',
      })) as { baseHash: string };
      const workerV2 = (await turn.execute('kernel_read_module_file', {
        ref: brokenCopy.copyId,
        path: 'worker.js',
      })) as { baseHash: string };

      await turn.execute('kernel_edit_module_file', {
        copyId: brokenCopy.copyId,
        path: 'manifest.json',
        oldText: '"version": "1.1.0"',
        newText: '"version": "1.2.0"',
        baseHash: manifestV2.baseHash,
      });
      await turn.execute('kernel_edit_module_file', {
        copyId: brokenCopy.copyId,
        path: 'worker.js',
        oldText: '__reportTag(DEFAULT_TITLE);',
        newText: 'throw new Error("Simulated chart render crash");',
        baseHash: workerV2.baseHash,
      });

      const stage3 = (await turn.execute('kernel_stage', { copyId: brokenCopy.copyId })) as { draftId: string };
      const install3 = (await turn.execute('kernel_install', { draftId: stage3.draftId })) as {
        ok: boolean;
        error?: string;
      };
      expect(install3.ok).toBe(false);
      expect(install3.error).toContain('Simulated chart render crash');

      // Verify kernel rolled back and v1.1.0 remains active!
      const inspected = (await turn.execute('kernel_inspect', { id: 'user.charts-sandbox' })) as {
        modules: Array<{ manifest: { version: string }; state: string }>;
      };
      expect(inspected.modules[0]).toMatchObject({
        manifest: { version: '1.1.0' },
        state: 'active',
      });
      expect(currentChartsTag).toBe('年度经营看板');
    } finally {
      await turn.finish(true);
    }
  }, 15_000);
});
