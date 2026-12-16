// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createKernel,
  KERNEL_ABI_VERSION,
  type KernelModule,
  type SandboxExecutor,
} from '@tano.page/kernel';
import {
  parsePluginManifest,
  parsePluginPackage,
  type ExecutablePluginManifest,
  type PluginJson,
  type Workspace,
} from '@tano.page/protocol';
import { PluginExecutionHost } from '../../../packages/workbench/src/plugins/host';
import { PluginPackageCache } from '../../../packages/workbench/src/plugins/catalog/packages';
import { convertPluginToKernelSandboxPackage } from '../../../packages/workbench/src/plugins/runtime/kernel-plugin-bridge';
import type { InstalledObjectPlugin } from '../../../packages/workbench/src/plugins/workspace-plugins';
import { createCapabilityBridge } from '../../../packages/workbench/src/kernel-host/factory/capability-bridge';
import {
  findDistroSandboxModule,
  tanoWorkbenchDistroManifest,
} from '../../../packages/distro-docs/src/kernel-host/factory/distro-manifest';
import {
  provideTanoSdkCapabilities,
  tanoSdkCapabilityNames,
} from '../../../packages/workbench/src/kernel-host/kernel/tano-sdk-capabilities';
import activateTypeset from './main';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: (index) => [...map.keys()][index] ?? null,
    removeItem: (key) => {
      map.delete(key);
    },
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

const workspace: Workspace = {
  id: 'ws-typeset-runtime',
  name: 'Typeset Runtime Test',
  path: '/typeset-runtime',
  readOnly: false,
  canManageSettings: true,
  files: [],
};

afterEach(() => {
  localStorage.clear();
  vi.useRealTimers();
});

