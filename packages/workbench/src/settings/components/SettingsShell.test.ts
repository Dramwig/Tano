// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createPinia } from 'pinia';
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultCapabilities, defaultEditorPreferences } from '@tano/editor/runtime';
import { builtinAppearance, builtinDefault, type AppearanceSelection, type AppearanceSnapshot } from '../../appearance/appearance';
import type { SplitFontSettings, VisualFontChoice } from '../../appearance/editor-font';
import { defaultWorkspaceSettings } from '../../workspace/workspace-settings';
import type { SettingsPageContext } from '../../runtime';
import { createPlanSettingsContributions } from '../../plans/distro/settings';
import { useWorkbenchContributions } from '../../shell/contributions';

const featureState = vi.hoisted(() => ({ settingsRegistry: true }));

vi.mock('../../features', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../features')>();
  return {
    ...actual,
    isFeatureEnabled: (name: string) =>
      name === 'settingsRegistry' ? featureState.settingsRegistry : actual.isFeatureEnabled(name as never),
  };
});

vi.mock('../../updates/components/UpdatePanel.vue', () => ({
  default: { template: '<div class="update-panel-stub">应用更新</div>' },
}));

import SettingsPanel from './SettingsPanel.vue';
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
      scope: 'user',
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
      userSelected: {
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
            if (sel.kind === 'scope') {
              appearanceRef.value = {
                ...appearanceRef.value,
                scope: sel.id === 'workspace' ? 'workspace' : 'user',
              };
            } else if (sel.kind !== 'preset' && sel.kind !== 'save-preset' && 'id' in sel) {
              if (sel.target === 'user' && appearanceRef.value.scope === 'workspace') {
                appearanceRef.value = {
                  ...appearanceRef.value,
                  userSelected: {
                    ...(appearanceRef.value.userSelected ?? appearanceRef.value.selected),
                    [sel.kind]: sel.id,
                  },
                };
              } else {
                appearanceRef.value = {
                  ...appearanceRef.value,
                  selected: { ...appearanceRef.value.selected, [sel.kind]: sel.id },
                  active: { ...appearanceRef.value.active, [sel.kind]: sel.id },
                };
              }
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

  it('renders section-level override indicator/reset and preserves workspace override when editing Personal appearance (S1 & S7)', async () => {
    const workspace: SettingsPageContext['workspace'] = {
      id: 'ws-alpha',
      name: 'Alpha',
      path: '/alpha',
      readOnly: false,
      canDelete: true,
      canManageSettings: true,
    };
    const { root: el, appearanceSelections, appearanceRef } = mountPanel({
      workspace,
      initialPage: 'appearance',
    });
    await nextTick();

    // S7: dialog container receives focus on mount instead of nav button (avoiding focus ring on selected item)
    expect(document.activeElement).toBe(el.querySelector('.settings-dialog'));

    const tabs = [...el.querySelectorAll<HTMLButtonElement>('.settings-scope-segmented button')];
    expect(tabs.map((b) => b.textContent?.trim())).toEqual(['个人', '此工作区']);

    // Switch to workspace override mode
    tabs[1].click();
    await nextTick();
    expect(appearanceSelections.some((s) => s.kind === 'scope' && s.id === 'workspace')).toBe(true);

    // S1: Override dot and reset button appear ONCE in the section header, NOT repeated on each row
    const themeSection = el.querySelector<HTMLElement>('section[aria-label="主题与材质"]')!;
    expect(themeSection.querySelectorAll('.settings-section-header .settings-override-dot')).toHaveLength(1);
    expect(themeSection.querySelectorAll('.settings-section-header .settings-reset-override')).toHaveLength(1);
    expect(themeSection.querySelectorAll('.settings-row .settings-override-dot')).toHaveLength(0);

    // Switch back to Personal tab: does NOT disable workspace override, shows notice, writes target:'user'
    appearanceSelections.length = 0;
    tabs[0].click();
    await nextTick();
    expect(appearanceRef.value?.scope).toBe('workspace');
    expect(themeSection.querySelector('.settings-section-notice')?.textContent).toContain(
      '此工作区正在使用单独的外观，这里的修改不会在当前工作区生效',
    );
    const colorSelect = themeSection.querySelector<HTMLSelectElement>(
      '[data-settings-key="appearance.color"] select',
    )!;
    colorSelect.value = 'paper:paper';
    colorSelect.dispatchEvent(new Event('change'));
    await nextTick();
    expect(appearanceRef.value?.scope).toBe('workspace');
    expect(appearanceSelections).toContainEqual({
      workspaceId: 'ws-alpha',
      kind: 'color',
      id: 'paper:paper',
      target: 'user',
    });

    // Switch back to This Workspace and click section-level reset -> resets scope to 'user'
    tabs[1].click();
    await nextTick();
    themeSection.querySelector<HTMLButtonElement>('.settings-section-header .settings-reset-override')!.click();
    await nextTick();
    expect(appearanceRef.value?.scope).toBe('user');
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
    const { root: el } = mountPanel({ initialPage: 'editing' });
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
});
