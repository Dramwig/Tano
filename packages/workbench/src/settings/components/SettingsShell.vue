<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  ArrowRight,
  ExternalLink,
  House,
  PanelTop,
  Puzzle,
  Search,
  X,
} from 'lucide-vue-next';
import type { SettingPlatform } from '@tano/protocol';
import { vSurfaceMotion } from '@tano/editor/surface-motion';
import type { AppearanceSelection } from '../../appearance/appearance';
import {
  sanitizeCustomFontName,
  type VisualFontChoice,
} from '../../appearance/editor-font';
import GlassWallpaperSetting from '../../appearance/components/GlassWallpaperSetting.vue';
import ThemePresetPicker from '../../appearance/components/ThemePresetPicker.vue';
import { t, uiSearchText } from '../../i18n/i18n';
import { vEnterStagger } from '../../shell/layout/enter-stagger';
import { defaultShortcutBindings } from '../../shell/navigation/shortcuts';
import { vUiNode, type UiNodeDirectiveValue } from '../../ui-tree/vue';
import { useWindowContext } from '../../windows/context';
import ModalBackdrop from '../../shell/components/ModalBackdrop.vue';
import WorkspaceIcon from '../../workspace/components/WorkspaceIcon.vue';
import {
  AssistantSettings,
  SettingsAboutPage,
  SettingsPluginSurface as PluginSurface,
  SettingsSshPage,
  SettingsWorkspacePage,
  ShortcutSettings,
} from '../settings-pages';
import {
  buildSettingsNavGroups,
  resolveAvailableSettingsPageId,
  workspaceSettingsWriteDisabledReason,
  type SettingsNavPage,
  type SettingsRegistry,
  type SettingsService,
} from '../registry';
import { settingsPanelContextKey, type SettingsPanelProps } from './settings-context';
import {
  buildSettingSearchEntriesFromRegistry,
  type SettingSearchEntry,
} from './settings-search';
import SettingsSectionForm from './SettingsSectionForm.vue';

const props = defineProps<{
  panelProps: SettingsPanelProps;
  registry: SettingsRegistry;
  service: SettingsService;
  page: string;
}>();

const emit = defineEmits<{
  'update:page': [page: string];
  close: [];
  'open-tab': [page: string];
  'open-window': [page: string];
  'drag-window': [event: MouseEvent];
  'assistant-changed': [];
  'open-plugin-detail': [pluginId: string];
}>();

const ctx = inject(settingsPanelContextKey);
if (!ctx) throw new Error('Settings panel context is required');

const { window, document } = useWindowContext();
const originalFocus = document.activeElement as HTMLElement | null;
const settingsDialog = ref<HTMLElement>();
const mainContent = ref<HTMLElement>();
const search = ref('');
const focusedSetting = ref('');
const atTop = ref(true);
const shortcutFilter = ref('');
const appearanceScopeMode = ref<'user' | 'workspaceOverride'>(
  props.panelProps.appearance?.scope === 'workspace' ? 'workspaceOverride' : 'user',
);

watch(
  () => props.panelProps.appearance?.scope,
  (scope) => {
    if (scope === 'workspace') appearanceScopeMode.value = 'workspaceOverride';
    else if (scope === 'user') appearanceScopeMode.value = 'user';
  },
);

const platform = computed<SettingPlatform>(() =>
  props.panelProps.mobile ? 'mobile' : props.panelProps.native ? 'desktop' : 'web',
);

const pageContext = computed(() => ({
  mode: props.panelProps.mode,
  workspace: props.panelProps.workspace,
  activeFile: props.panelProps.activeFile ?? null,
}));

const availablePluginPages = computed(() =>
  props.panelProps.workspace
    ? (props.panelProps.pluginPages ?? []).filter(
        (item) => item.workspaceId === props.panelProps.workspace!.id,
      )
    : [],
);

const pluginViewsByPage = computed(() => {
  const map = new Map<string, typeof availablePluginPages.value>();
  for (const item of availablePluginPages.value) {
    const pageId = `plugin.${item.view.pluginId}`;
    map.set(pageId, [...(map.get(pageId) ?? []), item]);
  }
  return map;
});

