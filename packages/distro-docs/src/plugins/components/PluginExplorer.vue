<script setup lang="ts">
import { computed, inject, ref, defineAsyncComponent, onMounted, onBeforeUnmount } from 'vue';
import {
  Settings,
  MoreHorizontal,
  Download,
  LoaderCircle,
  Search,
  ChevronRight,
  Upload,
  Puzzle,
  Power,
  Trash2,
  Info,
  ArrowRight,
} from 'lucide-vue-next';
import { t } from '@tano.page/workbench/i18n/i18n';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { bundledPluginCatalog } from '@tano.page/workbench/plugins/catalog/plugin-catalog';
import { retiredSystemPlugin } from '@tano.page/workbench/plugins/workspace-plugins';
import { matchesPlugin, usePluginActions } from '../use-plugin-actions';
import PluginIcon from './PluginIcon.vue';
import PluginTrustDialog from './PluginTrustDialog.vue';
import { workbenchPrefsKey } from '@tano.page/workbench/shell/workbench-context';
import { vScrollFade } from '@tano.page/workbench/shell/layout/scroll-fade';
import { useWindowContext } from '@tano.page/workbench/windows/context';
const { window } = useWindowContext();
const root = ref<HTMLElement>();
function dismissMenus(event: Event) {
  for (const details of root.value?.querySelectorAll<HTMLDetailsElement>('details[open]') ?? []) {
    if (event.type === 'keydown' && (event as KeyboardEvent).key !== 'Escape') return;
    if (event.type !== 'keydown' && details.contains(event.target as Node)) continue;
    details.open = false;
    if (event.type === 'keydown') details.querySelector('summary')?.focus();
  }
}
function toggleMenu(event: Event) {
  const current = event.target as HTMLDetailsElement;
  if (current.open)
    for (const details of root.value?.querySelectorAll<HTMLDetailsElement>('details[open]') ?? [])
      if (details !== current) details.open = false;
}
onMounted(() => {
  window.addEventListener('pointerdown', dismissMenus);
  window.addEventListener('keydown', dismissMenus);
});
onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', dismissMenus);
  window.removeEventListener('keydown', dismissMenus);
});
const PluginImportDialog = defineAsyncComponent(() => import('./center/PluginImportDialog.vue'));
const props = withDefaults(defineProps<{ developerMode?: boolean }>(), { developerMode: undefined });
const workbench = inject(workbenchPrefsKey, null);
const isDeveloperMode = computed(() => props.developerMode ?? Boolean(workbench?.developerMode));
const store = useWorkspaceStore();
const query = ref(''),
  importing = ref(false);
const installedOpen = ref(true),
  recommendedOpen = ref(!store.installedPlugins.length);
