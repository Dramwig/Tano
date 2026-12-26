<script setup lang="ts">
import { vUiNode } from '@tano.page/workbench/ui-tree/vue';
import './plugin-center.css';
import { recordHelpCompleted } from '@tano.page/workbench/help/help-checklist';
import { usePluginActions, matchesPlugin } from '../../use-plugin-actions';
import LoadingSkeleton from '@tano.page/workbench/components/LoadingSkeleton.vue';
import { retiredSystemPlugin, type MarketplaceBreadcrumbPage, type MarketplaceSection } from '@tano.page/workbench/plugins/workspace-plugins';
import { t, uiLocale } from '@tano.page/workbench/i18n';
import { vEnterStagger } from '@tano.page/workbench/shell-workbench';
import { computed, inject, nextTick, onBeforeUnmount, onMounted, onScopeDispose, ref, shallowRef, useSlots, watch } from 'vue';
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
import { workbenchPrefsKey, workbenchShellKey } from '@tano.page/workbench/shell/workbench-context';
import PluginRuntimePanel from '../PluginRuntimePanel.vue';
import PluginTrustDialog from '../PluginTrustDialog.vue';
import { useDistroPluginCatalog } from '../../catalog/distro-catalog';
import CatalogSourcesDialog from '../../catalog/CatalogSourcesDialog.vue';
import { buildMarketplaceItems, matchesMarketplaceItem, sortMarketplaceItems, type MarketplaceItem, type MarketplaceSort } from '../../catalog/marketplace-items';
import PluginConnections from '../PluginConnections.vue';
import PluginAutomations from '../PluginAutomations.vue';
import PluginImportDialog from './PluginImportDialog.vue';
import PluginDeveloperArea from './PluginDeveloperArea.vue';
import MarketplaceFeaturedSection from './MarketplaceFeaturedSection.vue';
import { useWorkbenchContributions } from '@tano.page/workbench/protocol-registry';

import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';

