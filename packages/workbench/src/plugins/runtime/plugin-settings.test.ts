// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import {
  parsePluginManifest,
  resolvePluginSettingsWithDefaults,
  validatePluginSettingsAgainstSchema,
  type ExecutablePluginManifest,
  type Workspace,
} from '@tano.page/protocol';
import { PluginExecutionHost } from '../host';
import type { LegacyMockPluginSandbox as PluginSandbox } from '../kernel/plugin-sandbox-executor';
import type { InstalledObjectPlugin } from '../workspace-plugins';
import {
  buildPluginSettingsContributions,
  createPluginHostSettingsBridge,
  type PluginSettingsBridgeDeps,
} from './plugin-settings-bridge';

function makeManifest(overrides: Partial<ExecutablePluginManifest> = {}): ExecutablePluginManifest {
  return parsePluginManifest({
    manifestVersion: 2,
    apiVersion: 1,
    id: 'demo-settings',
    name: '设置示例插件',
    version: '1.0.0',
    description: '演示声明式设置与变更监听',
    objectTypes: [],
    relationTypes: [],
    permissions: ['ui'],
    networkOrigins: [],
    nativeCommands: [],
    commands: [],
    views: [],
    ...overrides,
  }) as ExecutablePluginManifest;
}

function makeWorkspace(overrides: Partial<Workspace> = {}): Workspace {
  return {
    id: 'ws-test',
    name: '测试工作区',
    path: '/test',
    readOnly: false,
    canDelete: true,
    canManageSettings: true,
    files: [],
    ...overrides,
  };
}

