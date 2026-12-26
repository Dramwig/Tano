// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultCapabilities, defaultEditorPreferences } from '@tano.page/protocol/editor-runtime';
import { builtinAppearance, builtinDefault, type AppearanceSelection, type AppearanceSnapshot } from '../../appearance/appearance';
import type { SplitFontSettings, VisualFontChoice } from '../../appearance/editor-font';
import { defaultWorkspaceSettings } from '@tano.page/workspace/workspace/workspace-settings';
import { configureWorkbench, type SettingsPageContext, type WorkbenchRuntime } from '../../runtime';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import { getDefaultDistroManifest } from '../../kernel-host/factory/distro-manifest-schema';
import { Puzzle } from 'lucide-vue-next';
import { createPlanSettingsContributions } from '@tano.page/distro-docs/plans/distro/settings';
import { useWorkbenchContributions } from '../../shell/contributions';
import {
  createFactoryModulesController,
  registerFactoryModulesController,
} from '../../kernel-host/factory/module-controller';

const featureState = vi.hoisted(() => ({ settingsRegistry: true }));

vi.mock('../../features', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../features')>();
  return {
    ...actual,
    isFeatureEnabled: (name: string) =>
      name === 'settingsRegistry' ? featureState.settingsRegistry : actual.isFeatureEnabled(name as never),
  };
});

vi.mock('@tano.page/distro-docs/updates/components/UpdatePanel.vue', () => ({
  default: { template: '<div class="update-panel-stub">应用更新</div>' },
}));

vi.mock('@tano.page/distro-docs/assistant/components/settings/AssistantSettings.vue', () => ({
  default: {
    template:
      '<div class="assistant-settings-stub"><div class="settings-row" data-settings-key="assistant-auto-reference-file">默认引用当前页面文件</div></div>',
  },
}));

import SettingsPanel from './SettingsPanel.vue';
import AssistantSettingsStub from '@tano.page/distro-docs/assistant/components/settings/AssistantSettings.vue';
import SettingsSectionForm from './SettingsSectionForm.vue';
import { preloadAllSettingsPages } from '../settings-pages';
import {
  applySettingsProposal,
  createSettingsRegistry,
  createSettingsService,
  executeSettingsAssistantTool,
  registerWorkbenchSettingsService,
  resolveWorkbenchSettingsService,
  settingsServiceKey,
  type SettingsService,
} from '../registry';
import { createBuiltinSettingsBundle } from '../registry/builtin';

beforeAll(() => preloadAllSettingsPages());

let app: App | null = null;
let root: HTMLDivElement | null = null;