import PluginListItem from './PluginListItem.vue';
import { listDistroBuiltinSandboxModules } from '@tano.page/workbench/kernel-host';
import {
  isUserFacingInstalledPlugin,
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
const shell = inject(workbenchShellKey, null);
const runtime = useWorkbenchRuntime();
const { manifest, env, bundled } = useDistroPluginCatalog();
const bundledEntries = computed(() => props.catalog === bundledPluginCatalog ? bundled.value : props.catalog);
const store = useWorkspaceStore();
const contributions = useWorkbenchContributions();
const templatesService = computed(() => contributions.service('templates'));
const templatesAvailable = computed(() => Boolean(templatesService.value));
const { error, status, pending, pendingTrustId, busy, change, authorizeById, installFromCatalog } = usePluginActions(
  undefined,
  () => bundledEntries.value,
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
const sourcesDialog = ref(false);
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
const pluginSource = ref('all');
const tagFilter = ref('all');
const sortOrder = ref<MarketplaceSort>('recommended');
const loadingSources = ref<string[]>([]);
const enabledSources = computed(() => store.catalogSources.filter(source => source.enabled));
const catalogErrors = computed(() => store.loadedPluginCatalogs.filter(source => source.error));
const catalogRequests = new Map<string, AbortController>();
onScopeDispose(() => {
  for (const controller of catalogRequests.values()) controller.abort();
  catalogRequests.clear();
});
async function refreshSource(sourceId: string) {
  if (catalogRequests.has(sourceId)) return;
  const controller = new AbortController();
  catalogRequests.set(sourceId, controller);
  loadingSources.value = [...catalogRequests.keys()];
  try {
    await store.loadPluginCatalogSource(sourceId, controller.signal);
  } catch (cause) {
    if (!controller.signal.aborted) error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (catalogRequests.get(sourceId) === controller) {
      catalogRequests.delete(sourceId);
      loadingSources.value = [...catalogRequests.keys()];
    }
  }
}
watch([view, enabledSources], ([section, sources]) => {
  const enabled = new Set(sources.map(source => source.id));
  if (!enabled.has(pluginSource.value) && !['all', 'bundled'].includes(pluginSource.value)) pluginSource.value = 'all';
  for (const [id, controller] of catalogRequests) {
    if (enabled.has(id)) continue;
    controller.abort();
    catalogRequests.delete(id);
  }
  loadingSources.value = [...catalogRequests.keys()];
  if (section === 'plugins') {
    const loaded = new Set(store.loadedPluginCatalogs.map(result => result.source.id));
    for (const source of sources) if (!loaded.has(source.id)) void refreshSource(source.id);
  }
}, { immediate: true });
const installedFilter = ref('all');
const importing = ref(false);
const selectedTemplateId = ref<string>();
const templateLibraryRef = ref<{ resetToBrowse?: () => void }>();
const templateSubPages = shallowRef<MarketplaceBreadcrumbPage[]>([]);

const pageSize = 24;
const visibleLimit = ref(pageSize);
const marketplace = computed(() =>
  buildMarketplaceItems(bundledEntries.value, store.loadedPluginCatalogs, store.installedPlugins, store.pluginHostEnvironment),
);
const sourceItems = computed(() => marketplace.value.filter(item =>
  pluginSource.value === 'all' || pluginSource.value === (item.remote?.source.id ?? 'bundled'),
));
const categories = computed(() => {
  const groups = new Map<string, { id: string; label: string; count: number }>();
  const loaded = store.loadedPluginCatalogs.filter(item => pluginSource.value === 'all' || pluginSource.value === item.source.id);
  for (const entry of loaded) {
    for (const category of entry.catalog?.categories ?? []) groups.set(category.id, { ...category, count: 0 });
  }
  for (const { category } of sourceItems.value) {
    const group = groups.get(category.id);
    if (group) group.count++;
    else groups.set(category.id, { ...category, count: 1 });
  }
  return [...groups.values()];
});
const tags = computed(() => [...new Map(sourceItems.value.flatMap(item => item.tags.map(tag => [tag.id, tag]))).values()]);
watch(categories, (values) => {
  if (category.value !== 'all' && !values.some(value => value.id === category.value)) category.value = 'all';
});
watch(tags, (values) => {
  if (tagFilter.value !== 'all' && !values.some(value => value.id === tagFilter.value)) tagFilter.value = 'all';
});
const marketResults = computed(() => sortMarketplaceItems(sourceItems.value.filter(item =>
  (category.value === 'all' || item.category.id === category.value) &&
  (tagFilter.value === 'all' || item.tags.some(tag => tag.id === tagFilter.value)) &&
  matchesMarketplaceItem(item, query.value),
), sortOrder.value, uiLocale.value));
watch(pluginSource, () => { category.value = 'all'; tagFilter.value = 'all'; });
function openMarketplaceItem(item: MarketplaceItem) {
  if (item.remote) void store.openPluginDetail(item.manifest.id, { sourceId: item.remote.source.id });
  else showDetails(item.manifest);
}
const installedById = computed(
  () => new Map(store.installedPlugins.map((item) => [item.manifest.id, item])),
);
const featuredInstalledById = computed(
  () =>
    new Map(
      store.installedPlugins
        .filter((item) => !item.factory || item.enabled)
        .map((item) => [item.manifest.id, item]),
    ),
);
const factoryCatalogIds = computed(
  () =>
    new Set(
      bundledEntries.value
        .filter((entry) => entry.factorySandboxed)
        .map((entry) => entry.manifest.id),
    ),
);
const feedbackError = computed(() => error.value || store.pluginError);

const matches = (plugin: PluginManifest) => matchesPlugin(plugin, query.value);
const builtinPlugins = computed(() => listDistroBuiltinSandboxModules(manifest.value, env).flatMap(entry => {
  const plugin = entry.sandboxLoader?.pluginManifest;
  return plugin ? [plugin] : [];
}));
const userPlugins = computed(() => store.installedPlugins.filter(
  (item) => isUserFacingInstalledPlugin(item, manifest.value),
));
const userPluginRuntime = computed(() => {
  const ids = new Set(userPlugins.value.map(item => item.manifest.id));
  return store.pluginRuntime.filter(item => ids.has(item.id));
});
const catalog = computed(() =>
  bundledEntries.value
    .filter((entry) => !retiredSystemPlugin(entry.manifest.id))
    .filter(
      (entry) =>
        (category.value === 'all' || entry.category.id === category.value) &&
        matches(entry.manifest),
    )
    .map((entry) => entry.manifest),
);
const installed = computed(() =>
  userPlugins.value.filter(
    (item) =>
      matches(item.manifest) &&
      (installedFilter.value === 'all' || item.enabled === (installedFilter.value === 'enabled')),
  ),
);
const resultCount = computed(() => view.value === 'plugins' ? marketResults.value.length : installed.value.length);
const visibleMarketItems = computed(() => marketResults.value.slice(0, visibleLimit.value));
const visiblePlugins = computed(() => installed.value.slice(0, visibleLimit.value));
const shownCount = computed(() => view.value === 'plugins' ? visibleMarketItems.value.length : visiblePlugins.value.length);
const remaining = computed(() => Math.max(0, resultCount.value - visibleLimit.value));
const resultsTitle = computed(() =>
  query.value.trim()
    ? t('搜索结果')
    : view.value === 'installed'
      ? t('我的插件')
      : (categories.value.find((item) => item.id === category.value)?.label ?? t('可安装插件')),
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

watch([view, query, category, pluginSource, tagFilter, sortOrder, installedFilter, () => props.catalog], () => {
  visibleLimit.value = pageSize;
});
watch(isDeveloperMode, (enabled) => {
  if (!enabled) {
    developerOpened.value = false;
    if (view.value === 'developer') view.value = 'featured';
  }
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
  tagFilter.value = 'all';
  sortOrder.value = 'recommended';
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
  tagFilter.value = 'all';
  sortOrder.value = 'recommended';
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
                data-view-search-input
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
              {{ t('已安装') }} <span class="nav-count">{{ userPlugins.length }}</span>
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
            <label v-if="view === 'plugins' && enabledSources.length" class="catalog-filter">
              <select v-model="pluginSource" :aria-label="t('插件来源')">
                <option value="all">{{ t('全部来源') }}</option>
                <option value="bundled">{{ t('官方插件') }}</option>
                <option v-for="source in enabledSources" :key="source.id" :value="source.id">
                  {{ source.kind === 'official' ? t(source.label) : source.label }}
                </option>
              </select>
              <ChevronDown :size="13" aria-hidden="true" />
            </label>
            <label v-if="view === 'plugins'" class="catalog-filter">
              <select v-model="category" :aria-label="t('插件分类')">
                <option value="all">{{ t('全部分类') }}</option>
                <option v-for="group in categories" :key="group.id" :value="group.id">
                  {{ t(group.label) }} · {{ group.count }}
                </option>
              </select>
              <ChevronDown :size="13" aria-hidden="true" />
            </label>
            <label v-if="view === 'plugins' && tags.length" class="catalog-filter">
              <select v-model="tagFilter" :aria-label="t('插件标签')">
                <option value="all">{{ t('全部标签') }}</option>
                <option v-for="tag in tags" :key="tag.id" :value="tag.id">{{ tag.label }}</option>
              </select>
              <ChevronDown :size="13" aria-hidden="true" />
            </label>
            <label v-if="view === 'plugins'" class="catalog-filter">
              <select v-model="sortOrder" :aria-label="t('排序')">
                <option value="recommended">{{ t('推荐') }}</option>
                <option value="recent">{{ t('最近更新') }}</option>
                <option value="name">{{ t('名称') }}</option>
              </select>
              <ChevronDown :size="13" aria-hidden="true" />
            </label>
            <button v-if="view === 'plugins'" type="button" class="pc-button pc-secondary"
              @click="sourcesDialog = true">{{ t('目录源') }}</button>
            <label v-if="view === 'installed'" class="catalog-filter">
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
        :installed-by-id="featuredInstalledById"
        :busy="busy"
        :can-manage-plugins="store.canManagePlugins"
        :factory-ids="factoryCatalogIds"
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
        v-ui-node="{
          id: 'market:results', parent: 'tab:view:plugins', kind: 'section',
          label: view === 'plugins' ? t('可安装插件') : t('已安装插件'),
          ariaFallback: { lazy: true, maxControls: visibleLimit * 3 }, defaultAction: false,
        }"
        class="catalog-results"
        :aria-label="view === 'plugins' ? t('可安装插件') : t('已安装插件')"
      >
        <p v-for="result in view === 'plugins' ? catalogErrors : []" :key="result.source.id"
          class="pc-feedback error" role="status">
          {{ result.source.kind === 'official' ? t(result.source.label) : result.source.label }} · {{ result.error }}
          <button type="button" class="pc-button pc-secondary" :disabled="loadingSources.includes(result.source.id)"
            @click="refreshSource(result.source.id)">{{ t('重试') }}</button>
        </p>
        <div class="catalog-heading">
          <h2>{{ resultsTitle }}</h2>
          <span class="result-count" role="status" :aria-label="t('{0} 款插件', [resultCount])">{{ resultCount }}</span>
        </div>
        <div v-if="view === 'plugins' && visibleMarketItems.length" class="plugin-list">
          <PluginListItem
            v-for="item in visibleMarketItems" :key="item.key"
            :plugin="item.manifest" :catalog-id="item.remote ? undefined : item.manifest.id" :installed="!!item.installed" :enabled="item.enabled" :scope="item.installed?.scope"
            :source="item.remote ? (item.remote.source.kind === 'official' ? t(item.remote.source.label) : item.remote.source.label) : t('官方')"
            :icon-url="item.icon" :icon-dark-url="item.iconDark" :icon-background="item.iconBackground"
            :compatible="item.compatible" :withdrawn="item.withdrawn" :update-version="item.updateAvailable"
            :busy="busy || (!item.remote && !item.factory && !store.canManagePlugins)"
            :pending="pending === item.manifest.id"
            :remote="!!item.remote"
            @details="openMarketplaceItem(item)"
            @install="item.remote ? openMarketplaceItem(item) : installFromCatalog(item.manifest)"
          />
        </div>
        <div v-else-if="view === 'installed' && visiblePlugins.length" class="plugin-list">
          <PluginListItem
            v-for="item in visiblePlugins" :key="item.manifest.id" :plugin="item.manifest"
            installed :enabled="item.enabled" :scope="item.scope" show-state
            @details="showDetails(item.manifest)"
          />
        </div>
        <div v-else-if="view === 'installed' && !userPlugins.length" class="pc-empty">
          <Package :size="28" :stroke-width="1.4" />
          <h3>{{ t('还没有安装插件') }}</h3>
          <p>{{ t('去发现适合你的插件，扩展你的工作台能力。') }}</p>
          <button class="pc-button pc-secondary" @click="browse">{{ t('浏览插件') }}</button>
        </div>
        <LoadingSkeleton v-else-if="view === 'plugins' && loadingSources.length" :rows="3" />
        <div v-else class="pc-empty">
          <Search :size="28" :stroke-width="1.4" />
          <h3>{{ t('没有找到匹配的插件') }}</h3>
          <p>{{ t('试试其他关键词，或调整筛选条件。') }}</p>
          <button class="pc-button pc-secondary" @click="clearFilters">{{ t('重置筛选') }}</button>
        </div>
        <div v-if="remaining" class="catalog-more">
          <button class="pc-button pc-secondary" @click="visibleLimit += pageSize">
            {{ t('显示更多') }} <ChevronDown :size="14" />
          </button>
          <span>{{ t('已显示') }} {{ shownCount }} / {{ resultCount }}</span>
        </div>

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
          <details v-if="builtinPlugins.length" class="builtin-distro-section">
            <summary>{{ t('内置系统组件') }} ({{ builtinPlugins.length }})</summary>
            <div class="plugin-list">
              <PluginListItem
                v-for="plugin in builtinPlugins"
                :key="plugin.id"
                :plugin="plugin"
                :installed="true"
                :enabled="installedById.get(plugin.id)?.enabled"
                factory-toggle
                :toggle-disabled="!store.workspace"
                :busy="busy"
                :pending="pending === plugin.id"
                @details="showDetails(plugin)"
                @toggle="(enabled) => change({ id: plugin.id, enabled })"
              />
            </div>
          </details>
          <p class="installed-note">
            {{ t('导入来源和日历同步策略等子模块可在设置中管理。') }}
            <button v-if="shell?.openSettings" type="button" class="pc-button pc-secondary" @click="shell.openSettings('modules.manage')">
              {{ t('功能模块') }}
            </button>
          </p>
          <PluginRuntimePanel v-if="userPluginRuntime.length" :plugins="userPluginRuntime" />
          <PluginConnections v-if="store.pluginConnectionStorageLabel" />
          <PluginAutomations v-if="automationsAvailable" />
        </template>
      </section>

      <footer v-if="view !== 'developer' && view !== 'customize'" class="center-footer">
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
      <CatalogSourcesDialog v-if="sourcesDialog" :loading="loadingSources"
        @close="sourcesDialog = false" @refresh="refreshSource" />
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
