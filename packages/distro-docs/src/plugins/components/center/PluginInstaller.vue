<script setup lang="ts">
import { vUiNode } from '@tano.page/workbench/ui-tree/vue';
import './plugin-center.css';
import { recordHelpCompleted } from '@tano.page/workbench/help/help-checklist';
import { usePluginActions, matchesPlugin } from '../../use-plugin-actions';
import LoadingSkeleton from '@tano.page/workbench/shell/components/LoadingSkeleton.vue';
import { retiredSystemPlugin, type MarketplaceBreadcrumbPage, type MarketplaceSection } from '@tano.page/workbench/plugins/workspace-plugins';
import { t } from '@tano.page/workbench/i18n/i18n';
import { vEnterStagger } from '@tano.page/workbench/shell/layout/enter-stagger';
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useSlots, watch } from 'vue';
import { useWindowContext } from '@tano.page/workbench/windows/context';
import {
  Check,
  ChevronDown,
  Code2,
  Package,
  Plus,
  Search,
  X,
} from 'lucide-vue-next';
import type { PluginManifest, WorkspacePersonalPluginPolicy } from '@tano.page/protocol';
import { useWorkbenchRuntime } from '@tano.page/workbench/runtime';
import { workbenchPrefsKey } from '@tano.page/workbench/shell/workbench-context';
import PluginRuntimePanel from '../PluginRuntimePanel.vue';
import PluginTrustDialog from '../PluginTrustDialog.vue';
import PluginCatalogBrowser from './PluginCatalogBrowser.vue';
import PluginConnections from '../PluginConnections.vue';
import PluginAutomations from '../PluginAutomations.vue';
import PluginImportDialog from './PluginImportDialog.vue';
import PluginDeveloperArea from './PluginDeveloperArea.vue';
import MarketplaceFeaturedSection from './MarketplaceFeaturedSection.vue';
import { useWorkbenchContributions } from '@tano.page/workbench/shell/contributions/registry';

import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';

import PluginListItem from './PluginListItem.vue';
import { isFeatureEnabled } from '@tano.page/workbench/features';
import {
  listDistroSandboxModules,
  resolveDistroPlatform,
  tanoWorkbenchDistroManifest,
  type DistroModuleEntry,
} from '../../../kernel-host/factory/distro-manifest';
import {
  bundledObjectPluginCatalog,
  bundledPluginCatalog,
  type PluginCatalogEntry,
} from '@tano.page/workbench/plugins/catalog/plugin-catalog';

const props = withDefaults(
  defineProps<{
    catalog?: readonly PluginCatalogEntry[];
    developerMode?: boolean;
    templateSource?: string;
    templateInitialize?: { title: string; apply: (content: string) => void | Promise<void>; returnFileId?: string };
  }>(),
  {
    catalog: () => bundledPluginCatalog,
    developerMode: undefined,
    templateSource: '',
    templateInitialize: undefined,
  },
);
const slots = useSlots();
const workbench = inject(workbenchPrefsKey, null);
const runtime = useWorkbenchRuntime();
const store = useWorkspaceStore();
const contributions = useWorkbenchContributions();
const templatesService = computed(() => contributions.service('templates'));
const templatesAvailable = computed(() => Boolean(templatesService.value));
const { error, status, pending, pendingTrustId, busy, change, authorizeById, installFromCatalog } = usePluginActions(
  undefined,
  () => props.catalog,
);
const pendingTrustInstallation = computed(() =>
  pendingTrustId.value
    ? store.installedPlugins.find((item) => item.manifest.id === pendingTrustId.value)
    : undefined,
);
const emit = defineEmits<{
  createObject: [type: string];
  feedback: [status: string, error: string];
  enableDeveloperMode: [];
  dismissTemplateInitialize: [];
}>();