const pluginViewCounts = computed(() => {
  const counts = new Map<string, number>();
  for (const [pageId, list] of pluginViewsByPage.value.entries()) {
    counts.set(pageId, list.length);
  }
  return counts;
});

const navGroups = computed(() => {
  void props.registry.version.value;
  return buildSettingsNavGroups(props.registry, pageContext.value, {
    pluginViewCounts: pluginViewCounts.value,
    platform: platform.value,
  });
});

const allPages = computed<SettingsNavPage[]>(() => navGroups.value.flatMap((g) => g.pages));
const allPageIds = computed(() => allPages.value.map((p) => p.id));

const activePageId = computed({
  get: () => resolveAvailableSettingsPageId(props.page, allPageIds.value, true),
  set: (next: string) => emit('update:page', next),
});

watch(
  allPageIds,
  (ids) => {
    if (!ids.length) return;
    const resolved = resolveAvailableSettingsPageId(props.page, ids, true);
    if (resolved !== props.page) {
      emit('update:page', resolved);
    }
  },
  { immediate: true },
);

const activeNavPage = computed<SettingsNavPage | undefined>(
  () => allPages.value.find((p) => p.id === activePageId.value) ?? allPages.value[0],
);

const settingSearchEntries = computed<SettingSearchEntry[]>(() => {
  void props.registry.version.value;
  void props.panelProps.appearance;
  void ctx.frostActive.value;
  void ctx.splitFonts.value.enabled;
  void ctx.showDeveloperMode.value;
  void props.panelProps.workspace;
  const fromRegistry = buildSettingSearchEntriesFromRegistry(props.registry, {
    context: pageContext.value,
    platform: platform.value,
    mode: 'registry',
  });
  const fromPluginViews: SettingSearchEntry[] = availablePluginPages.value.map((item) => ({
    id: `plugin-view-${item.view.key}`,
    page: `plugin.${item.view.pluginId}`,
    label: item.view.label,
    description: item.view.pluginName,
    terms: `${uiSearchText(item.view.label)} ${uiSearchText(item.view.pluginName)} ${
      (item.view as { searchTerms?: string }).searchTerms ?? ''
    }`,
  }));
  return [...fromRegistry, ...fromPluginViews];
});

const settingSearchMatches = computed(() => {
  const query = search.value.trim().toLocaleLowerCase();
  if (!query) return [];
  const validPages = new Set(allPageIds.value);
  return settingSearchEntries.value.filter(
    (item) =>
      validPages.has(item.page) &&
      `${item.label} ${item.description ?? ''} ${item.terms}`.toLocaleLowerCase().includes(query),
  );
});

const settingMatchesByPage = computed(() => {
  const result = new Map<string, SettingSearchEntry[]>();
  for (const item of settingSearchMatches.value) {
    result.set(item.page, [...(result.get(item.page) ?? []), item]);
  }
  return result;
});

const visibleNavGroups = computed(() => {
  const query = search.value.trim().toLocaleLowerCase();
  if (!query) return navGroups.value;
  return navGroups.value
    .map((group) => ({
      ...group,
      pages: group.pages.filter(
        (page) =>
          `${group.label ?? ''} ${page.label} ${page.description ?? ''} ${page.keywords}`
            .toLocaleLowerCase()
            .includes(query) || settingMatchesByPage.value.has(page.id),
      ),
    }))
    .filter((group) => group.pages.length > 0);
});

const visiblePageCount = computed(() =>
  visibleNavGroups.value.reduce((sum, group) => sum + group.pages.length, 0),
);

function escapeAttrValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, '\\$&');
}

function focusSetting(id: string) {
  focusedSetting.value = id;
  const target = mainContent.value?.querySelector<HTMLElement>(
    `[data-settings-key="${escapeAttrValue(id)}"]`,
  );
  target?.classList.add('settings-search-target');
  target?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  window.setTimeout(() => {
    target?.classList.remove('settings-search-target');
    if (focusedSetting.value === id) focusedSetting.value = '';
  }, 1500);
}

function selectSetting(item: SettingSearchEntry) {
  focusedSetting.value = item.id;
  activePageId.value = item.page;
  void nextTick(() => focusSetting(item.id));
}

