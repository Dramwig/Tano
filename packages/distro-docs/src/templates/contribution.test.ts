// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createKernel, KERNEL_ABI_VERSION } from '@tano.page/kernel';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { createApp, h, nextTick } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { configureWorkbench } from '@tano.page/workbench/runtime';
import {
  createWorkbenchContributionRegistry,
  shellContribution,
  type FactoryContributionContext,
} from '@tano.page/workbench/shell/contributions';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import {
  CapabilityBridgeError,
  createCapabilityBridge,
} from '@tano.page/workbench/kernel-host/factory/capability-bridge';
import {
  tanoFactoryModuleLoaders,
  tanoWorkbenchDistroManifest,
} from '../kernel-host/factory/distro-manifest';
import {
  createFactoryModuleLoader,
  factoryCapabilityNames,
  provideFactoryContributionCapabilities,
} from '@tano.page/workbench/kernel-host/factory/modules';
import { nameTemplate, saveTemplate } from './workspace-templates';
import {
  TEMPLATES_LIST_APPROVAL_SUMMARY,
  TEMPLATES_RENDER_APPROVAL_SUMMARY,
} from './types';
import MarketplaceFeaturedSection from '../plugins/components/center/MarketplaceFeaturedSection.vue';
import activatePeriodicNotes from '../../../../examples/plugins/periodic-notes/main';
import type { PluginDocumentEntry, PluginJson, TanoPluginApi } from '@tano.page/protocol/plugin-sdk';

async function bootTemplatesHost() {
  localStorage.clear();
  const adapter = new DemoAdapter({
    files: {
      '模板/备用日记.md': '# 备用 {{date:YYYY年M月D日}}\n\n普通模板正文\n',
    },
  });
  const templateMarkdown = nameTemplate(
    [
      '---',
      'category: daily',
      'owner: "{{owner}}"',
      '---',
      '# {{title}} · {{date:YYYY年M月D日}} ({{weekday}})',
      '周：{{week}}，昨日：{{yesterday}}，明日：{{tomorrow}}，时间：{{time}}',
      '日程：{{agenda}}',
      '团队：{{team}} / {{badge:pro}}',
      '保留：{{unknown_var}}',
      '',
    ].join('\n'),
    '工作区日报',
  );
  const templatePath = await saveTemplate(adapter, templateMarkdown);
  const refreshed = await adapter.refresh();
  const templateFile = refreshed.files.find((file) => file.path === templatePath)!;

  const pinia = configureWorkbench(createPinia(), { adapter, native: false, mobile: false });
  setActivePinia(pinia);
  const store = useWorkspaceStore(pinia);
  await store.initialize();

  const kernel = createKernel({ protectedModuleIds: ['tano.workbench'] });
  const registry = createWorkbenchContributionRegistry();
  const bridge = createCapabilityBridge();
  const context: FactoryContributionContext = {
    pinia,
    store,
    native: false,
    mobile: false,
  };

  await kernel.load({
    manifest: {
      id: 'tano.workbench',
      version: tanoWorkbenchDistroManifest.version,
      abi: KERNEL_ABI_VERSION,
      origin: 'factory',
      domain: 'trusted',
      provides: [...factoryCapabilityNames, 'workspace.file-navigation'],
    },
    activate(ctx) {
      ctx.onDispose(
        registry.register({
          id: shellContribution.id,
          contributions: shellContribution.create(context)!,
        }),
      );
      provideFactoryContributionCapabilities(ctx, registry);
      ctx.provide('workspace.file-navigation', {});
    },
  });

  const templatesEntry = tanoWorkbenchDistroManifest.modules.find(
    (entry) => entry.id === 'tano.templates',
  )!;
  const onError = vi.fn();
  const loader = createFactoryModuleLoader(kernel, registry, context, {
    manifest: {
      ...tanoWorkbenchDistroManifest,
      modules: [templatesEntry],
    },
    loaders: {
      'tano.templates': tanoFactoryModuleLoaders['tano.templates']!,
    },
    capabilityBridge: bridge,
    onError,
  });
  await loader.start();

  return {
    adapter,
    pinia,
    store,
    kernel,
    registry,
    bridge,
    loader,
    onError,
    templatePath,
    templateFileId: templateFile.id,
    templateMarkdown,
    async cleanup() {
      await loader.stop();
      store.dispose();
      disposePinia(pinia);
    },
  };
}