function mountPanel(overrides: Record<string, unknown> = {}) {
  root = document.createElement('div');
  document.body.appendChild(root);

  const pageRef = ref<string>((overrides.initialPage as string) ?? 'general');
  const workspaceRef = ref<SettingsPageContext['workspace']>(
    (overrides.workspace as SettingsPageContext['workspace']) ?? null,
  );
  const appearanceSelections: AppearanceSelection[] = [];
  const visualFontChoiceRef = ref<VisualFontChoice>((overrides.visualFontChoice as VisualFontChoice) ?? 'system');
  const splitFontSettingsRef = ref<SplitFontSettings | undefined>(
    overrides.splitFontSettings as SplitFontSettings | undefined,
  );
  const appearanceRef = ref<AppearanceSnapshot | undefined>(
    (overrides.appearance as AppearanceSnapshot | undefined) ?? {
      workspaceId: workspaceRef.value?.id ?? '',
      mode: 'system',
      colors: [{ id: 'paper:paper', label: '纸页' }],
      icons: [],
      layouts: [...builtinAppearance.layouts],
      materials: [...(builtinAppearance.materials ?? [])],
      shapes: [...(builtinAppearance.shapes ?? [])],
      presets: [...(builtinAppearance.presets ?? [])],
      selected: {
        color: builtinDefault,
        icons: builtinDefault,
        layout: builtinDefault,
        material: builtinDefault,
        shape: builtinDefault,
      },
      active: {
        color: builtinDefault,
        icons: builtinDefault,
        layout: builtinDefault,
        material: builtinDefault,
        shape: builtinDefault,
      },
      errors: [],
    },
  );
  const openedPluginDetails: string[] = [];

  const Host = defineComponent({
    setup() {
      return () =>
        h(SettingsPanel, {
          workspace: workspaceRef.value,
          mode: (overrides.mode as 'local' | 'web' | 'demo') ?? 'local',
          native: true,
          mobile: false,
          historyEnabled: false,
          version: '0.19.0',
          developerMode: false,
          defaultSource: false,
          theme: 'system',
          appearance: appearanceRef.value,
          visualFontChoice: visualFontChoiceRef.value,
          customFontName: '',
          splitFontSettings: splitFontSettingsRef.value,
          revealMarkdown: true,
          autoSave: true,
          minimizeToTray: false,
          toolbarMode: 'selection',
          showPageTitle: true,
          showDocumentProperties: true,
          showDocumentDiscussion: true,
          showOutline: true,
          outlineOnLeft: false,
          visualFontSize: 16,
          sourceFontSize: 14,
          editorPreferences: { ...defaultEditorPreferences },
          capabilities: structuredClone(defaultCapabilities),
          workspaceSettings: { ...defaultWorkspaceSettings },
          initialPage: pageRef.value,
          rememberPage: false,
          extraPages: overrides.extraPages as never,
          pluginPages: overrides.pluginPages as never,
          'onUpdate:visualFontChoice': (choice: VisualFontChoice) => {
            visualFontChoiceRef.value = choice;
          },
          'onUpdate:splitFontSettings': (val: SplitFontSettings) => {
            splitFontSettingsRef.value = val;
          },
          onAppearance: (sel: AppearanceSelection) => {
            appearanceSelections.push(sel);
            if (!appearanceRef.value) return;
            if (sel.kind !== 'preset' && sel.kind !== 'save-preset' && sel.kind !== 'remove-preset' && sel.kind !== 'mode') {
              appearanceRef.value = {
                ...appearanceRef.value,
                selected: { ...appearanceRef.value.selected, [sel.kind]: sel.id },
                active: { ...appearanceRef.value.active, [sel.kind]: sel.id },
              };
            }
          },
          'onOpen-plugin-detail': (pluginId: string) => {
            openedPluginDetails.push(pluginId);
          },
        });
    },
  });

  app = createApp(Host);
  if (overrides.pinia) app.use(overrides.pinia as never);
  if (overrides.workbenchService) {
    app.provide(settingsServiceKey, overrides.workbenchService as SettingsService);
  }
  app.mount(root);
  return {
    root,
    pageRef,
    workspaceRef,
    appearanceRef,
    appearanceSelections,
    openedPluginDetails,
    visualFontChoiceRef,
    splitFontSettingsRef,
  };
}

beforeEach(() => {
  featureState.settingsRegistry = true;
  window.localStorage.clear();
});

afterEach(() => {
  app?.unmount();
  app = null;
  root?.remove();
  root = null;
  window.localStorage.clear();
});