const localDeveloperMode = ref(false);
const isDeveloperMode = computed(
  () => props.developerMode ?? (workbench ? Boolean(workbench.developerMode) : localDeveloperMode.value),
);
const communityAvailable = computed(() => Boolean(store.pluginCatalogSource));
const automationsAvailable = computed(() => Boolean(runtime.plugins?.automations));
const pluginObjectTypes = computed(() =>
  store.objectDefinitions.filter((type) => type.category === 'plugin' && type.storage === 'record'),
);
watch([status, error], ([message, failure]) => emit('feedback', message, failure));

const search = ref<HTMLInputElement>();
const view = ref<MarketplaceSection>(props.templateInitialize ? 'templates' : 'featured');
const developerOpened = ref(false);
const developerSection = ref<'tools' | 'forge' | 'publishing'>('tools');
const query = ref('');
const category = ref('all');
const pluginSource = ref<'all' | 'bundled' | 'community'>('all');
const installedFilter = ref('all');
const importing = ref(false);
const selectedTemplateId = ref<string>();
const templateLibraryRef = ref<{ resetToBrowse?: () => void }>();
const templateSubPages = shallowRef<MarketplaceBreadcrumbPage[]>([]);

const pageSize = 24;
const visibleLimit = ref(pageSize);
const categories = computed(() => {
  const groups = new Map<string, { id: string; label: string; count: number }>();
  for (const { category } of props.catalog) {
    const group = groups.get(category.id);
    if (group) group.count++;
    else groups.set(category.id, { ...category, count: 1 });
  }
  return [...groups.values()];
});
const installedById = computed(
  () => new Map(store.installedPlugins.map((item) => [item.manifest.id, item])),
);
const feedbackError = computed(() => error.value || store.pluginError);

const matches = (plugin: PluginManifest) => matchesPlugin(plugin, query.value);
const usingDefaultCatalog = computed(() => props.catalog === bundledPluginCatalog);
const platform = computed(() => resolveDistroPlatform(runtime.native, runtime.mobile));
const seedTick = ref(0);
const seedBusyId = ref('');

function isKernelSeedActive(id: string): boolean {
  void seedTick.value;
  const inspected = runtime.kernel?.inspect() as
    | { modules?: Array<{ manifest?: { id?: string }; state?: string }> }
    | undefined;
  return Boolean(
    inspected?.modules?.some((item) => item.manifest?.id === id && item.state === 'active'),
  );
}

interface FactoryBuiltinItem {
  readonly entry: DistroModuleEntry;
  readonly format: 'plugin-v2' | 'kernel-sandbox';
  readonly manifest: PluginManifest;
  readonly categoryId: string;
  readonly enabled: boolean;
  readonly toggleDisabled: boolean;
  readonly hasDetail: boolean;
}

const factoryBuiltinItems = computed<FactoryBuiltinItem[]>(() => {
  if (!usingDefaultCatalog.value) return [];
  const entries = listDistroSandboxModules(tanoWorkbenchDistroManifest, {
    platform: platform.value,
    isFeatureEnabled: (feature) => isFeatureEnabled(feature as never),
  });
  const items: FactoryBuiltinItem[] = [];
  for (const entry of entries) {
    const loader = entry.sandboxLoader;
    if (!loader) continue;
    if (loader.format === 'plugin-v2' && loader.pluginManifest) {
      items.push({
        entry,
        format: 'plugin-v2',
        manifest: loader.pluginManifest,
        categoryId: loader.category?.id ?? 'tools',
        enabled: Boolean(installedById.value.get(entry.id)?.enabled),
        toggleDisabled: !store.workspace,
        hasDetail: true,
      });
    } else if (loader.format === 'kernel-sandbox') {
      const displayManifest: PluginManifest = {
        manifestVersion: 1,
        id: entry.id,
        name: t(entry.name ?? entry.id),
        version: entry.version ?? tanoWorkbenchDistroManifest.version,
        description: t(entry.description ?? ''),
        objectTypes: [],
        relationTypes: [],
      };
      items.push({
        entry,
        format: 'kernel-sandbox',
        manifest: displayManifest,
        categoryId: 'tools',
        enabled: isKernelSeedActive(entry.id),
        toggleDisabled: !runtime.kernel?.enableFactorySeed || !runtime.kernel?.disableFactorySeed,
        hasDetail: entry.id === 'tano.editor.chinese-input',
      });
    }
  }
  return items.filter(
    (item) =>
      (category.value === 'all' || item.categoryId === category.value) && matches(item.manifest),
  );
});