describe('P3 Plugin Settings Protocol & Host', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  it('validates extended settingsSchema, settingsSections, views.searchTerms, and rejects invalid declarations', () => {
    const valid = makeManifest({
      settingsSections: [{ id: 'connection', label: '连接', order: 10 }],
      settingsSchema: [
        {
          key: 'enabled',
          label: '启用同步',
          type: 'boolean',
          default: true,
          scope: 'user',
          section: 'connection',
          order: 1,
        },
        {
          key: 'endpoint',
          label: '服务地址',
          type: 'string',
          default: 'https://example.com',
          scope: 'device',
          section: 'connection',
          keywords: 'api url',
          enabledWhen: { key: 'enabled', equals: true },
        },
        {
          key: 'tags',
          label: '标签列表',
          type: 'string-list',
          default: ['work'],
          scope: 'workspace',
        },
        {
          key: 'accent',
          label: '标注色',
          type: 'color',
          default: '#222222',
        },
        {
          key: 'notes',
          label: '备注模板',
          type: 'text',
          default: 'line 1\nline 2',
        },
      ],
      views: [
        {
          id: 'advanced',
          label: '高级面板',
          location: 'settings',
          searchTerms: 'webhook token',
        },
      ],
    });
    expect(valid.settingsSchema).toHaveLength(5);
    expect(valid.settingsSections).toHaveLength(1);
    expect(valid.views[0].searchTerms).toBe('webhook token');

    // Defaults & validation work for new types
    const resolved = resolvePluginSettingsWithDefaults({}, valid.settingsSchema);
    expect(resolved).toEqual({
      enabled: true,
      endpoint: 'https://example.com',
      tags: ['work'],
      accent: '#222222',
      notes: 'line 1\nline 2',
    });
    expect(() =>
      validatePluginSettingsAgainstSchema({ accent: 'not-hex' }, valid.settingsSchema),
    ).toThrow(/#rrggbb/);

    // Invalid type 'custom' rejected
    expect(() =>
      makeManifest({
        settingsSchema: [{ key: 'x', label: 'X', type: 'custom' as never }],
      }),
    ).toThrow();

    // Invalid scope rejected
    expect(() =>
      makeManifest({
        settingsSchema: [{ key: 'x', label: 'X', type: 'boolean', scope: 'global' as never }],
      }),
    ).toThrow();

    // enabledWhen referencing undeclared key rejected
    expect(() =>
      makeManifest({
        settingsSchema: [
          {
            key: 'x',
            label: 'X',
            type: 'boolean',
            enabledWhen: { key: 'missing', equals: true },
          },
        ],
      }),
    ).toThrow(/条件依赖/);
  });

  it('enforces schema whitelist, workspace settings_forbidden, live settings.changed push, and lazy-idle preservation', async () => {
    const manifest = makeManifest({
      settingsSchema: [
        { key: 'title', label: '标题', type: 'string', default: '默认', scope: 'workspace' },
        { key: 'compact', label: '紧凑模式', type: 'boolean', default: false, scope: 'device' },
      ],
    });

    const sentMessages: unknown[] = [];
    let onMessageFromWorker: ((msg: unknown) => void) | undefined;
    let factoryCalls = 0;

    const factory = (_source: string, onMessage: (msg: unknown) => void): PluginSandbox => {
      factoryCalls += 1;
      onMessageFromWorker = onMessage;
      return {
        send(message: unknown) {
          sentMessages.push(message);
        },
        dispose: vi.fn(),
      };
    };

    const workspace = makeWorkspace({ readOnly: false, canManageSettings: true });
    let currentInstallation: InstalledObjectPlugin = {
      manifest,
      enabled: true,
      authorized: true,
      scope: 'workspace',
      system: true,
      rule: {
        manifest,
        mode: 'optional',
        settings: { title: '初始' },
      },
    };

    const host = new PluginExecutionHost(
      { call: async () => null },
      () => {},
      { host: { coreVersion: '0.19.0', platform: 'desktop-local' } },
      window.localStorage,
      factory,
    );

    const { PluginPackageCache } = await import('../catalog/packages');
    const cache = new PluginPackageCache(window.localStorage);
    const pkg = {
      packageVersion: 1 as const,
      manifest,
      source: 'export default function activate() {}',
    };
    const integrity = await cache.put(pkg);
    currentInstallation = {
      ...currentInstallation,
      system: false,
      rule: { ...currentInstallation.rule!, integrity },
    };

    host.sync(workspace, [currentInstallation]);
    // Wait for async cache resolve
    await new Promise((r) => setTimeout(r, 20));
    expect(factoryCalls).toBe(1);
    onMessageFromWorker?.({ type: 'ready' });

    const callWorkerRpc = async (id: number, method: string, params: Record<string, unknown> = {}) => {
      const beforeLen = sentMessages.length;
      onMessageFromWorker?.({ type: 'call', id, method, params });
      await new Promise((r) => setTimeout(r, 10));
      return sentMessages.slice(beforeLen).find((m) => (m as { id?: number }).id === id) as {
        result?: unknown;
        error?: string;
        code?: string;
      };
    };

    // 1. settings.get returns effective defaults merged with rule.settings
    const allRes = await callWorkerRpc(1, 'settings.get');
    expect(allRes?.result).toEqual({ title: '初始', compact: false });
    const oneRes = await callWorkerRpc(2, 'settings.get', { key: 'title' });
    expect(oneRes?.result).toBe('初始');

    // 2. settings.set rejects undeclared key
    const undeclaredRes = await callWorkerRpc(3, 'settings.set', { key: 'secretKey', value: 'x' });
    expect(undeclaredRes?.code).toBe('PERMISSION_DENIED');

    // 3. settings.set succeeds for declared key
    const okSet = await callWorkerRpc(4, 'settings.set', { key: 'title', value: '新标题' });
    expect(okSet?.error).toBeUndefined();
    const afterSet = await callWorkerRpc(5, 'settings.get', { key: 'title' });
    expect(afterSet?.result).toBe('新标题');

    // 4. Unsubscribed legacy plugin restarts on settings change and reads new settings from context() (B2)
    sentMessages.length = 0;
    const updatedInstallation: InstalledObjectPlugin = {
      ...currentInstallation,
      rule: { ...currentInstallation.rule!, settings: { title: '面板更新' } },
    };
    host.sync(workspace, [updatedInstallation]);
    await new Promise((r) => setTimeout(r, 20));
    expect(factoryCalls).toBe(2); // Restarted for backward compatibility!
    onMessageFromWorker?.({ type: 'ready' });
    const afterRestartCtx = await callWorkerRpc(10, 'context');
    expect((afterRestartCtx?.result as { settings?: Record<string, unknown> })?.settings?.title).toBe(
      '面板更新',
    );

    // 4b. Subscribed plugin (sent settings.subscribed) receives settings.changed WITHOUT restarting (B2)
    onMessageFromWorker?.({ type: 'settings.subscribed' });
    sentMessages.length = 0;
    const secondUpdate: InstalledObjectPlugin = {
      ...currentInstallation,
      rule: { ...currentInstallation.rule!, settings: { title: '热更新' } },
    };
    host.sync(workspace, [secondUpdate]);
    expect(factoryCalls).toBe(2); // No worker restart!
    expect(sentMessages).toContainEqual({ type: 'settings.changed', keys: ['title'] });

    // 5. Workspace without permission returns structured code 'settings_forbidden'
    host.sync(makeWorkspace({ readOnly: true, canManageSettings: false }), [secondUpdate]);
    await new Promise((r) => setTimeout(r, 20));
    onMessageFromWorker?.({ type: 'ready' });
    const forbiddenRes = await callWorkerRpc(6, 'settings.set', { key: 'title', value: '拒绝' });
    expect(forbiddenRes?.code).toBe('settings_forbidden');

    // 6. Idle (lazy activationEvents) plugin is NOT woken by setting changes
    const lazyManifest = makeManifest({
      id: 'lazy-plugin',
      name: '懒加载插件',
      activationEvents: ['onCommand:run'],
      commands: [{ id: 'run', label: '运行' }],
      settingsSchema: [{ key: 'flag', label: '开关', type: 'boolean', default: false }],
    });
    const lazyIntegrity = await cache.put({
      packageVersion: 1,
      manifest: lazyManifest,
      source: 'export default function activate() {}',
    });
    const lazyInstall: InstalledObjectPlugin = {
      manifest: lazyManifest,
      enabled: true,
      authorized: true,
      scope: 'workspace',
      system: false,
      rule: { manifest: lazyManifest, mode: 'optional', integrity: lazyIntegrity, settings: { flag: false } },
    };
    const callsBeforeLazy = factoryCalls;
    host.sync(workspace, [lazyInstall]);
    expect(factoryCalls).toBe(callsBeforeLazy); // still idle
    host.notifySettingsChanged('lazy-plugin', ['flag'], { flag: true });
    expect(factoryCalls).toBe(callsBeforeLazy); // still idle, NOT woken!

    host.dispose();
  });

  it('registers legacy plugins without new fields cleanly and routes scope storage via bridge', async () => {
    const legacyManifest = makeManifest({
      id: 'legacy-plugin',
      name: '旧插件',
      settingsSchema: [
        { key: 'api-url', label: '接口地址', type: 'string', default: 'https://legacy.test' },
      ],
    });
    const installation: InstalledObjectPlugin = {
      manifest: legacyManifest,
      enabled: true,
      authorized: true,
      scope: 'workspace',
      system: false,
      rule: {
        manifest: legacyManifest,
        mode: 'optional',
        settings: { 'api-url': 'https://saved.test' },
      },
    };
    const changes: unknown[] = [];
    const notifications: { pluginId: string; keys: string[] }[] = [];
    const deps: PluginSettingsBridgeDeps = {
      getPrincipal: () => 'device',
      getWorkspace: () => makeWorkspace(),
      getInstalledPlugins: () => [installation],
      canManagePlugins: () => true,
      changePlugin: async (c) => {
        changes.push(c);
        if ('settings' in c && c.settings) {
          installation.rule!.settings = { ...c.settings };
        }
      },
      notifySettingsChanged: (pluginId, keys) => {
        notifications.push({ pluginId, keys });
      },
    };

    const { sections, settings } = buildPluginSettingsContributions(deps, [installation]);
    expect(sections).toHaveLength(1);
    expect(sections[0]).toMatchObject({ id: 'plugin.legacy-plugin', group: 'modules' });
    expect(settings).toHaveLength(1);
    expect(settings[0].scope).toBe('workspace');
    expect(settings[0].backing?.get()).toBe('https://saved.test');

    const hostBridge = createPluginHostSettingsBridge(deps);
    await hostBridge.set('legacy-plugin', legacyManifest.settingsSchema, 'api-url', 'https://next.test');
    expect(changes).toHaveLength(1);
    expect(notifications).toEqual([{ pluginId: 'legacy-plugin', keys: ['api-url'] }]);
    expect(hostBridge.get('legacy-plugin', legacyManifest.settingsSchema, 'api-url')).toBe(
      'https://next.test',
    );
  });

  it('treats scope:"workspace" fields on user-installed plugins as user-scoped without writing workspace policy (B4)', async () => {
    const userManifest = makeManifest({
      id: 'user-only-plugin',
      name: '用户级插件',
      settingsSchema: [
        { key: 'ws-field', label: '工作区字段', type: 'string', default: 'init', scope: 'workspace' },
      ],
    });
    const { installUserPlugin } = await import('../user-plugins');
    await installUserPlugin(
      userManifest,
      { packageVersion: 1, manifest: userManifest, source: 'export default function() {}' },
      { storage: window.localStorage, principal: 'device' },
    );

    const installation: InstalledObjectPlugin = {
      manifest: userManifest,
      enabled: true,
      authorized: true,
      scope: 'user',
      system: false,
      rule: {
        manifest: userManifest,
        mode: 'optional',
        settings: {},
      },
    };
    const workspacePolicyWrites: unknown[] = [];
    const deps: PluginSettingsBridgeDeps = {
      getPrincipal: () => 'device',
      getWorkspace: () => makeWorkspace(),
      getInstalledPlugins: () => [installation],
      canManagePlugins: () => true,
      changePlugin: async (c) => {
        workspacePolicyWrites.push(c);
      },
      notifySettingsChanged: () => {},
      storage: window.localStorage,
    };

    const { settings } = buildPluginSettingsContributions(deps, [installation]);
    expect(settings).toHaveLength(1);
    expect(settings[0].scope).toBe('user');

    await settings[0].backing!.set('saved-locally');
    expect(workspacePolicyWrites).toHaveLength(0);
    expect(settings[0].backing!.get()).toBe('saved-locally');
  });

  it('restarts unsubscribed plugins and pushes to subscribed plugins when edited via plugin-settings-bridge (R1)', async () => {
    const manifest = makeManifest({
      id: 'bridge-restart-plugin',
      name: '桥接重启测试插件',
      settingsSchema: [
        { key: 'endpoint', label: '地址', type: 'string', default: 'https://initial.test' },
      ],
    });
    const { installUserPlugin } = await import('../user-plugins');
    const record = await installUserPlugin(
      manifest,
      { packageVersion: 1, manifest, source: 'export default function activate() {}' },
      { storage: window.localStorage, principal: 'device' },
    );

    const installation: InstalledObjectPlugin = {
      manifest,
      enabled: true,
      authorized: true,
      scope: 'user',
      system: false,
      rule: {
        manifest,
        mode: 'optional',
        integrity: record.integrity,
        settings: {},
      },
    };
    const workspace = makeWorkspace();
    const sentMessages: unknown[] = [];
    let onMessageFromWorker: ((msg: unknown) => void) | undefined;
    let factoryCalls = 0;

    const factory = (_source: string, onMessage: (msg: unknown) => void): PluginSandbox => {
      factoryCalls += 1;
      onMessageFromWorker = onMessage;
      return {
        send(message: unknown) {
          sentMessages.push(message);
        },
        dispose: vi.fn(),
      };
    };

    let host!: PluginExecutionHost;
    const deps: PluginSettingsBridgeDeps = {
      getPrincipal: () => 'device',
      getWorkspace: () => workspace,
      getInstalledPlugins: () => [installation],
      canManagePlugins: () => true,
      changePlugin: async () => {},
      notifySettingsChanged: (pluginId, keys, nextSettings, options) => {
        host.notifySettingsChanged(pluginId, keys, nextSettings, options);
      },
      storage: window.localStorage,
    };

    host = new PluginExecutionHost(
      { call: async () => null },
      () => {},
      {
        host: { coreVersion: '0.19.0', platform: 'desktop-local' },
        hostMode: 'local',
        settings: createPluginHostSettingsBridge(deps),
      },
      window.localStorage,
      factory,
    );

    const callWorkerRpc = async (id: number, method: string, params: Record<string, unknown> = {}) => {
      const beforeLen = sentMessages.length;
      onMessageFromWorker?.({ type: 'call', id, method, params });
      await new Promise((r) => setTimeout(r, 10));
      return sentMessages.slice(beforeLen).find((m) => (m as { id?: number }).id === id) as {
        result?: unknown;
        error?: string;
        code?: string;
      };
    };

    host.sync(workspace, [installation]);
    await new Promise((r) => setTimeout(r, 20));
    expect(factoryCalls).toBe(1);
    onMessageFromWorker?.({ type: 'ready' });

    const initialCtx = await callWorkerRpc(1, 'context');
    expect((initialCtx?.result as { settings?: Record<string, unknown> })?.settings?.endpoint).toBe(
      'https://initial.test',
    );

    const { settings } = buildPluginSettingsContributions(deps, [installation]);
    expect(settings).toHaveLength(1);

    // 1. Write via plugin-settings-bridge while plugin has NOT subscribed -> restarts & reads new value
    await settings[0].backing!.set('https://bridge-updated.test');
    await new Promise((r) => setTimeout(r, 20));
    expect(factoryCalls).toBe(2);
    onMessageFromWorker?.({ type: 'ready' });

    const restartedCtx = await callWorkerRpc(2, 'context');
    expect((restartedCtx?.result as { settings?: Record<string, unknown> })?.settings?.endpoint).toBe(
      'https://bridge-updated.test',
    );

    // 2. Subsequent sync with the same updated settings must NOT double-restart
    host.sync(workspace, [
      {
        ...installation,
        rule: { ...installation.rule!, settings: { endpoint: 'https://bridge-updated.test' } },
      },
    ]);
    await new Promise((r) => setTimeout(r, 20));
    expect(factoryCalls).toBe(2);

    // 3. Plugin self-write via tano.settings.set while unsubscribed must succeed without mid-RPC restart
    const selfSet = await callWorkerRpc(3, 'settings.set', {
      key: 'endpoint',
      value: 'https://self-write.test',
    });
    expect(selfSet?.error).toBeUndefined();
    expect(factoryCalls).toBe(2);

    // 4. Second external write via bridge restarts again (restarted session keeps restart handler)
    await settings[0].backing!.set('https://second-edit.test');
    await new Promise((r) => setTimeout(r, 20));
    expect(factoryCalls).toBe(3);
    onMessageFromWorker?.({ type: 'ready' });
    const secondCtx = await callWorkerRpc(4, 'context');
    expect((secondCtx?.result as { settings?: Record<string, unknown> })?.settings?.endpoint).toBe(
      'https://second-edit.test',
    );

    // 5. Once subscribed, bridge write pushes settings.changed WITHOUT restarting
    onMessageFromWorker?.({ type: 'settings.subscribed' });
    sentMessages.length = 0;
    await settings[0].backing!.set('https://live-push.test');
    await new Promise((r) => setTimeout(r, 20));
    expect(factoryCalls).toBe(3);
    expect(sentMessages).toContainEqual({ type: 'settings.changed', keys: ['endpoint'] });

    host.dispose();
  });

  it('enforces canManageWorkspaceSettings with hostMode in host settings.set (R4)', async () => {
    const manifest = makeManifest({
      id: 'web-perm-plugin',
      name: '网页权限插件',
      settingsSchema: [
        { key: 'title', label: '标题', type: 'string', default: '默认', scope: 'workspace' },
      ],
    });
    const { PluginPackageCache } = await import('../catalog/packages');
    const cache = new PluginPackageCache(window.localStorage);
    const integrity = await cache.put({
      packageVersion: 1,
      manifest,
      source: 'export default function activate() {}',
    });
    const installation: InstalledObjectPlugin = {
      manifest,
      enabled: true,
      authorized: true,
      scope: 'workspace',
      system: false,
      rule: { manifest, mode: 'optional', integrity, settings: {} },
    };

    const runSetAttempt = async (
      hostMode: 'web' | 'local',
      canManageSettings: boolean | undefined,
    ) => {
      const sentMessages: unknown[] = [];
      let onMessageFromWorker: ((msg: unknown) => void) | undefined;
      const host = new PluginExecutionHost(
        { call: async () => null },
        () => {},
        {
          host: { coreVersion: '0.19.0', platform: hostMode === 'web' ? 'web' : 'desktop-local' },
          hostMode,
        },
        window.localStorage,
        (_source, onMessage) => {
          onMessageFromWorker = onMessage;
          return {
            send(message) {
              sentMessages.push(message);
            },
            dispose: vi.fn(),
          };
        },
      );
      host.sync(makeWorkspace({ readOnly: false, canManageSettings }), [installation]);
      await new Promise((r) => setTimeout(r, 20));
      onMessageFromWorker?.({ type: 'ready' });
      onMessageFromWorker?.({
        type: 'call',
        id: 1,
        method: 'settings.set',
        params: { key: 'title', value: '改写' },
      });
      await new Promise((r) => setTimeout(r, 10));
      const res = sentMessages.find((m) => (m as { id?: number }).id === 1) as {
        error?: string;
        code?: string;
      };
      host.dispose();
      return res;
    };

    // In web mode, undefined canManageSettings must be denied (previously allowed by `!== false`)
    const webUndefined = await runSetAttempt('web', undefined);
    expect(webUndefined?.code).toBe('settings_forbidden');

    // In web mode, explicit canManageSettings: true is allowed
    const webAllowed = await runSetAttempt('web', true);
    expect(webAllowed?.error).toBeUndefined();

    // In local mode, undefined canManageSettings defaults to allowed
    const localUndefined = await runSetAttempt('local', undefined);
    expect(localUndefined?.error).toBeUndefined();
  });
});