describe('SettingsShell (P2 settingsRegistry)', () => {
  it('renders legacy SettingsPanel when settingsRegistry feature flag is disabled', async () => {
    featureState.settingsRegistry = false;
    const { root: el } = mountPanel({ initialPage: 'appearance' });
    await nextTick();
    expect(el.querySelector('.settings-shell')).toBeNull();
    expect(el.textContent).toContain('界面外观');
    expect(el.textContent).toContain('个人偏好');
  });

  it('orders groups accurately and hides workspace group when no workspace is open', async () => {
    const CloudAccount = defineComponent({ template: '<div>Account Body</div>' });
    const { root: el, workspaceRef } = mountPanel({
      extraPages: [
        {
          id: 'account',
          label: '账号设置',
          group: '账号',
          groupId: 'account',
          terms: 'account',
          component: CloudAccount,
        },
      ],
    });
    await nextTick();

    const groupIds = [...el.querySelectorAll<HTMLElement>('[data-settings-group]')].map(
      (node) => node.dataset.settingsGroup,
    );
    expect(groupIds).toEqual([
      'account',
      'general',
      'appearance',
      'editor',
      'shortcuts',
      'modules',
      'about',
    ]);
    expect(el.querySelector('[data-settings-group="workspace"]')).toBeNull();

    workspaceRef.value = {
      id: 'ws-1',
      name: '产品文档',
      path: '/docs',
      readOnly: false,
      canDelete: true,
      canManageSettings: true,
    };
    await nextTick();

    const wsGroup = el.querySelector<HTMLElement>('[data-settings-group="workspace"]');
    expect(wsGroup).not.toBeNull();
    expect(wsGroup?.querySelector('.settings-nav-group')?.textContent).toContain('产品文档');
  });

  it('marks device settings with 本设备 badge and keeps developer mode in general instead of about', async () => {
    const { root: el } = mountPanel({ initialPage: 'general' });
    await nextTick();

    const localeRow = el.querySelector<HTMLElement>('[data-settings-key="general.locale"]');
    expect(localeRow).not.toBeNull();
    const badge = localeRow?.querySelector('.settings-scope-badge');
    expect(badge?.textContent?.trim()).toBe('本设备');
    expect(badge?.getAttribute('title')).toContain('仅保存在这台设备');
    expect(localeRow?.textContent).not.toContain('仅保存在当前设备');

    // Developer mode is on General page
    expect(el.querySelector('[data-settings-key="general.developerMode"]')).not.toBeNull();

    // Switch to About page: developer mode is not duplicated there
    el.querySelector<HTMLButtonElement>('[data-settings-nav="about"]')?.click();
    await nextTick();
    expect(el.querySelector('[data-settings-key="about-developer-mode"]')).toBeNull();
  });

  it('keeps appearance global without a workspace scope switcher and focuses dialog on mount (S7)', async () => {
    const workspace: SettingsPageContext['workspace'] = {
      id: 'ws-alpha',
      name: 'Alpha',
      path: '/alpha',
      readOnly: false,
      canDelete: true,
      canManageSettings: true,
    };
    const { root: el, appearanceSelections } = mountPanel({
      workspace,
      initialPage: 'appearance',
    });
    await nextTick();

    // S7: dialog container receives focus on mount instead of nav button (avoiding focus ring on selected item)
    expect(document.activeElement).toBe(el.querySelector('.settings-dialog'));

    // Appearance is strictly global/personal — no workspace scope switcher or override controls
    expect(el.querySelector('.settings-scope-segmented')).toBeNull();
    const themeSection = el.querySelector<HTMLElement>('section[aria-label="主题与材质"]')!;
    expect(themeSection.querySelector('.settings-override-dot')).toBeNull();
    expect(themeSection.querySelector('.settings-reset-override')).toBeNull();
    expect(themeSection.querySelector('.settings-section-notice')).toBeNull();

    const colorSelect = themeSection.querySelector<HTMLSelectElement>(
      '[data-settings-key="appearance.color"] select',
    )!;
    colorSelect.value = 'paper:paper';
    colorSelect.dispatchEvent(new Event('change'));
    await nextTick();
    expect(appearanceSelections).toContainEqual({
      workspaceId: 'ws-alpha',
      kind: 'color',
      id: 'paper:paper',
    });
  });

  it('hides custom document font name unless custom font is chosen and shows CJK/English pickers when split fonts enabled (S4)', async () => {
    const { root: el, visualFontChoiceRef, splitFontSettingsRef } = mountPanel({
      initialPage: 'appearance',
    });
    await nextTick();

    // Default 'system' -> custom font name row hidden
    expect(el.querySelector('[data-settings-key="appearance.documentFontName"]')).toBeNull();

    // Choose 'custom' -> custom font name row visible
    visualFontChoiceRef.value = 'custom';
    await nextTick();
    expect(el.querySelector('[data-settings-key="appearance.documentFontName"]')).not.toBeNull();

    // Enable split fonts -> unified custom font name hides, CJK + English font pickers show
    splitFontSettingsRef.value = {
      enabled: true,
      chinese: { choice: 'system', customName: '' },
      english: { choice: 'serif', customName: '' },
    };
    await nextTick();
    expect(el.querySelector('[data-settings-key="appearance.documentFontName"]')).toBeNull();
    expect(el.querySelector('[data-settings-key="appearance.chineseFont"]')).not.toBeNull();
    expect(el.querySelector('[data-settings-key="appearance.englishFont"]')).not.toBeNull();
  });

  it('keeps workbench-level SettingsService alive before/after SettingsPanel unmounts and removes module settings on unload (B1 & S2)', async () => {
    const pinia = createPinia();
    const contributions = useWorkbenchContributions(pinia);
    let savedAutoSave = true;

    const registry = createSettingsRegistry();
    registry.registerBatch({
      sections: [{ id: 'editor.save', group: 'editor', page: 'editor', label: '保存' }],
      settings: [
        {
          key: 'editor.autoSave',
          type: 'boolean',
          scope: 'user',
          section: 'editor.save',
          label: '自动保存',
          default: true,
          backing: {
            get: () => savedAutoSave,
            set: (val) => {
              savedAutoSave = Boolean(val);
            },
          },
        },
      ],
    });
    const workbenchService = createSettingsService({ registry });
    const unregister = registerWorkbenchSettingsService(pinia, workbenchService);

    // B1: Service exists before SettingsPanel mounts
    expect(resolveWorkbenchSettingsService(pinia)).toBe(workbenchService);

    // S2: Builtin bundle does NOT duplicate module.calendar or workspace.markdown
    const builtin = createBuiltinSettingsBundle({} as never);
    expect(builtin.sections.some((s) => s.id === 'module.calendar')).toBe(false);
    expect(builtin.sections.some((s) => s.id === 'workspace.markdown')).toBe(false);

    // S2: Registering & withdrawing plan module removes its settings cleanly
    const planSettings = createPlanSettingsContributions();
    const withdrawPlan = contributions.register({
      id: 'plans',
      contributions: {
        settingSections: planSettings.settingSections,
        settings: planSettings.settings,
      },
    });
    expect(contributions.entries('settingSections').some((s) => s.id === 'module.calendar')).toBe(true);
    await withdrawPlan();
    expect(contributions.entries('settingSections').some((s) => s.id === 'module.calendar')).toBe(false);

    // Mount and unmount SettingsPanel: workbench service MUST survive unmount
    mountPanel({ pinia, workbenchService, initialPage: 'editor' });
    await nextTick();
    app?.unmount();
    app = null;

    expect(resolveWorkbenchSettingsService(pinia)).toBe(workbenchService);
    const toolRes = await executeSettingsAssistantTool(
      resolveWorkbenchSettingsService(pinia)!,
      'settings_set',
      { key: 'editor.autoSave', value: false },
      { workspaceId: 'ws-1', runId: 'run-1' },
    );
    expect(toolRes.kind).toBe('result');
    expect(savedAutoSave).toBe(false);

    await applySettingsProposal(workbenchService, { key: 'editor.autoSave', value: true, target: 'user' });
    expect(savedAutoSave).toBe(true);

    unregister();
    workbenchService.dispose();
  });

  it('maps legacy page IDs cleanly and navigates module footer shortcuts link with filter', async () => {
    const pinia = createPinia();
    const contributions = useWorkbenchContributions(pinia);
    contributions.register({ id: 'plans', contributions: createPlanSettingsContributions() });
    const { root: el } = mountPanel({ initialPage: 'editing', pinia });
    await nextTick();
    expect(el.querySelector('#settings-title')?.textContent?.trim()).toBe('编辑器');

    // Click calendar module in 功能模块
    const calendarBtn = el.querySelector<HTMLButtonElement>('[data-settings-nav="module.calendar"]');
    expect(calendarBtn).not.toBeNull();
    expect(calendarBtn?.querySelector('.settings-official-tag')?.textContent?.trim()).toBe('官方');
    calendarBtn?.click();
    await nextTick();

    expect(el.querySelector('[data-settings-key="calendar.panMode"]')).not.toBeNull();

    // Click module footer "快捷键" link -> jumps to shortcuts page with filter populated
    const shortcutLink = el.querySelector<HTMLButtonElement>('.settings-module-footer .settings-module-link');
    shortcutLink?.click();
    await nextTick();
    expect(el.querySelector('#settings-title')?.textContent?.trim()).toBe('快捷键');
    const filterInput = el.querySelector<HTMLInputElement>('.settings-shortcut-filter input');
    expect(filterInput?.value).toBe('日历与计划');
  });

  it('groups a sandbox adapter under its host and toggles it and the built-in previews', async () => {
    const pinia = createPinia();
    const { tanoWorkbenchDistroManifest } = await import('@tano.page/distro-docs/distro-manifest');
    const manifests = new Map(tanoWorkbenchDistroManifest.modules.map(entry => [entry.id, entry]));
    const manifest = {
      ...getDefaultDistroManifest(),
      modules: ['tano.editor.markdown', 'tano.editor.chinese-input', 'tano.attachments', 'word-preview']
        .map(id => manifests.get(id)!),
    };
    const enabled = new Set<string>();
    const enableFactorySeed = vi.fn(async (id: string) => {
      enabled.add(id);
      return { ok: true as const, id, version: '1.0.0', hash: '', migrated: false };
    });
    const setFactoryPluginEnabled = vi.fn(async (id: string, next: boolean) => { if (next) enabled.add(id); });
    const kernel = {
      inspect: () => ({ modules: [...enabled].map(id => ({ manifest: { id, domain: 'sandboxed', origin: 'factory' }, state: 'active' })) }),
      enableFactorySeed, disableFactorySeed: vi.fn(async (id: string) => { enabled.delete(id); }),
    } as unknown as WorkbenchRuntime['kernel'];
    configureWorkbench(pinia, { adapter: new DemoAdapter(), native: false, mobile: false, kernel });
    const controller = createFactoryModulesController({
      manifest, load: async () => {}, unload: async () => {},
      list: () => manifest.modules.filter(entry => entry.domain === 'trusted')
        .map(entry => ({ id: entry.id, name: entry.name, domain: 'trusted', origin: 'factory', active: true, enabledByDefault: true })),
    });
    const detach = registerFactoryModulesController(pinia, controller);
    const registry = useWorkbenchContributions(pinia);
    const dispose = registry.register({
      id: 'plugins', contributions: { services: [{
        id: 'plugins', iconComponent: Puzzle, getViewHeaderTitle: () => undefined, getPreviewStatus: () => [],
        matchShortcutCommand: () => undefined,
        factoryPluginState: id => ({ enabled: enabled.has(id), canToggle: true }),
        setFactoryPluginEnabled,
      }] },
    });
    try {
      const { root: el } = mountPanel({ pinia, initialPage: 'modules.manage' });
      await nextTick();
      const adapter = el.querySelector<HTMLButtonElement>('[data-autp-id="settings-factory-sandbox-toggle-tano.editor.chinese-input"]')!;
      expect(adapter.closest('details')?.open).toBe(false);
      adapter.closest('details')!.open = true;
      adapter.click();
      await vi.waitFor(() => expect(adapter.getAttribute('aria-checked')).toBe('true'));
      expect(enableFactorySeed).toHaveBeenCalledWith('tano.editor.chinese-input');
      const preview = el.querySelector<HTMLButtonElement>('[data-autp-id="settings-factory-sandbox-toggle-word-preview"]')!;
      preview.click();
      await vi.waitFor(() => expect(preview.getAttribute('aria-checked')).toBe('true'));
      expect(setFactoryPluginEnabled).toHaveBeenCalledWith('word-preview', true);
    } finally {
      await dispose();
      detach();
    }
  });

  it('lists factory trusted modules under 功能模块 -> 模块管理 and toggles them via FactoryModulesController', async () => {
    const pinia = createPinia();
    const active = new Set(['tano.editor.markdown', 'tano.graph']);
    const loaded: string[] = [];
    const unloaded: string[] = [];
    const controller = createFactoryModulesController({
      list: () => [
        {
          id: 'tano.editor.markdown',
          name: 'Markdown 编辑器',
          description: '可视化与源码编辑',
          domain: 'trusted',
          origin: 'factory',
          enabledByDefault: true,
          active: active.has('tano.editor.markdown'),
        },
        {
          id: 'tano.graph',
          name: '关系图谱',
          description: '双向引用关系图',
          domain: 'trusted',
          origin: 'factory',
          enabledByDefault: true,
          active: active.has('tano.graph'),
        },
        {
          id: 'word-preview',
          name: 'Word 文档预览',
          domain: 'sandboxed',
          origin: 'factory',
          enabledByDefault: true,
          active: true,
        },
      ],
      load: async (id) => {
        active.add(id);
        loaded.push(id);
      },
      unload: async (id) => {
        active.delete(id);
        unloaded.push(id);
      },
    });
    const detach = registerFactoryModulesController(pinia, controller);
    try {
      const { root: el } = mountPanel({ pinia, initialPage: 'modules.manage' });
      await nextTick();
      expect(el.querySelector('[data-settings-nav="modules.manage"]')).not.toBeNull();
      expect(el.querySelector('[data-autp-id="settings-module-toggle-tano.editor.markdown"]')).not.toBeNull();
      // Sandboxed modules are shown in Market, not Settings trusted modules list
      expect(el.querySelector('[data-autp-id="settings-module-toggle-word-preview"]')).toBeNull();

      const graphToggle = el.querySelector<HTMLButtonElement>(
        '[data-autp-id="settings-module-toggle-tano.graph"]',
      )!;
      expect(graphToggle.getAttribute('aria-checked')).toBe('true');
      graphToggle.click();
      await vi.waitFor(() => {
        expect(unloaded).toEqual(['tano.graph']);
        expect(graphToggle.disabled).toBe(false);
        expect(graphToggle.getAttribute('aria-checked')).toBe('false');
      });

      graphToggle.click();
      await vi.waitFor(() => {
        expect(loaded).toEqual(['tano.graph']);
        expect(graphToggle.disabled).toBe(false);
        expect(graphToggle.getAttribute('aria-checked')).toBe('true');
      });
    } finally {
      detach();
    }
  });

  it('searches registry settings, navigates to target page, and highlights matching row', async () => {
    const { root: el } = mountPanel({ initialPage: 'general' });
    await nextTick();

    const searchInput = el.querySelector<HTMLInputElement>('.settings-search input')!;
    searchInput.value = '字号';
    searchInput.dispatchEvent(new Event('input'));
    await nextTick();
    await nextTick();

    expect(el.querySelector('#settings-title')?.textContent?.trim()).toBe('外观');
    const target = el.querySelector('[data-settings-key="appearance.visualFontSize"]');
    expect(target).not.toBeNull();
    expect(target?.classList.contains('settings-search-target')).toBe(true);
  });

  it('finds the auto-reference active file setting when searching 当前笔记 and highlights its legacy row', async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    useWorkbenchContributions(pinia).registerPoint('assistant', 'regions', [
      { id: 'settings-page-assistant', component: AssistantSettingsStub },
    ]);
    const { root: el } = mountPanel({ initialPage: 'general', pinia });
    await nextTick();

    const searchInput = el.querySelector<HTMLInputElement>('.settings-search input')!;
    searchInput.value = '当前笔记';
    searchInput.dispatchEvent(new Event('input'));
    await nextTick();
    await nextTick();

    expect(el.querySelector('#settings-title')?.textContent?.trim()).toBe('助手');
    const target = el.querySelector('[data-settings-key="assistant-auto-reference-file"]');
    expect(target).not.toBeNull();
    expect(target?.classList.contains('settings-search-target')).toBe(true);
  });

  it('omits empty modules from 功能模块 and renders declarative string-list/color/text controls with validation', async () => {
    const registry = createSettingsRegistry();
    registry.registerBatch({
      sections: [
        {
          id: 'plugin.empty',
          group: 'modules',
          label: '空插件',
          owner: { kind: 'plugin', id: 'empty', name: '空插件' },
        },
        {
          id: 'plugin.rich',
          group: 'modules',
          label: '富插件',
          owner: { kind: 'plugin', id: 'rich', name: '富插件' },
        },
      ],
      settings: [
        {
          key: 'plugin.rich.tags',
          type: 'string-list',
          scope: 'user',
          section: 'plugin.rich',
          label: '标签列表',
          default: ['alpha'],
        },
        {
          key: 'plugin.rich.color',
          type: 'color',
          scope: 'user',
          section: 'plugin.rich',
          label: '主题色',
          default: '#222222',
        },
        {
          key: 'plugin.rich.note',
          type: 'text',
          scope: 'user',
          section: 'plugin.rich',
          label: '备注',
          default: 'hello',
        },
      ],
    });
    const service = createSettingsService({ registry });

    // Empty module has 0 definitions -> buildSettingsNavGroups hides it
    const { buildSettingsNavGroups } = await import('../registry/navigation');
    const groups = buildSettingsNavGroups(registry, { mode: 'local', workspace: null, activeFile: null });
    const moduleIds = groups.find((g) => g.id === 'modules')?.pages.map((p) => p.id) ?? [];
    expect(moduleIds).toEqual(['plugin.rich']);

    // Render SettingsSectionForm and test invalid color error display + string-list add
    const container = document.createElement('div');
    document.body.appendChild(container);
    const formApp = createApp({
      render: () =>
        h(SettingsSectionForm, {
          section: registry.getSection('plugin.rich')!,
          definitions: registry.definitionsForSection('plugin.rich'),
          service,
          context: { mode: 'local', workspace: null, activeFile: null },
          platform: 'desktop',
        }),
    });
    formApp.mount(container);
    await nextTick();

    // Trigger invalid color hex
    const hexInput = container.querySelector<HTMLInputElement>('.settings-color-hex')!;
    hexInput.value = 'not-a-color';
    hexInput.dispatchEvent(new Event('change'));
    await Promise.resolve();
    await nextTick();
    expect(container.querySelector('.settings-row-error')?.textContent).toContain('plugin.rich.color');

    // Add item to string-list
    const addInput = container.querySelector<HTMLInputElement>('.settings-string-list-add input')!;
    addInput.value = 'beta';
    addInput.dispatchEvent(new Event('input'));
    await nextTick();
    container.querySelector<HTMLButtonElement>('.settings-string-list-add button')!.click();
    await nextTick();
    expect(service.get('plugin.rich.tags')).toEqual(['alpha', 'beta']);

    formApp.unmount();
    container.remove();
    service.dispose();
  });

  it('dissolves workspace group in unified personal space, exposes migrated personal settings, and preserves web workspace group', async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const { createMarkdownSettingsContributions } = await import('../../../../distro-docs/src/documents/editor/settings');
    const storeStub = {
      workspace: { id: 'tano-personal-space' } as { id: string } | null,
      capabilities: structuredClone(defaultCapabilities),
      updateCapabilities: vi.fn(),
    };
    const contributions = useWorkbenchContributions(pinia);
    const mdContribs = createMarkdownSettingsContributions(storeStub);
    contributions.register({
      id: 'markdown-editor-test',
      contributions: {
        settingSections: mdContribs.settingSections,
        settings: mdContribs.settings,
      },
    });

    mountPanel({
      pinia,
      mode: 'local',
      workspace: {
        id: 'tano-personal-space',
        name: '我的空间',
        path: 'C:/notes',
        canDelete: false,
      },
      initialPage: 'workspace',
    });
    await nextTick();

    // Workspace nav group is dissolved in unified personal space.
    expect(root!.querySelector('[data-settings-group="workspace"]')).toBeNull();
    // Legacy 'workspace' page id routes smoothly to 'general'.
    expect(root!.querySelector('[data-settings-nav="general"]')?.classList.contains('selected')).toBe(true);
    // Markdown & Format is promoted to its own top-level nav page.
    expect(root!.querySelector('[data-settings-nav="markdown"]')?.textContent).toContain('Markdown 与格式');
    // Migrated personal space settings render under general.
    expect(root!.querySelector('[data-settings-key="space.homePageId"]')).not.toBeNull();
    expect(root!.querySelector('[data-settings-key="space.folderHomeFileName"]')).not.toBeNull();
    expect(root!.querySelector('[data-settings-key="space.showPlan"]')).not.toBeNull();

    // Switch to editor page and verify pageTitleSource migrated under editor.elements.
    root!.querySelector<HTMLButtonElement>('[data-settings-nav="editor"]')!.click();
    await nextTick();
    expect(root!.querySelector('[data-settings-key="space.pageTitleSource"]')).not.toBeNull();

    // Switch to markdown page and verify syntax & extensions sections render as editable personal settings.
    root!.querySelector<HTMLButtonElement>('[data-settings-nav="markdown"]')!.click();
    await nextTick();
    expect(root!.querySelector('[data-settings-key="markdown.dialect"]')).not.toBeNull();
    expect(root!.querySelector('[data-settings-key="markdown.feature.math"]')).not.toBeNull();

    // Switch to assistant page and verify external Agent entry migrated there.
    root!.querySelector<HTMLButtonElement>('[data-settings-nav="module.assistant"]')!.click();
    await nextTick();
    expect(root!.querySelector('[data-settings-key="assistant.externalAgent"]')).not.toBeNull();

    // Clean unmount and verify Cloud web workspace still shows the workspace group intact.
    app?.unmount();
    root?.remove();
    app = null;
    root = null;

    storeStub.workspace = { id: 'cloud-ws-1' };
    mountPanel({
      pinia,
      mode: 'web',
      workspace: {
        id: 'cloud-ws-1',
        name: '产品团队空间',
        path: 'cloud://cloud-ws-1',
        canManageSettings: true,
      },
      initialPage: 'workspace',
    });
    await nextTick();
    const wsGroup = root!.querySelector('[data-settings-group="workspace"]');
    expect(wsGroup).not.toBeNull();
    expect(wsGroup?.textContent).toContain('产品团队空间');
    expect(root!.querySelector('[data-settings-nav="workspace.general"]')).not.toBeNull();
    expect(root!.querySelector('[data-settings-nav="workspace.markdown"]')).not.toBeNull();
  });
});