watch(search, (value) => {
  if (!value.trim()) return;
  const first =
    settingSearchMatches.value.find((item) => item.page === activePageId.value) ??
    settingSearchMatches.value[0];
  if (first) selectSetting(first);
});

watch(activePageId, (next) => {
  if (next !== 'shortcuts' && shortcutFilter.value) shortcutFilter.value = '';
  if (mainContent.value) mainContent.value.scrollTop = 0;
  atTop.value = true;
});

function selectAppearanceScope(next: 'user' | 'workspaceOverride') {
  appearanceScopeMode.value = next;
  if (next === 'workspaceOverride') {
    const snap = props.panelProps.appearance;
    if (snap?.workspaceId && snap.scope !== 'workspace') {
      ctx!.emitAppearance({ workspaceId: snap.workspaceId, kind: 'scope', id: 'workspace' });
    }
  }
}

function resetAppearanceWorkspaceOverride() {
  const snap = props.panelProps.appearance;
  if (!snap?.workspaceId) return;
  ctx!.emitAppearance({ workspaceId: snap.workspaceId, kind: 'scope', id: 'user' });
  appearanceScopeMode.value = 'user';
}

function handlePresetSelect(selection: AppearanceSelection) {
  if (selection.kind === 'save-preset') {
    ctx!.emitAppearance(selection);
    return;
  }
  ctx!.emitAppearance({
    ...selection,
    target: appearanceScopeMode.value === 'workspaceOverride' ? 'workspace' : 'user',
  });
}

function openShortcutsForModule(moduleName: string) {
  shortcutFilter.value = moduleName;
  activePageId.value = 'shortcuts';
}

function openPluginPermissions(pluginId: string) {
  emit('open-plugin-detail', pluginId);
}

const visualFontOptions: { value: VisualFontChoice; label: string }[] = [
  { value: 'system', label: '系统默认' },
  { value: 'serif', label: '衬线体' },
  { value: 'handwritten', label: '手写体' },
  { value: 'mono', label: '等宽字体' },
  { value: 'custom', label: '自定义字体' },
];

function toggleSplitFonts() {
  ctx!.emitUpdateSplitFontSettings({
    ...ctx!.splitFonts.value,
    enabled: !ctx!.splitFonts.value.enabled,
  });
}

function updateSplitFont(lang: 'chinese' | 'english', choice: VisualFontChoice) {
  ctx!.emitUpdateSplitFontSettings({
    ...ctx!.splitFonts.value,
    [lang]: { ...ctx!.splitFonts.value[lang], choice },
  });
}

function updateSplitFontName(lang: 'chinese' | 'english', event: Event) {
  const input = event.target as HTMLInputElement;
  const sanitized = sanitizeCustomFontName(input.value);
  if (input.value !== sanitized) input.value = sanitized;
  ctx!.emitUpdateSplitFontSettings({
    ...ctx!.splitFonts.value,
    [lang]: { ...ctx!.splitFonts.value[lang], customName: sanitized },
  });
}

const workspaceWriteNotice = computed(() => {
  if (!props.panelProps.workspace) return '';
  const permReason = workspaceSettingsWriteDisabledReason({
    mode: props.panelProps.mode,
    workspace: props.panelProps.workspace,
  });
  if (permReason) return t(permReason);
  return props.panelProps.capabilityError || props.panelProps.workspaceSettingsError || '';
});

function keydown(event: KeyboardEvent) {
  if (props.panelProps.tabbed) return;
  if (event.key === 'Escape') {
    event.stopPropagation();
    emit('close');
    return;
  }
  if (event.key !== 'Tab') return;
  const controls = [
    ...(event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>(
      'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled)',
    ),
  ];
  const first = controls[0];
  const last = controls.at(-1);
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last?.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first?.focus();
  }
}

onMounted(() =>
  void nextTick(() => {
    settingsDialog.value?.focus({ preventScroll: true });
  }),
);
onBeforeUnmount(() => {
  if (originalFocus?.isConnected) originalFocus.focus();
});