describe('tano.templates factory trusted module', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('exposes templates.list and templates.render over CapabilityBridge without leaking .tano/ paths and rejects unexposed capabilities', async () => {
    const env = await bootTemplatesHost();
    try {
      expect(env.onError).not.toHaveBeenCalled();

      // Approval summaries & exposure flags
      const listApproval = env.bridge.describeForApproval('templates', 'list');
      const renderApproval = env.bridge.describeForApproval('templates', 'render');
      const manageApproval = env.bridge.describeForApproval('templates', 'manage');
      expect(listApproval).toMatchObject({
        capabilityName: 'templates.list',
        providerModuleId: 'tano.templates',
        exposed: true,
        approvalSummary: TEMPLATES_LIST_APPROVAL_SUMMARY,
      });
      expect(listApproval?.approvalSummary).toContain('只读列出与渲染工作区模板');
      expect(renderApproval).toMatchObject({
        capabilityName: 'templates.render',
        providerModuleId: 'tano.templates',
        exposed: true,
        approvalSummary: TEMPLATES_RENDER_APPROVAL_SUMMARY,
      });
      expect(renderApproval?.approvalSummary).toContain('只读列出与渲染工作区模板');
      expect(manageApproval?.exposed).toBe(false);

      expect(env.bridge.isTrustedCapabilityAvailableForSandbox('templates', 'list')).toBe(true);
      expect(env.bridge.isTrustedCapabilityAvailableForSandbox('templates', 'render')).toBe(true);
      expect(env.bridge.isTrustedCapabilityAvailableForSandbox('templates', 'manage')).toBe(false);

      // 1. Call templates.list from sandbox
      const listed = await env.bridge.callTrustedCapabilityFromSandbox<{
        templates: Array<Record<string, unknown>>;
      }>({ moduleId: 'periodic-notes', origin: 'factory' }, 'templates', 'list', {});

      const workspaceItem = listed.templates.find((item) => item.id === env.templateFileId);
      expect(workspaceItem).toBeDefined();
      expect(workspaceItem).toEqual({
        id: env.templateFileId,
        name: '工作区日报',
        shape: 'page',
        source: 'workspace',
        variables: expect.arrayContaining([
          'owner',
          'title',
          'date',
          'weekday',
          'week',
          'yesterday',
          'tomorrow',
          'time',
          'agenda',
          'team',
          'badge',
          'unknown_var',
        ]),
      });
      // Security: never expose `.tano/` path, raw files, or snapshot
      expect(JSON.stringify(listed)).not.toContain('.tano/');
      expect(workspaceItem).not.toHaveProperty('path');
      expect(workspaceItem).not.toHaveProperty('content');
      expect(workspaceItem).not.toHaveProperty('snapshot');
      expect(workspaceItem).not.toHaveProperty('files');

      const builtinOnly = await env.bridge.callTrustedCapabilityFromSandbox<{
        templates: Array<{ source: string; shape: string }>;
      }>(
        { moduleId: 'periodic-notes', origin: 'factory' },
        'templates',
        'list',
        { source: 'builtin', shape: 'page' },
      );
      expect(builtinOnly.templates.length).toBeGreaterThan(0);
      expect(builtinOnly.templates.every((item) => item.source === 'builtin' && item.shape === 'page')).toBe(true);

      // 2. Register a variable provider and call templates.render by templateId
      const templatesService = env.registry.service('templates')!;
      const unregisterProvider = templatesService.registerVariableProvider({
        id: 'test-org-vars',
        names: ['team', 'badge'],
        resolve(name, arg) {
          if (name === 'team') return '同页内核组';
          if (name === 'badge') return `[${(arg ?? 'std').toUpperCase()}]`;
          return undefined;
        },
      });

      const rendered = await env.bridge.callTrustedCapabilityFromSandbox<{
        content: string;
        templateId?: string;
        variables: string[];
        unresolved: string[];
      }>(
        { moduleId: 'periodic-notes', origin: 'factory' },
        'templates',
        'render',
        {
          templateId: env.templateFileId,
          variables: {
            title: '2026-12-11',
            date: '2026-12-11',
            owner: 'Alice "QA"',
            agenda: '- 10:00 评审',
          },
          weekStart: 'monday',
          now: new Date(2026, 11, 11, 8, 45).toISOString(),
        },
      );

      expect(rendered.templateId).toBe(env.templateFileId);
      expect(rendered.content).not.toContain('tanoTemplate');
      expect(rendered.content).toContain('category: daily');
      expect(rendered.content).toContain('# 2026-12-11 · 2026年12月11日 (星期五)');
      expect(rendered.content).toContain('周：2026-W50，昨日：2026-12-10，明日：2026-12-12，时间：08:45');
      expect(rendered.content).toContain('日程：- 10:00 评审');
      expect(rendered.content).toContain('团队：同页内核组 / [PRO]');
      expect(rendered.content).toContain('保留：{{unknown_var}}');
      expect(rendered.unresolved).toEqual(['unknown_var']);

      // Caller variables take precedence over providers, and unregistering removes the provider
      const overridden = await env.bridge.callTrustedCapabilityFromSandbox<{ content: string }>(
        { moduleId: 'periodic-notes', origin: 'factory' },
        'templates',
        'render',
        {
          content: '{{team}} · {{date:YYYY-[Q]Q}}',
          variables: { team: '覆盖值', date: '2026-04-05' },
        },
      );
      expect(overridden.content).toBe('覆盖值 · 2026-Q2');

      unregisterProvider();
      const afterUnregister = await env.bridge.callTrustedCapabilityFromSandbox<{
        content: string;
        unresolved: string[];
      }>(
        { moduleId: 'periodic-notes', origin: 'factory' },
        'templates',
        'render',
        { content: '团队：{{team}}' },
      );
      expect(afterUnregister.content).toBe('团队：{{team}}');
      expect(afterUnregister.unresolved).toEqual(['team']);

      // 3. Unexposed capability (`templates.manage`) MUST be rejected with NOT_EXPOSED_TO_SANDBOX
      await expect(
        env.bridge.callTrustedCapabilityFromSandbox(
          { moduleId: 'periodic-notes', origin: 'factory' },
          'templates',
          'manage',
          {},
        ),
      ).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof CapabilityBridgeError && error.code === 'NOT_EXPOSED_TO_SANDBOX',
      );
    } finally {
      await env.cleanup();
    }
  });

  it('degrades cleanly on unload without touching .tano/templates/ files and restores on reload', async () => {
    const env = await bootTemplatesHost();
    const root = document.createElement('div');
    document.body.append(root);
    let app: ReturnType<typeof createApp> | undefined;
    try {
      // Mount MarketplaceFeaturedSection bound reactively to registry.service('templates')
      app = createApp(() =>
        h(MarketplaceFeaturedSection, {
          query: '',
          plugins: [],
          installedById: new Map(),
          busy: false,
          pending: '',
          templatesService: env.registry.service('templates'),
        }),
      );
      app.use(env.pinia);
      app.mount(root);
      await nextTick();

      // Active state: UI entries and commands are present
      expect(env.registry.service('templates')).toBeDefined();
      expect(env.registry.get('commands', 'workbench.templates')).toBeDefined();
      expect(env.registry.get('commands', 'workbench.new-from-template')).toBeDefined();
      expect(root.querySelector('[aria-label="精选模板"]')).not.toBeNull();
      expect(root.querySelector('.banner-templates')).not.toBeNull();

      // Unload tano.templates
      await env.loader.unload('tano.templates');
      await nextTick();

      expect(env.registry.service('templates')).toBeUndefined();
      expect(env.registry.get('commands', 'workbench.templates')).toBeUndefined();
      expect(env.registry.get('commands', 'workbench.new-from-template')).toBeUndefined();
      expect(root.querySelector('[aria-label="精选模板"]')).toBeNull();
      expect(root.querySelector('.banner-templates')).toBeNull();

      expect(env.bridge.isTrustedCapabilityAvailableForSandbox('templates', 'list')).toBe(false);
      expect(env.bridge.isTrustedCapabilityAvailableForSandbox('templates', 'render')).toBe(false);
      await expect(
        env.bridge.callTrustedCapabilityFromSandbox(
          { moduleId: 'periodic-notes', origin: 'factory' },
          'templates',
          'list',
          {},
        ),
      ).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof CapabilityBridgeError && error.code === 'PROVIDER_UNAVAILABLE',
      );

      // Workspace store templates operations reject cleanly while unloaded
      await expect(env.store.templates(env.store.workspace!.id)).rejects.toThrow('文档模板模块未启用');

      // `.tano/templates/` file on disk remains completely untouched
      const persisted = await env.adapter.read(env.templatePath);
      expect(persisted.content).toBe(env.templateMarkdown);

      // Reload tano.templates -> everything comes back from disk
      await env.loader.load('tano.templates');
      await nextTick();

      expect(env.registry.service('templates')).toBeDefined();
      expect(env.registry.get('commands', 'workbench.templates')).toBeDefined();
      expect(root.querySelector('[aria-label="精选模板"]')).not.toBeNull();
      const reloadedList = await env.bridge.callTrustedCapabilityFromSandbox<{
        templates: Array<{ id: string; source: string }>;
      }>({ moduleId: 'periodic-notes', origin: 'factory' }, 'templates', 'list', {
        source: 'workspace',
      });
      expect(reloadedList.templates.map((item) => item.id)).toContain(env.templateFileId);
    } finally {
      app?.unmount();
      root.remove();
      await env.cleanup();
    }
  });

  it('connects periodic-notes to tano.templates via CapabilityBridge and degrades automatically when tano.templates unloads', async () => {
    const env = await bootTemplatesHost();
    try {
      const docs = new Map<string, { id: string; path: string; content: string; hash: string }>();
      docs.set('fallback-tpl', {
        id: 'fallback-tpl',
        path: '模板/备用日记.md',
        content: '# 备用 {{date:YYYY年M月D日}} ({{weekday}})\n\n普通文件正文\n',
        hash: 'h-fallback',
      });
      let seq = 1;
      const settings: Record<string, unknown> = {
        'daily.template-id': env.templateFileId,
        'daily.template': '模板/备用日记.md',
      };
      const services = new Map<string, (payload: PluginJson, caller: { pluginId: string }) => Promise<PluginJson>>();
      let renderedSettingsView: unknown;

      const tano = {
        context: vi.fn(async () => ({ workspaceId: env.store.workspace!.id, pluginId: 'periodic-notes', settings })),
        settings: {
          get: vi.fn(async (key?: string) => (key ? settings[key] : settings)),
          set: vi.fn(async (key: string, value: unknown) => {
            settings[key] = value;
          }),
          onDidChange: vi.fn(() => () => {}),
        },
        lifecycle: { onDeactivate: vi.fn(() => () => {}) },
        documents: {
          query: vi.fn(async () => ({
            items: [...docs.values()].map(
              (d): PluginDocumentEntry => ({
                id: d.id,
                name: d.path.split('/').at(-1)!,
                path: d.path,
                readOnly: false,
              }),
            ),
          })),
          read: vi.fn(async (id: string) => {
            const doc = docs.get(id);
            if (!doc) throw new Error('NOT_FOUND');
            return { ...doc };
          }),
          create: vi.fn(async (path: string, content: string) => {
            const id = `doc-${seq++}`;
            docs.set(id, { id, path, content, hash: `h-${seq}` });
            return { id, path };
          }),
          edit: vi.fn(),
          open: vi.fn(),
        },
        editor: { active: vi.fn(async () => null) },
        commands: { register: vi.fn(async () => {}) },
        views: {
          render: vi.fn(async (_id: string, tree: unknown) => {
            renderedSettingsView = tree;
          }),
          renderCustom: vi.fn(async () => {}),
          onAction: vi.fn(() => () => {}),
          onMessage: vi.fn(() => () => {}),
          registerUiTreeProvider: vi.fn(() => () => {}),
        },
        ui: {
          pick: vi.fn(async () => null),
          prompt: vi.fn(async () => null),
          confirm: vi.fn(async () => true),
          toast: vi.fn(async () => {}),
        },
        services: {
          register: vi.fn(
            async (name: string, handler: (payload: PluginJson, caller: { pluginId: string }) => Promise<PluginJson>) => {
              services.set(name, handler);
            },
          ),
          available: vi.fn(async (pluginId: string, service: string) =>
            env.bridge.isTrustedCapabilityAvailableForSandbox(pluginId, service),
          ),
          call: vi.fn(async (pluginId: string, service: string, payload?: PluginJson) =>
            env.bridge.callTrustedCapabilityFromSandbox(
              { moduleId: 'periodic-notes', origin: 'factory' },
              pluginId,
              service,
              payload ?? null,
            ),
          ),
        },
        assistant: {
          registerTool: vi.fn(async () => {}),
          registerContextProvider: vi.fn(async () => {}),
        },
        events: { subscribe: vi.fn(() => () => {}) },
      } as unknown as TanoPluginApi;

      // Register a variable provider on tano.templates to verify cross-module variable extension
      env.registry.service('templates')!.registerVariableProvider({
        id: 'team-ext',
        names: ['team'],
        resolve: () => '周期协作组',
      });

      await activatePeriodicNotes(tano);
      expect(JSON.stringify(renderedSettingsView)).toContain('工作区日报');

      // Path 1: tano.templates active -> renders workspace template from `.tano/templates/` via bridge
      const resolve = services.get('resolve')!;
      const createdWithTemplates = (await resolve(
        { period: 'day', date: '2026-12-11', create: true },
        { pluginId: 'tano.plans' },
      )) as { fileId: string; created: boolean };
      expect(createdWithTemplates.created).toBe(true);
      const doc1 = docs.get(createdWithTemplates.fileId)!;
      expect(doc1.content).toContain('# 2026-12-11 · 2026年12月11日 (星期五)');
      expect(doc1.content).toContain('团队：周期协作组');
      expect(doc1.content).not.toContain('tanoTemplate');

      // Path 2: unload tano.templates -> periodic-notes degrades automatically to ordinary Markdown file
      await env.loader.unload('tano.templates');
      const createdAfterUnload = (await resolve(
        { period: 'day', date: '2026-12-12', create: true },
        { pluginId: 'tano.plans' },
      )) as { fileId: string; created: boolean };
      expect(createdAfterUnload.created).toBe(true);
      const doc2 = docs.get(createdAfterUnload.fileId)!;
      expect(doc2.content).toContain('# 备用 2026年12月12日 (星期六)');
      expect(doc2.content).toContain('普通文件正文');
    } finally {
      await env.cleanup();
    }
  });
});