async function toggleFactoryBuiltin(item: FactoryBuiltinItem, nextEnabled: boolean) {
  if (item.format === 'plugin-v2') {
    await change({ id: item.entry.id, enabled: nextEnabled });
    return;
  }
  if (!runtime.kernel?.enableFactorySeed || !runtime.kernel?.disableFactorySeed) return;
  if (seedBusyId.value) return;
  seedBusyId.value = item.entry.id;
  error.value = '';
  status.value = '';
  try {
    if (nextEnabled) {
      const res = await runtime.kernel.enableFactorySeed(item.entry.id);
      if (!res.ok) throw new Error(res.error);
      status.value = t('{0}已启用', [item.manifest.name]);
    } else {
      await runtime.kernel.disableFactorySeed(item.entry.id);
      status.value = t('{0}已停用', [item.manifest.name]);
    }
    seedTick.value++;
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    seedBusyId.value = '';
  }
}

const catalog = computed(() =>
  props.catalog
    .filter((entry) => !retiredSystemPlugin(entry.manifest.id))
    .filter(
      (entry) =>
        (category.value === 'all' || entry.category.id === category.value) &&
        matches(entry.manifest),
    )
    .map((entry) => entry.manifest),
);
const catalogObjectPlugins = computed(() =>
  bundledObjectPluginCatalog
    .filter((entry) => !retiredSystemPlugin(entry.manifest.id))
    .filter(
      (entry) =>
        (category.value === 'all' || entry.category.id === category.value) &&
        matches(entry.manifest),
    )
    .map((entry) => entry.manifest),
);
const installed = computed(() =>
  store.installedPlugins.filter(
    (item) =>
      matches(item.manifest) &&
      (installedFilter.value === 'all' || item.enabled === (installedFilter.value === 'enabled')),
  ),
);
const resultCount = computed(() =>
  view.value === 'plugins'
    ? usingDefaultCatalog.value
      ? factoryBuiltinItems.value.length + catalogObjectPlugins.value.length
      : catalog.value.length
    : installed.value.length,
);
const visiblePlugins = computed(() =>
  (view.value === 'plugins'
    ? usingDefaultCatalog.value
      ? catalogObjectPlugins.value
      : catalog.value
    : installed.value.map((item) => item.manifest)
  ).slice(0, visibleLimit.value),
);
const remaining = computed(() =>
  Math.max(
    0,
    (view.value === 'plugins' && usingDefaultCatalog.value
      ? catalogObjectPlugins.value.length
      : resultCount.value) - visibleLimit.value,
  ),
);
const resultsTitle = computed(() =>
  query.value.trim()
    ? t('搜索结果')
    : view.value === 'installed'
      ? t('我的插件')
      : (categories.value.find((item) => item.id === category.value)?.label ?? t('内置插件')),
);
const searchVisible = computed(
  () =>
    view.value === 'featured' ||
    view.value === 'plugins' ||
    view.value === 'templates' ||
    view.value === 'installed',
);
const searchPlaceholder = computed(() => {
  if (view.value === 'featured') return templatesAvailable.value ? t('搜索插件或模板') : t('搜索插件');
  if (view.value === 'templates') return t('搜索模板');
  if (view.value === 'installed') return t('搜索已安装插件');
  return t('搜索插件');
});