describe('typeset distro registration, cross-module capability, and kernel stage/swap/rollback', () => {
  it('registers typeset as an opt-in factory sandboxed module with pinned SHA-256 digest', async () => {
    const entry = findDistroSandboxModule('typeset', tanoWorkbenchDistroManifest);
    expect(entry).toBeDefined();
    expect(entry?.origin).toBe('factory');
    expect(entry?.domain).toBe('sandboxed');
    expect(entry?.enabledByDefault).toBe(false);
    expect(entry?.provides).toEqual(['tano.service.typeset.format']);
    expect(entry?.requires).toEqual([{ name: 'editor.input-rules', optional: true }]);

    const loaded = await entry!.sandboxLoader!.load();
    expect(loaded.format).toBe('plugin-v2');
    expect(loaded.id).toBe('typeset');
    expect(loaded.digest).toBe(entry!.sandboxLoader!.expectedDigest);
    expect(loaded.pluginPackage?.manifest.id).toBe('typeset');
  });

  it('serves typeset.format to both another sandboxed plugin and a trusted module (tano.import) via CapabilityBridge', async () => {
    const storage = createMemoryStorage();
    const cache = new PluginPackageCache(storage);
    const bridge = createCapabilityBridge();

    // Optional trusted capability `editor.input-rules` exposed to sandbox
    const unregisterInputRules = bridge.registerTrustedCapability('tano.editor.markdown', 'editor.input-rules', {
      enabled: true,
      approvalSummary: '只读读取编辑器输入规则',
      invoke: () => ({
        rules: [{ input: '，', output: ',', scope: 'anywhere', enabled: true }],
      }),
    });

    const bundleRaw = await readFile(
      resolve(import.meta.dirname, '../../../packages/distro-docs/src/plugins/typeset/bundle.tano-plugin.json'),
      'utf8',
    );
    const typesetPkg = parsePluginPackage(bundleRaw);
    const typesetManifest = typesetPkg.manifest as ExecutablePluginManifest;
    const typesetIntegrity = await cache.put(typesetPkg);

    const consumerManifest = parsePluginManifest({
      manifestVersion: 2,
      apiVersion: 1,
      id: 'importer-consumer',
      name: '导入消费方',
      version: '1.0.0',
      description: '通过 services 调用 typeset.format',
      objectTypes: [],
      relationTypes: [],
      permissions: [],
      networkOrigins: [],
      nativeCommands: [],
      commands: [],
      views: [],
      usesServices: [{ pluginId: 'typeset', service: 'format', optional: true }],
    }) as ExecutablePluginManifest;
    const consumerPkg = parsePluginPackage(
      JSON.stringify({ packageVersion: 1, manifest: consumerManifest, source: '// consumer' }),
    );
    const consumerIntegrity = await cache.put(consumerPkg);

    // Wire a lightweight in-process runner executing the real `activateTypeset` handler over the RPC bridge
    let consumerReceive: ((msg: unknown) => void) | undefined;
    const consumerSent: unknown[] = [];

    const host = new PluginExecutionHost(
      { call: vi.fn(async () => null) },
      () => {},
      { capabilityBridge: bridge },
      storage,
      (source, receive) => {
        if (source === '// consumer') {
          consumerReceive = receive;
          queueMicrotask(() => receive({ type: 'ready' }));
          return { send: (msg) => consumerSent.push(msg), dispose: () => {} };
        }

        // Real typeset worker backed by activateTypeset()
        let rpcSeq = 1;
        const pendingRpc = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>();
        const serviceHandlers = new Map<string, (payload: PluginJson, caller: { pluginId: string }) => Promise<PluginJson> | PluginJson>();

        const callHost = (method: string, params: Record<string, unknown>) =>
          new Promise<unknown>((resolvePromise, rejectPromise) => {
            const id = rpcSeq++;
            pendingRpc.set(id, { resolve: resolvePromise, reject: rejectPromise });
            receive({ type: 'call', id, method, params });
          });

        const fakeTano = {
          context: () => callHost('context', {}),
          settings: {
            get: () => callHost('settings.get', {}),
            set: () => Promise.resolve(),
            onDidChange: () => () => {},
          },
          lifecycle: { onDeactivate: () => () => {} },
          commands: { register: () => Promise.resolve() },
          assistant: { registerTool: () => Promise.resolve() },
          views: {
            setHeader: () => Promise.resolve(),
            renderCustom: () => Promise.resolve(),
            open: () => Promise.resolve(),
            onMessage: () => () => {},
            registerUiTreeProvider: () => () => {},
          },
          events: { subscribe: () => () => {} },
          editor: { clearDecorations: () => Promise.resolve() },
          ui: { removeStatusBar: () => Promise.resolve() },
          services: {
            register: async (name: string, fn: (payload: PluginJson, caller: { pluginId: string }) => Promise<PluginJson> | PluginJson) => {
              serviceHandlers.set(name, fn);
              await callHost('services.register', { name });
            },
            available: (pluginId: string, service: string) =>
              callHost('services.available', { pluginId, service }),
            call: (pluginId: string, service: string, payload?: PluginJson) =>
              callHost('services.call', { pluginId, service, payload }),
          },
        };

        void activateTypeset(fakeTano as never).then(() => receive({ type: 'ready' }));

        return {
          send(message: unknown) {
            const msg = message as {
              type?: string;
              id?: number;
              result?: unknown;
              error?: string;
              kind?: string;
              name?: string;
              payload?: { args: PluginJson; callerPluginId: string };
            };
            if (msg.type === 'result' && msg.id !== undefined) {
              const entry = pendingRpc.get(msg.id);
              if (entry) {
                pendingRpc.delete(msg.id);
                if (msg.error) entry.reject(new Error(msg.error));
                else entry.resolve(msg.result);
              }
              return;
            }
            if (msg.type === 'invoke' && msg.kind === 'service' && msg.name) {
              const fn = serviceHandlers.get(msg.name);
              if (!fn) {
                receive({ type: 'invoked', id: msg.id, error: `Unknown service ${msg.name}` });
                return;
              }
              Promise.resolve(fn(msg.payload!.args, { pluginId: msg.payload!.callerPluginId }))
                .then((res) => receive({ type: 'invoked', id: msg.id, result: res }))
                .catch((err) => receive({ type: 'invoked', id: msg.id, error: String(err) }));
            }
          },
          dispose: () => {},
        };
      },
    );

    const installed: InstalledObjectPlugin[] = [
      {
        manifest: typesetManifest,
        enabled: true,
        authorized: true,
        scope: 'workspace',
        rule: { manifest: typesetManifest, mode: 'recommended', integrity: typesetIntegrity, settings: {} },
      },
      {
        manifest: consumerManifest,
        enabled: true,
        authorized: true,
        scope: 'workspace',
        rule: { manifest: consumerManifest, mode: 'recommended', integrity: consumerIntegrity, settings: {} },
      },
    ];

    host.sync(workspace, installed);
    await vi.waitFor(() => expect(consumerReceive).toBeDefined());

    let seq = 0;
    const consumerRpc = async (method: string, params: Record<string, unknown>) => {
      const id = ++seq;
      consumerReceive!({ type: 'call', id, method, params });
      await vi.waitFor(() =>
        expect(
          consumerSent.some(
            (m) => (m as { id?: number; type?: string }).id === id && (m as { type?: string }).type === 'result',
          ),
        ).toBe(true),
      );
      return consumerSent.find(
        (m) => (m as { id?: number; type?: string }).id === id && (m as { type?: string }).type === 'result',
      ) as { result?: unknown; error?: string };
    };

    // 1. Another sandboxed module calls typeset.format via services
    // Note: editor.input-rules maps `，` -> `,`, so `,` stays `,` while `!` becomes `！` and CJK spacing applies!
    expect((await consumerRpc('services.available', { pluginId: 'typeset', service: 'format' })).result).toBe(true);
    const fromSandbox = await consumerRpc('services.call', {
      pluginId: 'typeset',
      service: 'format',
      payload: { text: '中文English,太棒了!\n' },
    });
    expect(fromSandbox.error).toBeUndefined();
    expect(fromSandbox.result).toEqual({
      text: '中文 English,太棒了！\n',
      changes: [
        { from: 2, to: 2, rule: 'cjk-spacing' },
        { from: 13, to: 14, rule: 'cjk-punctuation' },
      ],
    });

    // 2. Trusted module (tano.import) calls typeset.format via CapabilityBridge
    unregisterInputRules(); // Remove editor.input-rules -> comma now converts to full-width `，`!
    const fromTrusted = await bridge.callSandboxService<{ text: string; changes: unknown[] }>(
      'tano.import',
      ['tano.service.typeset.format'],
      'typeset',
      'format',
      { text: '导入Markdown,完成!\n' },
    );
    expect(fromTrusted.text).toBe('导入 Markdown，完成！\n');
    expect(fromTrusted.changes.length).toBeGreaterThan(0);

    host.dispose();
  });

  it('passes agent rewrite stage -> swap and rolls back a throwing candidate during observation window', async () => {
    const bundleRaw = await readFile(
      resolve(import.meta.dirname, '../../../packages/distro-docs/src/plugins/typeset/bundle.tano-plugin.json'),
      'utf8',
    );
    const v1PluginPkg = parsePluginPackage(bundleRaw);
    // Mirrors `modules.ts` (`convertPluginToKernelSandboxPackage(pkg, { origin: 'user' })`) so agent.suite can hot-swap it.
    const v1Converted = await convertPluginToKernelSandboxPackage(v1PluginPkg, { origin: 'user' });

    // Agent rewrites one visible behavior (v1.0.1) — clean candidate
    const v2PluginPkg = parsePluginPackage(
      JSON.stringify({
        ...v1PluginPkg,
        manifest: { ...v1PluginPkg.manifest, version: '1.0.1' },
        source: `${v1PluginPkg.source}\n// agent-visible-tweak:v1.0.1`,
      }),
    );
    const v2Converted = await convertPluginToKernelSandboxPackage(v2PluginPkg, { origin: 'user' });

    // Agent submits a broken candidate (v1.0.2) that fails inside observation window
    const brokenPluginPkg = parsePluginPackage(
      JSON.stringify({
        ...v1PluginPkg,
        manifest: { ...v1PluginPkg.manifest, version: '1.0.2' },
        source: `/* BROKEN_CANDIDATE */\nthrow new Error('agent regression');`,
      }),
    );
    const brokenConverted = await convertPluginToKernelSandboxPackage(brokenPluginPkg, { origin: 'user' });

    const terminatedVersions: string[] = [];
    const sandboxExecutor: SandboxExecutor = {
      start(pkg, hostApi) {
        const version = pkg.manifest.version;
        const isBroken = pkg.worker.includes('BROKEN_CANDIDATE');
        if (isBroken) {
          setTimeout(() => {
            hostApi.onFailure(new Error('agent regression during observe window'));
          }, 20);
        }
        return {
          ready: Promise.resolve(),
          call: async () => null,
          ping: async () => {},
          probe: async () => undefined,
          terminate() {
            terminatedVersions.push(version);
          },
        };
      },
    };

    const history = new Map<string, readonly import('@tano.page/kernel').ModuleVersion[]>();
    const kernel = createKernel({
      sandboxExecutor,
      sandboxObserveMs: 100,
      bootGuard: { read: () => [], setPending() {} },
      moduleStore: {
        ids: () => [...history.keys()],
        history: (id) => history.get(id) ?? [],
        save: (id, versions) => {
          history.set(id, versions);
        },
      },
      approve: async () => true,
    });

    // Provide real Tano SDK capabilities + any remaining test capabilities declared by converted package
    const extraCaps = (v1Converted.pkg.manifest.requires ?? [])
      .map((r) => r.name)
      .filter((name) => !tanoSdkCapabilityNames.includes(name));
    const providerMod: KernelModule = {
      manifest: {
        id: 'tano.test-host',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        provides: [...new Set([...tanoSdkCapabilityNames, ...extraCaps])],
      },
      activate(ctx) {
        provideTanoSdkCapabilities(ctx, {});
        for (const name of extraCaps) {
          ctx.provide(name, {});
        }
      },
    };
    await kernel.load(providerMod);

    // 1. Load initial v1.0.0
    await kernel.load(v1Converted.pkg);
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'typeset')?.manifest.version).toBe('1.0.0');

    // 2. Stage & swap (install draft) to agent-edited v1.0.1 -> succeeds after observation window
    const stageOk = await kernel.stage(v2Converted.pkg);
    if (!stageOk.ok) throw new Error(JSON.stringify(stageOk));
    expect(stageOk.ok).toBe(true);
    const swapV2 = await kernel.install(stageOk.draftId);
    expect(swapV2).toMatchObject({ ok: true });
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'typeset')?.manifest.version).toBe('1.0.1');
    expect(terminatedVersions).toContain('1.0.0');

    // 3. Stage & swap to broken v1.0.2 -> fails during observation window and rolls back to v1.0.1
    const stageBroken = await kernel.stage(brokenConverted.pkg);
    expect(stageBroken).toMatchObject({ ok: true });
    if (!stageBroken.ok) throw new Error(stageBroken.error);
    const brokenResult = await kernel.install(stageBroken.draftId);
    expect(brokenResult.ok).toBe(false);
    expect(brokenResult).toMatchObject({ ok: false, phase: 'observe' });
    // Old healthy version 1.0.1 remains active!
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'typeset')?.manifest.version).toBe('1.0.1');
    expect(terminatedVersions).toContain('1.0.2');
  });
});