const settingsUiNode = computed<UiNodeDirectiveValue>(() => ({
  id: props.panelProps.tabbed ? 'tab:view:settings' : 'modal:settings',
  parent: props.panelProps.tabbed ? undefined : 'modals',
  kind: props.panelProps.tabbed ? 'view_tab' : 'modal',
  label: t('设置'),
  state: { activePage: activePageId.value },
  ariaFallback: { maxControls: 40 },
  actions: [
    {
      name: 'select_page',
      description: '切换设置分类页（如 general / appearance / editor / shortcuts / module.calendar / workspace.general）',
      risk: 'reversible',
      paramsSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['page'],
        properties: { page: { type: 'string' } },
      },
      run: (args) => {
        if (typeof args.page === 'string') {
          activePageId.value = resolveAvailableSettingsPageId(args.page, allPageIds.value, true);
        }
        return { message: `已切换设置页：${activePageId.value}` };
      },
    },
    ...(!props.panelProps.tabbed
      ? [
          {
            name: 'close',
            description: '关闭设置弹窗',
            risk: 'reversible' as const,
            run: () => {
              emit('close');
              return { message: '已关闭设置弹窗' };
            },
          },
        ]
      : []),
  ],
}));
</script>

<template>
  <ModalBackdrop
    v-surface-motion="!panelProps.windowed && !panelProps.tabbed ? 'SettingsPanel:0' : false"
    :active="!panelProps.windowed && !panelProps.tabbed"
    class="modal-backdrop settings-backdrop"
    :class="{ 'settings-windowed': panelProps.windowed, 'settings-tabbed': panelProps.tabbed }"
    :data-surface-role="!panelProps.windowed && !panelProps.tabbed ? 'backdrop' : undefined"
    @close="emit('close')"
  >
    <section
      ref="settingsDialog"
      v-ui-node="settingsUiNode"
      class="settings-dialog settings-shell workbench-modal-surface tano-form"
      :class="{ 'settings-tabbed-dialog': panelProps.tabbed }"
      :data-surface-role="!panelProps.windowed && !panelProps.tabbed ? 'dialog' : undefined"
      tabindex="-1"
      :role="panelProps.tabbed ? 'region' : 'dialog'"
      :aria-modal="!panelProps.windowed && !panelProps.tabbed ? true : undefined"
      aria-labelledby="settings-title"
      @keydown="keydown"
    >
      <div
        v-if="panelProps.windowed"
        class="settings-window-drag-region"
        aria-hidden="true"
        @mousedown="emit('drag-window', $event)"
      />

      <aside class="settings-nav" :aria-label="t('设置分类')">
        <label class="settings-search">
          <Search :size="16" />
          <input
            v-model="search"
            type="search"
            :placeholder="t('搜索设置…')"
            :aria-label="t('搜索设置')"
          />
        </label>

        <div class="settings-nav-scroll panel-scrollbar">
          <template v-for="(group, groupIdx) in visibleNavGroups" :key="group.id">
            <hr
              v-if="group.dividerBefore && groupIdx > 0"
              class="settings-nav-divider"
              aria-hidden="true"
            />
            <div
              class="settings-nav-section"
              :data-settings-group="group.id"
              role="group"
              :aria-label="group.label ?? group.pages[0]?.label"
            >
              <span v-if="group.label" class="settings-nav-group">{{ group.label }}</span>
              <div class="settings-nav-items">
                <button
                  v-for="item in group.pages"
                  :key="item.id"
                  type="button"
                  :data-settings-nav="item.id"
                  :class="{ selected: activePageId === item.id }"
                  :aria-current="activePageId === item.id ? 'page' : undefined"
                  @click="activePageId = item.id"
                >
                  <img
                    v-if="typeof item.icon === 'string'"
                    :src="item.icon"
                    alt=""
                    class="settings-nav-plugin-icon"
                  />
                  <component
                    :is="item.icon || Puzzle"
                    v-else
                    :size="16"
                    :stroke-width="1.75"
                  />
                  <span class="settings-nav-item-label">{{ item.label }}</span>
                  <span
                    v-if="group.id === 'modules' && item.owner?.kind === 'builtin'"
                    class="settings-official-tag"
                  >
                    {{ t('官方') }}
                  </span>
                </button>
              </div>
              <template v-for="item in group.pages" :key="`${item.id}-search-results`">
                <div
                  v-if="search.trim() && settingMatchesByPage.has(item.id)"
                  class="settings-nav-setting-results"
                >
                  <button
                    v-for="setting in settingMatchesByPage.get(item.id)"
                    :key="setting.id"
                    type="button"
                    class="settings-nav-setting"
                    :class="{ selected: focusedSetting === setting.id }"
                    @click="selectSetting(setting)"
                  >
                    <span>{{ setting.label }}</span>
                  </button>
                </div>
              </template>
            </div>
          </template>
          <p v-if="!visiblePageCount" class="settings-search-empty">{{ t('没有找到相关设置') }}</p>
        </div>

        <div class="settings-nav-foot">
          <span class="settings-workspace-icon">
            <WorkspaceIcon
              v-if="panelProps.workspace"
              :icon="panelProps.workspaceSettings?.icon"
              :mode="panelProps.mode"
              :size="17"
            />
            <House v-else :size="17" />
          </span>
          <div>
            <span>{{ panelProps.workspace?.name ?? t('主页') }}</span>
            <small>{{
              !panelProps.workspace
                ? t('本设备')
                : panelProps.mode === 'demo'
                  ? t('浏览器演示')
                  : panelProps.mode === 'web'
                    ? t('在线工作区')
                    : t('本地工作区')
            }}</small>
          </div>
        </div>
      </aside>

      <button
        v-if="panelProps.canOpenWindow && !panelProps.windowed && !panelProps.tabbed"
        class="settings-close settings-open-window"
        :class="{ 'settings-open-window-with-tab': panelProps.canOpenTab, 'settings-action-hidden': !atTop }"
        :inert="!atTop"
        :aria-hidden="!atTop"
        type="button"
        :disabled="panelProps.openingWindow"
        :aria-label="t('在新窗口打开')"
        :data-tooltip="t('在新窗口打开')"
        @click="emit('open-window', activePageId)"
      >
        <ExternalLink :size="18" />
      </button>
      <button
        v-if="panelProps.canOpenTab && !panelProps.windowed && !panelProps.tabbed"
        class="settings-close settings-open-tab"
        :class="{ 'settings-action-hidden': !atTop }"
        :inert="!atTop"
        :aria-hidden="!atTop"
        type="button"
        :aria-label="t('作为标签页打开')"
        :data-tooltip="t('作为标签页打开')"
        @click="emit('open-tab', activePageId)"
      >
        <PanelTop :size="18" />
      </button>
      <button
        v-if="!panelProps.windowed && !panelProps.tabbed"
        class="settings-close"
        type="button"
        :aria-label="t('关闭设置')"
        :data-tooltip="t('关闭设置')"
        @click="emit('close')"
      >
        <X :size="18" />
      </button>

      <main
        ref="mainContent"
        v-enter-stagger="{
          items: '.settings-content > *, .settings-main > .plugin-surface',
          split: 120,
          key: activePageId,
          initial: !!(panelProps.windowed || panelProps.tabbed),
          spread: 300,
        }"
        class="settings-main panel-scrollbar"
        @scroll="atTop = ($event.target as HTMLElement).scrollTop <= 0"
      >
        <div v-if="!visiblePageCount" class="settings-content">
          <h2 id="settings-title">{{ t('搜索设置') }}</h2>
          <p class="settings-lead">{{ t('没有找到相关设置，请尝试其他关键词。') }}</p>
        </div>

        <template v-else-if="activeNavPage">
          <!-- About page -->
          <SettingsAboutPage
            v-if="activeNavPage.id === 'about'"
            hide-developer-mode
          >
            <template #update-panel>
              <slot name="update-panel" />
            </template>
            <template #about-extra>
              <slot name="about-extra" />
            </template>
          </SettingsAboutPage>

          <!-- Shortcuts page -->
          <div v-else-if="activeNavPage.id === 'shortcuts'" class="settings-content">
            <div class="settings-title-line">
              <h2 id="settings-title">{{ t('快捷键') }}</h2>
            </div>
            <ShortcutSettings
              :bindings="panelProps.shortcuts ?? defaultShortcutBindings"
              :initial-filter="shortcutFilter"
              @change="ctx.emitUpdateShortcuts($event)"
            />
          </div>

          <!-- Workspace general page (reuses rich WorkspaceGeneralSettings + deletion + members-export) -->
          <SettingsWorkspacePage v-else-if="activeNavPage.id === 'workspace.general'">
            <template #workspace-members-export>
              <slot name="workspace-members-export" />
            </template>
          </SettingsWorkspacePage>

          <!-- Built-in Assistant module page -->
          <div v-else-if="activeNavPage.id === 'module.assistant'" class="settings-content">
            <header class="settings-module-header">
              <div class="settings-module-title">
                <component :is="activeNavPage.icon" :size="20" :stroke-width="1.75" />
                <h2 id="settings-title">{{ activeNavPage.label }}</h2>
                <span class="settings-official-tag">{{ t('官方') }}</span>
              </div>
              <p v-if="activeNavPage.description" class="settings-lead">{{ activeNavPage.description }}</p>
            </header>
            <AssistantSettings @changed="emit('assistant-changed')" />
            <footer class="settings-module-footer">
              <button
                type="button"
                class="settings-module-link"
                @click="openShortcutsForModule(t('助手'))"
              >
                <span>{{ t('快捷键') }}</span>
                <ArrowRight :size="14" />
              </button>
            </footer>
          </div>

          <!-- Built-in SSH module page -->
          <div v-else-if="activeNavPage.id === 'module.ssh'" class="settings-content">
            <header class="settings-module-header">
              <div class="settings-module-title">
                <component :is="activeNavPage.icon" :size="20" :stroke-width="1.75" />
                <h2 id="settings-title">{{ activeNavPage.label }}</h2>
                <span class="settings-official-tag">{{ t('官方') }}</span>
              </div>
              <p v-if="activeNavPage.description" class="settings-lead">{{ activeNavPage.description }}</p>
            </header>
            <SettingsSshPage />
            <footer class="settings-module-footer">
              <button
                type="button"
                class="settings-module-link"
                @click="openShortcutsForModule('SSH')"
              >
                <span>{{ t('快捷键') }}</span>
                <ArrowRight :size="14" />
              </button>
            </footer>
          </div>

          <!-- Whole-page trusted custom component (Cloud account, billing, sharing, write-recovery, etc.) -->
          <div
            v-else-if="activeNavPage.sections.length === 1 && activeNavPage.sections[0].component"
            class="settings-content"
          >
            <component
              :is="activeNavPage.sections[0].component"
              :mode="panelProps.mode"
              :workspace="panelProps.workspace"
              :active-file="panelProps.activeFile"
            />
          </div>

          <!-- Declarative pages: general, appearance, editor, workspace.markdown, module.calendar, plugin.<id> -->
          <div v-else class="settings-content">
            <header
              v-if="activeNavPage.group === 'modules'"
              class="settings-module-header"
            >
              <div class="settings-module-title">
                <img
                  v-if="typeof activeNavPage.icon === 'string'"
                  :src="activeNavPage.icon"
                  alt=""
                  class="settings-module-icon-img"
                />
                <component
                  :is="activeNavPage.icon || Puzzle"
                  v-else
                  :size="20"
                  :stroke-width="1.75"
                />
                <h2 id="settings-title">{{ activeNavPage.label }}</h2>
                <span
                  v-if="activeNavPage.owner?.kind === 'builtin'"
                  class="settings-official-tag"
                >
                  {{ t('官方') }}
                </span>
              </div>
              <p v-if="activeNavPage.description" class="settings-lead">
                {{ activeNavPage.description }}
              </p>
            </header>

            <div v-else class="settings-title-line">
              <h2 id="settings-title">{{ activeNavPage.label }}</h2>
              <div
                v-if="activeNavPage.id === 'appearance' && panelProps.appearance?.workspaceId"
                class="settings-scope-segmented"
                role="tablist"
                :aria-label="t('外观作用域')"
              >
                <button
                  type="button"
                  role="tab"
                  :aria-selected="appearanceScopeMode === 'user'"
                  :class="{ active: appearanceScopeMode === 'user' }"
                  @click="selectAppearanceScope('user')"
                >
                  {{ t('个人') }}
                </button>
                <button
                  type="button"
                  role="tab"
                  :aria-selected="appearanceScopeMode === 'workspaceOverride'"
                  :class="{ active: appearanceScopeMode === 'workspaceOverride' }"
                  @click="selectAppearanceScope('workspaceOverride')"
                >
                  {{ t('此工作区') }}
                </button>
              </div>
            </div>

            <p
              v-if="activeNavPage.group === 'workspace' && workspaceWriteNotice"
              class="settings-workspace-notice"
              role="status"
            >
              {{ workspaceWriteNotice }}
            </p>

            <SettingsSectionForm
              v-for="section in activeNavPage.sections"
              :key="section.id"
              :section="section"
              :definitions="registry.definitionsForSection(section.id)"
              :service="service"
              :context="pageContext"
              :platform="platform"
              :scope-mode="activeNavPage.id === 'appearance' ? appearanceScopeMode : 'user'"
              :disabled="activeNavPage.group === 'workspace' && ctx.rulesDisabled.value"
              :hide-heading="activeNavPage.group === 'modules' && activeNavPage.sections.length === 1"
              :section-override="section.id === 'appearance.theme'"
              :section-overridden="
                section.id === 'appearance.theme' &&
                appearanceScopeMode === 'workspaceOverride' &&
                panelProps.appearance?.scope === 'workspace'
              "
              :section-notice="
                section.id === 'appearance.theme' &&
                appearanceScopeMode === 'user' &&
                panelProps.appearance?.scope === 'workspace'
                  ? t('此工作区正在使用单独的外观，这里的修改不会在当前工作区生效')
                  : undefined
              "
              @reset-section-override="resetAppearanceWorkspaceOverride"
            >
              <template #custom-appearance.presets>
                <section
                  v-if="panelProps.appearance"
                  class="theme-presets"
                  data-settings-key="appearance.presets"
                  :aria-label="t('主题预设')"
                >
                  <h3>{{ t('主题预设') }}</h3>
                  <p>{{ t('只应用预设声明的配色、图标、布局、材质和形态，未指定的项保持当前。') }}</p>
                  <ThemePresetPicker
                    :appearance="panelProps.appearance"
                    @select="handlePresetSelect"
                  />
                </section>
              </template>

              <template #custom-appearance.glassWallpaper>
                <div
                  v-if="panelProps.appearance && ctx.frostActive.value"
                  data-settings-key="appearance.glassWallpaper"
                >
                  <GlassWallpaperSetting />
                </div>
              </template>

              <template #custom-appearance.documentFont>
                <div
                  v-if="!ctx.splitFonts.value.enabled"
                  class="settings-row"
                  data-settings-key="appearance.documentFont"
                >
                  <div>
                    <strong>{{ t('可视化编辑字体') }}</strong>
                    <p>{{ t('选择内置字体，或使用本机已安装的字体。') }}</p>
                  </div>
                  <select
                    :value="panelProps.visualFontChoice"
                    :aria-label="t('可视化编辑字体')"
                    @change="ctx.emitUpdateVisualFontChoice(($event.target as HTMLSelectElement).value as VisualFontChoice)"
                  >
                    <option
                      v-for="opt in visualFontOptions"
                      :key="opt.value"
                      :value="opt.value"
                    >
                      {{ t(opt.label) }}
                    </option>
                  </select>
                </div>
              </template>

              <template #custom-appearance.splitFonts>
                <div class="settings-row" data-settings-key="appearance.splitFonts">
                  <div>
                    <strong>{{ t('分别设置中英文字体') }}</strong>
                    <p>{{ t('开启后分别选择中文和英文字体；关闭后恢复统一字体设置。') }}</p>
                  </div>
                  <button
                    type="button"
                    class="settings-switch"
                    :class="{ on: ctx.splitFonts.value.enabled }"
                    role="switch"
                    :aria-checked="ctx.splitFonts.value.enabled"
                    :aria-label="t('分别设置中英文字体')"
                    @click="toggleSplitFonts"
                  >
                    <span />
                  </button>
                </div>
                <template v-if="ctx.splitFonts.value.enabled">
                  <div class="settings-row" data-settings-key="appearance.chineseFont">
                    <div>
                      <strong>{{ t('中文字体') }}</strong>
                      <p>{{ t('选择内置字体，或使用本机已安装的字体。') }}</p>
                    </div>
                    <select
                      :value="ctx.splitFonts.value.chinese.choice"
                      :aria-label="t('中文字体')"
                      @change="updateSplitFont('chinese', ($event.target as HTMLSelectElement).value as VisualFontChoice)"
                    >
                      <option v-for="opt in visualFontOptions" :key="opt.value" :value="opt.value">
                        {{ t(opt.label) }}
                      </option>
                    </select>
                  </div>
                  <div
                    v-if="ctx.splitFonts.value.chinese.choice === 'custom'"
                    class="settings-row settings-custom-font-row"
                  >
                    <div>
                      <strong>{{ t('中文字体名称') }}</strong>
                    </div>
                    <input
                      :value="ctx.splitFonts.value.chinese.customName"
                      type="text"
                      maxlength="80"
                      autocomplete="off"
                      @input="updateSplitFontName('chinese', $event)"
                    />
                  </div>
                  <div class="settings-row" data-settings-key="appearance.englishFont">
                    <div>
                      <strong>{{ t('英文字体') }}</strong>
                      <p>{{ t('选择内置字体，或使用本机已安装的字体。') }}</p>
                    </div>
                    <select
                      :value="ctx.splitFonts.value.english.choice"
                      :aria-label="t('英文字体')"
                      @change="updateSplitFont('english', ($event.target as HTMLSelectElement).value as VisualFontChoice)"
                    >
                      <option v-for="opt in visualFontOptions" :key="opt.value" :value="opt.value">
                        {{ t(opt.label) }}
                      </option>
                    </select>
                  </div>
                  <div
                    v-if="ctx.splitFonts.value.english.choice === 'custom'"
                    class="settings-row settings-custom-font-row"
                  >
                    <div>
                      <strong>{{ t('英文字体名称') }}</strong>
                    </div>
                    <input
                      :value="ctx.splitFonts.value.english.customName"
                      type="text"
                      maxlength="80"
                      autocomplete="off"
                      @input="updateSplitFontName('english', $event)"
                    />
                  </div>
                </template>
              </template>
            </SettingsSectionForm>

            <!-- Plugin settings views rendered below declarative form -->
            <template v-if="pluginViewsByPage.get(activeNavPage.id)?.length">
              <section
                v-for="pluginPage in pluginViewsByPage.get(activeNavPage.id)"
                :key="pluginPage.view.key"
                class="settings-section settings-plugin-view-section"
                :data-settings-key="`plugin-view-${pluginPage.view.key}`"
                :aria-label="pluginPage.view.label"
              >
                <h3>{{ pluginPage.view.label }}</h3>
                <PluginSurface
                  v-if="panelProps.executePlugin"
                  :view="pluginPage.view"
                  :workspace-id="pluginPage.workspaceId"
                  :runtime="pluginPage.runtime"
                  :execute="panelProps.executePlugin"
                />
              </section>
            </template>

            <!-- Module page footer links (§4.2) -->
            <footer
              v-if="activeNavPage.group === 'modules'"
              class="settings-module-footer"
            >
              <button
                type="button"
                class="settings-module-link"
                @click="openShortcutsForModule(activeNavPage.label)"
              >
                <span>{{ t('快捷键') }}</span>
                <ArrowRight :size="14" />
              </button>
              <button
                v-if="activeNavPage.owner?.kind === 'plugin'"
                type="button"
                class="settings-module-link"
                @click="openPluginPermissions(activeNavPage.owner.id)"
              >
                <span>{{ t('权限与管理') }}</span>
                <ArrowRight :size="14" />
              </button>
            </footer>
          </div>
        </template>
      </main>
    </section>
  </ModalBackdrop>
</template>