watch([view, query, category, pluginSource, installedFilter, () => props.catalog], () => {
  visibleLimit.value = pageSize;
});
watch(isDeveloperMode, (enabled) => {
  if (!enabled) {
    developerOpened.value = false;
    if (view.value === 'developer') view.value = 'featured';
  }
});
watch(communityAvailable, (available) => {
  if (!available) pluginSource.value = 'all';
});
watch(
  () => store.marketplaceNavigation,
  (nav) => {
    if (!nav) return;
    chooseView(nav.section);
  },
  { immediate: true },
);
watch(
  () => props.templateInitialize,
  (init) => {
    if (init && templatesAvailable.value) view.value = 'templates';
  },
);
watch(templatesAvailable, (available) => {
  if (!available && view.value === 'templates') {
    view.value = 'featured';
    selectedTemplateId.value = undefined;
    templateSubPages.value = [];
  }
});

function chooseView(value: MarketplaceSection) {
  if (value === 'templates' && !templatesAvailable.value) return;
  if (value === 'customize' && !slots.customize) return;
  if (value === 'developer' && !isDeveloperMode.value) return;
  if (value === 'developer') developerOpened.value = true;
  if (value !== 'templates') {
    selectedTemplateId.value = undefined;
    templateSubPages.value = [];
  }
  view.value = value;
  query.value = '';
  category.value = 'all';
  pluginSource.value = 'all';
  installedFilter.value = 'all';
}
const sectionLabels: Record<Exclude<MarketplaceSection, 'featured'>, () => string> = {
  plugins: () => t('插件'),
  templates: () => t('模板'),
  installed: () => t('已安装'),
  customize: () => t('工作台微调'),
  developer: () => t('开发者'),
};
const breadcrumbPages = computed<MarketplaceBreadcrumbPage[]>(() => {
  if (view.value === 'featured') {
    return [{ id: 'market', label: t('市场'), current: true }];
  }
  const pages: MarketplaceBreadcrumbPage[] = [
    { id: 'market', label: t('市场'), action: () => chooseView('featured') },
  ];
  if (view.value === 'templates') {
    const hasSub = templateSubPages.value.length > 0;
    pages.push({
      id: 'templates',
      label: t('模板'),
      current: !hasSub,
      action: () => templateLibraryRef.value?.resetToBrowse?.(),
    });
    pages.push(...templateSubPages.value);
  } else {
    pages.push({ id: view.value, label: sectionLabels[view.value](), current: true });
  }
  return pages;
});
watch(
  breadcrumbPages,
  (pages) => {
    store.setMarketplaceBreadcrumb(pages);
  },
  { immediate: true },
);
const { window: hostWindow } = useWindowContext();
function editableTarget(target: EventTarget | null) {
  const element = target as HTMLElement | null;
  return Boolean(element?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]'));
}
/** `/` jumps to the market search while the market page is the visible surface. */
function focusSearchShortcut(event: KeyboardEvent) {
  if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
  if (editableTarget(event.target) || !search.value?.offsetParent) return;
  event.preventDefault();
  search.value.focus();
  search.value.select();
}
function searchKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  if (query.value) query.value = '';
  else search.value?.blur();
}
onMounted(() => hostWindow.addEventListener('keydown', focusSearchShortcut));
onBeforeUnmount(() => {
  hostWindow.removeEventListener('keydown', focusSearchShortcut);
  store.setMarketplaceBreadcrumb([]);
});
function openTemplateFromFeatured(id: string) {
  if (!templatesAvailable.value) return;
  selectedTemplateId.value = id;
  view.value = 'templates';
  query.value = '';
}
function enableDeveloperArea() {
  if (workbench) {
    workbench.developerMode = true;
  } else {
    localDeveloperMode.value = true;
  }
  emit('enableDeveloperMode');
  nextTick(() => {
    if (isDeveloperMode.value) {
      developerSection.value = 'tools';
      chooseView('developer');
    }
  });
}
function updatePersonalPolicy(value: WorkspacePersonalPluginPolicy) {
  if (!store.workspace) return;
  void change({ personalCodePlugins: value });
}
function clearFilters() {
  query.value = '';
  category.value = 'all';
  pluginSource.value = 'all';
  installedFilter.value = 'all';
  search.value?.focus();
}
function browse() {
  chooseView('plugins');
  nextTick(() => search.value?.focus());
}
function showDetails(plugin: PluginManifest) {
  recordHelpCompleted('plugins', 'plugin-details');
  void store.openPluginDetail(plugin.id);
}
function openImport() {
  error.value = '';
  status.value = '';
  importing.value = true;
}
defineExpose({ openImport });
watch(
  () => store.workspace?.id,
  () => {
    importing.value = false;
    developerOpened.value = false;
    selectedTemplateId.value = undefined;
    error.value = '';
    status.value = '';
    chooseView('featured');
  },
);
</script>