const { error, status, pending, pendingTrustId, busy, change, authorizeById, installFromCatalog } = usePluginActions();
const pendingTrustInstallation = computed(() =>
  pendingTrustId.value
    ? store.installedPlugins.find((item) => item.manifest.id === pendingTrustId.value)
    : undefined,
);
const installed = computed(() =>
  store.installedPlugins.filter((item) => matchesPlugin(item.manifest, query.value)),
);
const recommended = computed(() =>
  bundledPluginCatalog.filter(
    (item) =>
      !retiredSystemPlugin(item.manifest.id) &&
      !store.installedPlugins.some((local) => local.manifest.id === item.manifest.id) &&
      matchesPlugin(item.manifest, query.value),
  ),
);
/** Highlights the row whose detail page is the active tab, like a file in the tree. */
const activePluginId = computed(() => {
  const id = store.activeId ?? '';
  return id.startsWith('plugin:') && store.tabs.find((tab) => tab.id === id)?.pluginDetail ? id.slice(7) : '';
});
function closeMenu(event: Event) {
  (event.currentTarget as HTMLElement).closest('details')?.removeAttribute('open');
}
function openImport() {
  importing.value = true;
}
</script>
<template>
  <div ref="root" class="plugin-explorer" role="region" :aria-label="t('插件')">
    <header class="pe-header">
      <label class="outline-search pe-search"
        ><Search :size="14" aria-hidden="true" /><input
          v-model="query"
          type="search"
          :placeholder="t('搜索插件')"
          :aria-label="t('搜索插件')"
          @keydown.esc="query = ''"
      /></label>
      <button
        type="button"
        class="icon-button"
        :aria-label="t('打开市场')"
        :data-tooltip="t('打开市场')"
        @click="store.openPluginsTab({ section: 'featured' })"
      >
        <Puzzle :size="15" />
      </button>
      <details @toggle="toggleMenu">
        <summary class="icon-button" :aria-label="t('更多操作')" :data-tooltip="t('更多操作')">
          <MoreHorizontal :size="16" />
        </summary>
        <div class="dropdown compact-action-menu actions-menu" data-surface-role="popover" @click="closeMenu">
          <button v-if="isDeveloperMode" @click="openImport"><Upload :size="14" />{{ t('导入插件…') }}</button
          ><button @click="store.openPluginsTab({ section: 'featured' })">
            <Puzzle :size="14" />{{ t('打开市场…') }}
          </button>
        </div>
      </details>
    </header>
    <div v-scroll-fade class="pe-scroll">
    <p v-if="error || store.pluginError" class="pe-feedback error" role="alert">{{ error || store.pluginError }}</p>
    <p v-if="status" class="pe-feedback" role="status">{{ status }}</p>
    <p v-if="query && !installed.length && !recommended.length" class="pe-empty">
      <Search :size="18" :stroke-width="1.6" aria-hidden="true" />{{ t('没有找到匹配的插件') }}
    </p>
    <template v-else>
      <button
        type="button"
        class="group"
        :aria-expanded="installedOpen || !!query"
        @click="installedOpen = !installedOpen"
      >
        <ChevronRight :size="12" :class="{ expanded: installedOpen || !!query }" />{{ t('已安装') }}
        <span class="group-count">{{ installed.length }}</span>
      </button>
      <section v-if="installedOpen || query" class="pe-list">
        <div
          v-for="item in installed"
          :key="item.manifest.id"
          class="row"
          :class="{ disabled: !item.enabled, active: activePluginId === item.manifest.id }"
        >
          <button
            type="button"
            class="main"
            :aria-current="activePluginId === item.manifest.id ? 'page' : undefined"
            @click="store.openPluginDetail(item.manifest.id)"
          >
            <PluginIcon :id="item.manifest.id" /><span class="copy"
              ><strong
                ><span class="name">{{ item.manifest.name }}</span>
                <small v-if="item.scope === 'user'">{{ t('全局') }}</small>
                <small v-if="!item.enabled">{{ t('已停用') }}</small></strong
              ><span class="description">{{ item.manifest.description }}</span></span
            >
          </button>
          <details class="row-menu" @toggle="toggleMenu">
            <summary class="icon-button" :aria-label="t('管理插件')" :data-tooltip="t('管理插件')">
              <Settings :size="15" />
            </summary>
            <div class="dropdown compact-action-menu actions-menu" data-surface-role="popover" @click="closeMenu">
              <button
                :disabled="busy || item.rule?.mode === 'required' || item.rule?.mode === 'disabled'"
                @click="change({ id: item.manifest.id, enabled: !item.enabled })"
              >
                <Power :size="14" />{{ item.enabled ? t('停用插件') : t('启用插件') }}</button
              ><button
                v-if="!item.system"
                :disabled="busy || (item.scope !== 'user' && !store.canManagePlugins)"
                @click="change({ uninstall: item.manifest.id })"
              >
                <Trash2 :size="14" />{{ t('卸载插件') }}</button
              ><button @click="store.openPluginDetail(item.manifest.id)">
                <Info :size="14" />{{ t('查看详情') }}
              </button>
            </div>
          </details>
        </div>
      </section>
      <button
        v-if="recommended.length || !query"
        type="button"
        class="group"
        :aria-expanded="recommendedOpen || !!query"
        @click="recommendedOpen = !recommendedOpen"
      >
        <ChevronRight :size="12" :class="{ expanded: recommendedOpen || !!query }" />{{ t('推荐') }}
        <span class="group-count">{{ recommended.length }}</span>
      </button>
      <section v-if="recommendedOpen || query" class="pe-list">
        <div
          v-for="item in recommended"
          :key="item.manifest.id"
          class="row"
          :class="{ active: activePluginId === item.manifest.id }"
        >
          <button
            type="button"
            class="main"
            :aria-current="activePluginId === item.manifest.id ? 'page' : undefined"
            @click="store.openPluginDetail(item.manifest.id)"
          >
            <PluginIcon :id="item.manifest.id" /><span class="copy"
              ><strong><span class="name">{{ item.manifest.name }}</span></strong
              ><span class="description">{{ item.manifest.description }}</span></span
            ></button
          ><button
            type="button"
            class="icon-button install-action"
            :class="{ pending: pending === item.manifest.id }"
            :aria-label="pending === item.manifest.id ? t('正在安装…') : t('安装')"
            :data-tooltip="pending === item.manifest.id ? t('正在安装…') : t('安装')"
            :disabled="busy || !store.canManagePlugins"
            @click="installFromCatalog(item.manifest)"
          >
            <LoaderCircle
              v-if="pending === item.manifest.id"
              class="install-spinner"
              :size="15"
              aria-hidden="true"
            />
            <Download v-else :size="15" aria-hidden="true" />
          </button>
        </div>
        <p v-if="!recommended.length && !query" class="pe-note">{{ t('已安装全部推荐插件') }}</p>
      </section>
      <button
        v-if="!query"
        type="button"
        class="pe-browse"
        @click="store.openPluginsTab({ section: 'plugins' })"
      >
        <span>{{ t('浏览全部插件') }}</span><ArrowRight :size="13" aria-hidden="true" />
      </button>
    </template>
    </div>
    <PluginImportDialog
      v-if="importing"
      @close="importing = false"
      @feedback="
        (message, failure) => {
          status = message;
          error = failure;
        }
      "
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
</template>
<style scoped>
.plugin-explorer {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  padding: 4px 8px 0;
}
.pe-header {
  position: relative;
  z-index: 2;
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 2px;
  margin-bottom: 6px;
}
.pe-scroll {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  margin: 0 -8px;
  padding: 0 8px 16px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: none;
}
.pe-scroll::-webkit-scrollbar {
  display: none;
}
.pe-search {
  flex: 1;
  min-width: 0;
  height: 30px;
  margin: 0 4px 0 0;
  padding: 0 9px;
  border-radius: 8px;
  background: var(--paper);
  transition:
    border-color var(--motion-quick) var(--ease-standard),
    box-shadow var(--motion-base) var(--ease-standard);
}
.pe-search:hover {
  border-color: var(--control-border);
}
.pe-search:focus-within {
  border-color: var(--control-border);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--text) 6%, transparent);
  color: var(--text-secondary);
}
.pe-search input::-webkit-search-cancel-button {
  display: none;
}
.pe-header .icon-button {
  flex: none;
}
.pe-feedback {
  margin: 4px 4px 8px;
  padding: 7px 10px;
  border-radius: 8px;
  background: var(--surface);
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.pe-feedback.error {
  background: var(--danger-bg);
  color: var(--danger);
}
.pe-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 36px 12px;
  color: var(--muted);
  font-size: 12px;
  text-align: center;
}
button {
  color: var(--text);
}
.group {
  display: flex;
  align-items: center;
  width: 100%;
  gap: 6px;
  min-height: 28px;
  margin-top: 6px;
  padding: 0 6px;
  border-radius: 6px;
  color: var(--muted);
  font-size: 11.5px;
  font-weight: 600;
  text-align: left;
}
.group:hover {
  color: var(--text);
  background: var(--hover);
}
.group > svg {
  flex: none;
  transition: transform var(--motion-quick) var(--ease-standard);
}
.group > svg.expanded {
  transform: rotate(90deg);
}
.group-count {
  margin-left: auto;
  min-width: 18px;
  padding: 0 5px;
  border-radius: 999px;
  color: var(--muted);
  font-size: 11px;
  font-weight: 400;
  line-height: 17px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.pe-list {
  display: grid;
  gap: 1px;
  padding: 2px 0 4px;
}
.row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 2px;
  min-height: 52px;
  padding: 0 4px 0 0;
  border-radius: 8px;
  transition: background var(--motion-quick) var(--ease-standard);
}
.row:hover,
.row:focus-within {
  background: var(--hover);
}
.row.active {
  background: var(--selected);
}
.main {
  display: flex;
  align-items: center;
  flex: 1;
  gap: 10px;
  min-width: 0;
  align-self: stretch;
  padding: 7px 4px 7px 8px;
  border-radius: 8px;
  text-align: left;
}
.main:focus-visible {
  outline-offset: -2px;
}
.main :deep(.plugin-icon) {
  flex-shrink: 0;
  width: 30px;
  height: 30px;
  transition: opacity var(--motion-quick) var(--ease-standard), filter var(--motion-quick) var(--ease-standard);
}
.copy {
  display: grid;
  gap: 1px;
  min-width: 0;
}
strong {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  font-size: 13px;
  font-weight: 500;
  line-height: 18px;
}
.name,
.description {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.name {
  min-width: 0;
}
.description {
  display: block;
  color: var(--muted);
  font-size: 11.5px;
  line-height: 16px;
}
small {
  flex: none;
  padding: 0 5px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--text) 6%, transparent);
  color: var(--muted);
  font-size: 10.5px;
  font-weight: 400;
  line-height: 16px;
}
.disabled .main :deep(.plugin-icon) {
  opacity: 0.45;
  filter: grayscale(1);
}
.disabled .name {
  color: var(--text-secondary);
}
.row .icon-button {
  width: 26px;
  height: 26px;
  color: var(--muted);
}
.row .icon-button:hover:not(:disabled) {
  color: var(--text);
  background: color-mix(in srgb, var(--text) 7%, transparent);
}
/* Management is secondary: reveal it with the row on pointer devices, keep it for keyboard focus. */
@media (hover: hover) {
  .row-menu:not([open]) > summary {
    opacity: 0;
  }
  .row:hover .row-menu > summary,
  .row:focus-within .row-menu > summary,
  .row.active .row-menu > summary {
    opacity: 1;
  }
}
.install-action {
  flex-shrink: 0;
}
.install-action.pending {
  opacity: 1;
}
.install-spinner {
  animation: install-spin 1s linear infinite;
}
@keyframes install-spin {
  to {
    transform: rotate(360deg);
  }
}
.pe-note {
  margin: 4px 8px;
  color: var(--muted);
  font-size: 11.5px;
}
.pe-browse {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin-top: 10px;
  padding: 7px 8px;
  border-radius: 8px;
  color: var(--muted);
  font-size: 12px;
  text-align: left;
}
.pe-browse svg {
  transition: transform var(--motion-base) var(--ease-standard);
}
.pe-browse:hover {
  color: var(--text);
  background: var(--hover);
}
.pe-browse:hover svg {
  transform: translateX(2px);
}
details {
  position: relative;
}
/* Floating menus must escape the shared accordion disclosure's clipping. */
.plugin-explorer details::details-content {
  block-size: auto;
  opacity: 1;
  overflow: visible;
  transition: none;
}
summary {
  cursor: pointer;
  list-style: none;
}
summary::-webkit-details-marker {
  display: none;
}
details[open] {
  z-index: 5;
}
.actions-menu {
  right: 0;
  top: calc(100% + 4px);
}
@media (prefers-reduced-motion: reduce) {
  .install-spinner {
    animation: none;
  }
}
</style>
