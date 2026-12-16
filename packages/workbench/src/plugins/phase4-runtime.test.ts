// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  parsePluginManifest,
  parsePluginPackage,
  type ExecutablePluginManifest,
  type Workspace,
} from '@tano.page/protocol';
import { PluginExecutionHost } from './host';
import { createCapabilityBridge } from '../kernel-host/factory/capability-bridge';
import { PluginPackageCache } from './catalog/packages';
import type { InstalledObjectPlugin } from './workspace-plugins';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: key => map.get(key) ?? null,
    key: index => [...map.keys()][index] ?? null,
    removeItem: key => {
      map.delete(key);
    },
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

const dummyWorkspace: Workspace = {
  id: 'ws-phase4',
  name: 'Phase 4 Lab',
  path: 'phase4-lab',
  readOnly: false,
  canManageSettings: true,
  files: [],
};

afterEach(() => {
  localStorage.clear();
});

describe('Phase 4 cross-plugin stateless services RPC', () => {
  it('lazily activates provider on service call, validates schemas, and blocks undeclared dependencies', async () => {
    const storage = createMemoryStorage();
    const cache = new PluginPackageCache(storage);

    const providerManifest = parsePluginManifest({
      manifestVersion: 2,
      apiVersion: 1,
      id: 'citation-provider',
      name: '引文服务',
      version: '1.0.0',
      description: '提供引文服务',
      objectTypes: [],
      relationTypes: [],
      permissions: [],
      networkOrigins: [],
      nativeCommands: [],
      commands: [],
      views: [],
      services: [
        {
          name: 'format',
          description: '格式化引文',
          parameters: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] },
          returns: { type: 'object', properties: { formatted: { type: 'string' } }, required: ['formatted'] },
        },
      ],
      activationEvents: ['onService:format'],
    }) as ExecutablePluginManifest;

    const consumerManifest = parsePluginManifest({
      manifestVersion: 2,
      apiVersion: 1,
      id: 'paper-consumer',
      name: '论文插件',
      version: '1.0.0',
      description: '调用引文服务',
      objectTypes: [],
      relationTypes: [],
      permissions: [],
      networkOrigins: [],
      nativeCommands: [],
      commands: [],
      views: [],
      usesServices: [{ pluginId: 'citation-provider', service: 'format', optional: true }],
    }) as ExecutablePluginManifest;

    const providerPkg = parsePluginPackage(JSON.stringify({ packageVersion: 1, manifest: providerManifest, source: '// provider' }));
    const consumerPkg = parsePluginPackage(JSON.stringify({ packageVersion: 1, manifest: consumerManifest, source: '// consumer' }));
    const providerIntegrity = await cache.put(providerPkg);
    const consumerIntegrity = await cache.put(consumerPkg);

    let consumerReceive: ((msg: unknown) => void) | undefined;
    const consumerSent: unknown[] = [];
    let providerActivations = 0;

    const host = new PluginExecutionHost(
      { call: vi.fn(async () => null) },
      () => {},
      {},
      storage,
      (source, receive) => {
        if (source === '// consumer') {
          consumerReceive = receive;
          queueMicrotask(() => receive({ type: 'ready' }));
          return { send: msg => consumerSent.push(msg), dispose: () => {} };
        }
        providerActivations++;
        queueMicrotask(() => receive({ type: 'ready' }));
        return {
          send: msg => {
            const m = msg as { type?: string; id?: number; kind?: string; name?: string; payload?: { args: { title: string }; callerPluginId: string } };
            if (m.type === 'invoke' && m.kind === 'service' && m.name === 'format') {
              receive({
                type: 'invoked',
                id: m.id,
                result: { formatted: `[${m.payload!.callerPluginId}] ${m.payload!.args.title}` },
              });
            }
          },
          dispose: () => {},
        };
      },
    );

    const installed: InstalledObjectPlugin[] = [
      {
        manifest: providerManifest,
        enabled: true,
        authorized: true,
        scope: 'workspace',
        rule: { manifest: providerManifest, mode: 'recommended', integrity: providerIntegrity, settings: {} },
      },
      {
        manifest: consumerManifest,
        enabled: true,
        authorized: true,
        scope: 'workspace',
        rule: { manifest: consumerManifest, mode: 'recommended', integrity: consumerIntegrity, settings: {} },
      },
    ];

    host.sync(dummyWorkspace, installed);
    await vi.waitFor(() => expect(consumerReceive).toBeDefined());
    // Provider stays lazy (idle) before first call!
    expect(providerActivations).toBe(0);

    let seq = 0;
    const rpc = async (method: string, params: Record<string, unknown>) => {
      const id = ++seq;
      consumerReceive!({ type: 'call', id, method, params });
      await vi.waitFor(() =>
        expect(consumerSent.some(msg => (msg as { id?: number; type?: string }).id === id && (msg as { type?: string }).type === 'result')).toBe(true),
      );
      return consumerSent.find(msg => (msg as { id?: number; type?: string }).id === id && (msg as { type?: string }).type === 'result') as {
        result?: unknown;
        error?: string;
      };
    };

    expect((await rpc('services.available', { pluginId: 'citation-provider', service: 'format' })).result).toBe(true);

    // Calling service wakes lazy provider and returns validated result
    const ok = await rpc('services.call', {
      pluginId: 'citation-provider',
      service: 'format',
      payload: { title: 'Attention Is All You Need' },
    });
    expect(providerActivations).toBe(1);
    expect(ok.error).toBeUndefined();
    expect(ok.result).toEqual({ formatted: '[paper-consumer] Attention Is All You Need' });

    // Schema validation rejects missing required parameter
    const badArgs = await rpc('services.call', {
      pluginId: 'citation-provider',
      service: 'format',
      payload: {},
    });
    expect(badArgs.error).toContain('缺少必填字段');

    // Undeclared dependency is rejected
    const undeclared = await rpc('services.call', {
      pluginId: 'other-plugin',
      service: 'secret',
      payload: {},
    });
    expect(undeclared.error).toContain('usesServices');

    host.dispose();
  });

  it('bridges PluginExecutionHost services.call <-> trusted CapabilityBridge in both directions', async () => {
    const storage = createMemoryStorage();
    const cache = new PluginPackageCache(storage);
    const bridge = createCapabilityBridge();

    const unregisterExposed = bridge.registerTrustedCapability('tano.editor.markdown', 'editor.input-rules', {
      enabled: true,
      approvalSummary: '只读读取编辑器输入规则',
      invoke: async (_payload, caller) => ({
        caller: caller.moduleId,
        pathScopes: caller.pathScopes ? [...caller.pathScopes] : null,
        rules: [{ input: '》', output: '> ' }],
      }),
    });
    const unregisterPrivate = bridge.registerTrustedCapability('tano.editor.markdown', 'editor.internal-buffer');

    const pluginManifest = parsePluginManifest({
      manifestVersion: 2,
      apiVersion: 1,
      id: 'typeset-bridge-demo',
      name: '排版桥测试',
      version: '1.0.0',
      description: '测试双向能力桥',
      objectTypes: [],
      relationTypes: [],
      permissions: [],
      networkOrigins: [],
      nativeCommands: [],
      commands: [],
      views: [],
      services: [{ name: 'format', description: '整理文本' }],
      usesServices: [
        { pluginId: 'editor', service: 'input-rules', optional: true },
        { pluginId: 'editor', service: 'internal-buffer', optional: true },
      ],
    }) as ExecutablePluginManifest;
    const pkg = parsePluginPackage(
      JSON.stringify({ packageVersion: 1, manifest: pluginManifest, source: '// typeset-bridge' }),
    );
    const integrity = await cache.put(pkg);

    let onPluginMessage: ((msg: unknown) => void) | undefined;
    const sentToPlugin: unknown[] = [];

    const host = new PluginExecutionHost(
      { call: vi.fn(async () => null) },
      () => {},
      { capabilityBridge: bridge },
      storage,
      (_source, receive) => {
        onPluginMessage = receive;
        queueMicrotask(() => receive({ type: 'ready' }));
        return {
          send(message: unknown) {
            sentToPlugin.push(message);
            const msg = message as {
              type?: string;
              id?: number;
              kind?: string;
              name?: string;
              payload?: { args?: { text?: string }; callerPluginId?: string };
            };
            if (msg.type === 'invoke' && msg.kind === 'service' && msg.name === 'format') {
              receive({
                type: 'invoked',
                id: msg.id,
                result: { formatted: `[${msg.payload?.callerPluginId}] ${(msg.payload?.args?.text ?? '').trim()}` },
              });
            }
          },
          dispose: () => {},
        };
      },
    );

    const workspace: Workspace = {
      id: 'ws-bridge-1',
      name: 'Bridge Workspace',
      path: '/bridge',
      readOnly: false,
      files: [],
    };
    const installation: InstalledObjectPlugin = {
      manifest: pluginManifest,
      enabled: true,
      authorized: true,
      scope: 'workspace',
      pathScopes: ['docs/'],
      rule: { manifest: pluginManifest, integrity, mode: 'recommended', settings: {}, pathScopes: ['docs/'] },
    };
    host.sync(workspace, [installation]);
    await vi.waitFor(() => expect(onPluginMessage).toBeDefined());

    let rpcSeq = 1;
    const rpc = async (method: string, params: Record<string, unknown>) => {
      const id = rpcSeq++;
      onPluginMessage!({ type: 'call', id, method, params });
      await vi.waitFor(() =>
        expect(
          sentToPlugin.some(
            (msg) => (msg as { id?: number; type?: string }).id === id && (msg as { type?: string }).type === 'result',
          ),
        ).toBe(true),
      );
      return sentToPlugin.find(
        (msg) => (msg as { id?: number; type?: string }).id === id && (msg as { type?: string }).type === 'result',
      ) as { result?: unknown; error?: string };
    };

    // 1. Sandboxed -> Trusted (exposed) succeeds
    expect((await rpc('services.available', { pluginId: 'editor', service: 'input-rules' })).result).toBe(true);
    const exposedRes = await rpc('services.call', {
      pluginId: 'editor',
      service: 'input-rules',
      payload: {},
    });
    expect(exposedRes.error).toBeUndefined();
    expect(exposedRes.result).toEqual({
      caller: 'typeset-bridge-demo',
      pathScopes: ['docs/'],
      rules: [{ input: '》', output: '> ' }],
    });

    // 2. Sandboxed -> Trusted (unexposed) is denied by default
    expect((await rpc('services.available', { pluginId: 'editor', service: 'internal-buffer' })).result).toBe(false);
    const unexposedRes = await rpc('services.call', {
      pluginId: 'editor',
      service: 'internal-buffer',
      payload: {},
    });
    expect(unexposedRes.error).toContain('未对沙箱模块开放');

    // 3. Trusted -> Sandboxed succeeds via CapabilityBridge
    const fromTrusted = await bridge.callSandboxService(
      'tano.import',
      ['tano.service.typeset-bridge-demo.format'],
      'typeset-bridge-demo',
      'format',
      { text: '  hello bridge  ' },
    );
    expect(fromTrusted).toEqual({ formatted: '[tano.import] hello bridge' });

    unregisterExposed();
    unregisterPrivate();
    host.dispose();
  });
});