<template>
  <div class="plugin-center">
    <LoadingSkeleton v-if="store.workspaceLoading?.plugins" :rows="6" />
    <!-- Hidden behind the skeleton while plugins load: enters when shown. -->
    <div
      v-show="!store.workspaceLoading?.plugins"
      v-enter-stagger="'.center-heading, .catalog-navigation, .catalog-heading, .plugin-list > *, .pc-empty, .catalog-more, .center-footer'"
      class="component-loading-content"
    >
      <div class="catalog-controls">
        <header class="center-heading">
          <div class="center-title">
            <h1>{{ t('市场') }}</h1>
            <p>{{ t('发现插件、模板与工作台微调，打造适合你的同页。') }}</p>
          </div>
          <div class="heading-actions">
            <label v-if="searchVisible" class="plugin-search"
              ><Search :size="15" aria-hidden="true" />
              <input
                ref="search"
                v-model="query"
                type="search"
                :aria-label="searchPlaceholder"
                :placeholder="searchPlaceholder"
                aria-keyshortcuts="/"
                @keydown="searchKeydown"
              />
              <button
                v-if="query"
                type="button"
                :aria-label="t('清空搜索')"
                @click="
                  query = '';
                  search?.focus();
                "
              >
                <X :size="14" />
              </button>
            </label>
          </div>
        </header>
        <div class="catalog-navigation">
          <nav class="center-nav" :aria-label="t('市场导航')">
            <button
              :class="{ active: view === 'featured' }"
              :aria-pressed="view === 'featured'"
              @click="chooseView('featured')"
            >
              {{ t('推荐') }}
            </button>
            <button
              :class="{ active: view === 'plugins' }"
              :aria-pressed="view === 'plugins'"
              @click="chooseView('plugins')"
            >
              {{ t('插件') }}
            </button>
            <button
              v-if="templatesAvailable"
              :class="{ active: view === 'templates' }"
              :aria-pressed="view === 'templates'"
              @click="chooseView('templates')"
            >
              {{ t('模板') }}
            </button>
            <button
              :class="{ active: view === 'installed' }"
              :aria-pressed="view === 'installed'"
              @click="chooseView('installed')"
            >
              {{ t('已安装') }} <span class="nav-count">{{ store.installedPlugins.length }}</span>
            </button>
            <button
              v-if="$slots.customize"
              :class="{ active: view === 'customize' }"
              :aria-pressed="view === 'customize'"
              @click="chooseView('customize')"
            >
              {{ t('工作台微调') }}
            </button>
            <button
              v-if="isDeveloperMode"
              :class="{ active: view === 'developer' }"
              :aria-pressed="view === 'developer'"
              @click="chooseView('developer')"
            >
              <Code2 :size="14" aria-hidden="true" />{{ t('开发者') }}
            </button>
          </nav>
          <div v-if="view === 'plugins' || view === 'installed'" class="catalog-filters">
            <label v-if="view === 'plugins' && communityAvailable" class="catalog-filter">
              <select v-model="pluginSource" :aria-label="t('插件来源')">
                <option value="all">{{ t('全部来源') }}</option>
                <option value="bundled">{{ t('内置插件') }}</option>
                <option value="community">{{ t('社区目录') }}</option>
              </select>
              <ChevronDown :size="13" aria-hidden="true" />
            </label>
            <label v-if="view === 'plugins' && pluginSource !== 'community'" class="catalog-filter">
              <select v-model="category" :aria-label="t('插件分类')">
                <option value="all">{{ t('全部分类') }}</option>
                <option v-for="group in categories" :key="group.id" :value="group.id">
                  {{ t(group.label) }} · {{ group.count }}
                </option>
              </select>
              <ChevronDown :size="13" aria-hidden="true" />
            </label>
            <label v-else-if="view === 'installed'" class="catalog-filter">
              <select v-model="installedFilter" :aria-label="t('安装状态')">
                <option value="all">{{ t('全部状态') }}</option>
                <option value="enabled">{{ t('已启用') }}</option>
                <option value="disabled">{{ t('已停用') }}</option>
              </select>
              <ChevronDown :size="13" aria-hidden="true" />
            </label>
          </div>
        </div>
      </div>

      <template v-if="!importing && view !== 'developer'">
        <p v-if="feedbackError" class="pc-feedback error" role="alert">{{ feedbackError }}</p>
        <p v-if="status" class="pc-feedback success" role="status">
          <Check :size="15" />{{ status }}
        </p>
      </template>

      <PluginDeveloperArea
        v-if="developerOpened && isDeveloperMode"
        v-show="view === 'developer'"
        :can-publish="!!$slots.publishing"
        :initial-section="developerSection"
        @open-import="openImport"
      >
        <template v-if="$slots.forge" #forge="slotProps">
          <slot name="forge" v-bind="slotProps" />
        </template>
        <template v-if="$slots.publishing" #publishing="slotProps">
          <slot name="publishing" v-bind="slotProps" />
        </template>
      </PluginDeveloperArea>

      <slot v-if="view === 'customize' && $slots.customize" name="customize" :developer-mode="isDeveloperMode" />

      <MarketplaceFeaturedSection
        v-else-if="view === 'featured'"
        :query="query"
        :plugins="catalog"
        :installed-by-id="installedById"
        :busy="busy || !store.canManagePlugins"
        :pending="pending"
        :templates-service="templatesService"
        @browse-plugins="chooseView('plugins')"
        @browse-templates="chooseView('templates')"
        @open-template="openTemplateFromFeatured"
        @details="showDetails"
        @install="installFromCatalog"
        @clear-filters="clearFilters"
      />

      <component
        :is="templatesService.libraryComponent"
        v-else-if="view === 'templates' && templatesService && store.workspace"
        ref="templateLibraryRef"
        :key="store.workspace.id"
        embedded
        :source="templateSource"
        :initialize="templateInitialize"
        :external-query="query"
        :initial-template-id="selectedTemplateId"
        @close="emit('dismissTemplateInitialize')"
        @clear-query="query = ''"
        @breadcrumb="templateSubPages = $event"
      />

      <section
        v-else-if="view === 'plugins' || view === 'installed'"
        class="catalog-results"
        :aria-label="view === 'plugins' ? t('可安装插件') : t('已安装插件')"
      >
        <template v-if="view === 'installed' || pluginSource !== 'community'">
          <template v-if="view === 'plugins' && usingDefaultCatalog">
            <section
              v-if="factoryBuiltinItems.length"
              v-ui-node="{
                id: 'market:builtins', parent: 'tab:view:plugins', kind: 'section', label: t('内置插件'),
                ariaFallback: { lazy: true, maxControls: factoryBuiltinItems.length * 2 }, defaultAction: false,
              }"
              class="builtin-distro-section"
              :aria-label="t('内置插件')"
            >
              <div class="catalog-heading">
                <h2>{{ t('内置插件') }}</h2>
                <span class="result-count" role="status" :aria-label="t('{0} 款内置插件', [factoryBuiltinItems.length])">{{
                  factoryBuiltinItems.length
                }}</span>
              </div>
              <div class="plugin-list">
                <PluginListItem
                  v-for="item in factoryBuiltinItems"
                  :key="item.entry.id"
                  :class="{ 'factory-seed-card': item.format === 'kernel-sandbox' }"
                  :plugin="item.manifest"
                  :installed="item.enabled"
                  :enabled="item.enabled"
                  factory-toggle
                  :clickable="item.hasDetail"
                  :toggle-disabled="item.toggleDisabled"
                  :busy="busy || seedBusyId === item.entry.id"
                  :pending="pending === item.entry.id || seedBusyId === item.entry.id"
                  @details="item.hasDetail ? showDetails(item.manifest) : undefined"
                  @toggle="(next) => toggleFactoryBuiltin(item, next)"
                />
              </div>
            </section>
            <template v-if="visiblePlugins.length">
              <div class="catalog-heading">
                <h2>{{ query.trim() ? t('搜索结果') : category === 'all' ? t('对象与扩展插件') : resultsTitle }}</h2>
                <span class="result-count" role="status" :aria-label="t('{0} 款插件', [catalogObjectPlugins.length])">{{
                  catalogObjectPlugins.length
                }}</span>
              </div>
              <div class="plugin-list">
                <PluginListItem
                  v-for="plugin in visiblePlugins"
                  :key="plugin.id"
                  :plugin="plugin"
                  :installed="installedById.has(plugin.id)"
                  :enabled="installedById.get(plugin.id)?.enabled"
                  :scope="installedById.get(plugin.id)?.scope"
                  :show-state="false"
                  :busy="busy || !store.canManagePlugins"
                  :pending="pending === plugin.id"
                  @details="showDetails(plugin)"
                  @install="installFromCatalog(plugin)"
                />
              </div>
            </template>
            <div v-if="!factoryBuiltinItems.length && !visiblePlugins.length && (!communityAvailable || pluginSource === 'bundled')" class="pc-empty">
              <Search :size="28" :stroke-width="1.4" />
              <h3>{{ t('没有找到匹配的插件') }}</h3>
              <p>{{ t('试试其他关键词，或调整筛选条件。') }}</p>
              <button class="pc-button pc-secondary" @click="clearFilters">{{ t('重置筛选') }}</button>
            </div>
          </template>
          <template v-else>
            <div class="catalog-heading">
              <h2>{{ resultsTitle }}</h2>
              <span class="result-count" role="status" :aria-label="t('{0} 款插件', [resultCount])">{{
                resultCount
              }}</span>
            </div>
            <div v-if="visiblePlugins.length" class="plugin-list">
              <PluginListItem
                v-for="plugin in visiblePlugins"
                :key="plugin.id"
                :plugin="plugin"
                :installed="installedById.has(plugin.id)"
                :enabled="installedById.get(plugin.id)?.enabled"
                :scope="installedById.get(plugin.id)?.scope"
                :show-state="view === 'installed'"
                :busy="busy || !store.canManagePlugins"
                :pending="pending === plugin.id"
                @details="showDetails(plugin)"
                @install="installFromCatalog(plugin)"
              />
            </div>
            <div v-else-if="view === 'installed' && !store.installedPlugins.length" class="pc-empty">
              <Package :size="28" :stroke-width="1.4" />
              <h3>{{ t('还没有安装插件') }}</h3>
              <p>{{ t('去发现适合你的插件，扩展你的工作台能力。') }}</p>
              <button class="pc-button pc-secondary" @click="browse">{{ t('浏览插件') }}</button>
            </div>
            <div v-else-if="view === 'installed' || !communityAvailable || pluginSource === 'bundled'" class="pc-empty">
              <Search :size="28" :stroke-width="1.4" />
              <h3>{{ t('没有找到匹配的插件') }}</h3>
              <p>{{ t('试试其他关键词，或调整筛选条件。') }}</p>
              <button class="pc-button pc-secondary" @click="clearFilters">{{ t('重置筛选') }}</button>
            </div>
          </template>
          <div v-if="remaining" class="catalog-more">
            <button class="pc-button pc-secondary" @click="visibleLimit += pageSize">
              {{ t('显示更多') }} <ChevronDown :size="14" /></button
            ><span>{{ t('已显示') }} {{ visiblePlugins.length }} / {{ view === 'plugins' && usingDefaultCatalog ? catalogObjectPlugins.length : resultCount }}</span>
          </div>
        </template>

        <PluginCatalogBrowser
          v-if="view === 'plugins' && communityAvailable && pluginSource !== 'bundled'"
          embedded
          :external-query="query"
        />

        <template v-if="view === 'installed'">
          <p v-if="visiblePlugins.length" class="installed-note">
            {{ t('工作区插件与共享设置跟随工作区；全局插件、个人启用和代码授权保存在此设备，跨工作区生效。卸载后保留已有内容。') }}
          </p>
          <div v-if="store.canManagePlugins && store.workspace" class="workspace-plugin-policy">
            <label>
              <span>{{ t('本工作区对个人代码插件的策略') }}</span>
              <select
                :value="store.personalCodePluginPolicy"
                :disabled="busy"
                :aria-label="t('本工作区对个人代码插件的策略')"
                @change="updatePersonalPolicy(($event.target as HTMLSelectElement).value as WorkspacePersonalPluginPolicy)"
              >
                <option value="allow">{{ t('允许运行（遵循个人授权）') }}</option>
                <option value="read-only">{{ t('仅允许只读访问（禁止写入）') }}</option>
                <option value="block">{{ t('禁止个人代码插件访问本工作区') }}</option>
              </select>
            </label>
          </div>
          <PluginRuntimePanel v-if="store.pluginRuntime.length" />
          <PluginConnections v-if="store.pluginConnectionStorageLabel" />
          <PluginAutomations v-if="automationsAvailable" />
        </template>
      </section>

      <footer v-if="view !== 'developer' && view !== 'customize'" class="center-footer">
        <span v-if="communityAvailable">{{ t('社区目录已接入 · 版本由工作区管理员选择') }}</span>
        <button
          v-if="!isDeveloperMode"
          type="button"
          class="dev-optin-link"
          @click="enableDeveloperArea"
        >
          <Code2 :size="13" aria-hidden="true" />{{ t('开启开发者模式以导入或开发插件') }}
        </button>
        <button
          v-if="pluginObjectTypes.length"
          :disabled="!store.workspace || store.workspace.readOnly || !store.capabilities.features.objectReferences"
          @click="emit('createObject', pluginObjectTypes[0]!.type)"
        >
          <Plus :size="13" />{{ t('新建插件对象') }}
        </button>
      </footer>
      <PluginImportDialog
        v-if="importing"
        @close="importing = false"
        @installed="chooseView('installed')"
        @feedback="(message, failure) => { status = message; error = failure; }"
      />
      <PluginTrustDialog
        v-if="pendingTrustInstallation && !pendingTrustInstallation.authorized"
        :manifest="pendingTrustInstallation.manifest"
        :scope="pendingTrustInstallation.scope"
        :can-authorize-all-workspaces="
          pendingTrustInstallation.scope === 'user' &&
          !pendingTrustInstallation.globallyAuthorized &&
          store.canManagePlugins
        "
        :busy="busy"
        @close="pendingTrustId = ''"
        @confirm="(options) => authorizeById(pendingTrustInstallation!.manifest.id, true, options)"
      />
    </div>
  </div>
</template>
