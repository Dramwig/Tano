<script setup lang="ts">
import { computed, inject, nextTick, ref, defineAsyncComponent, onMounted, onBeforeUnmount } from 'vue';
import {
  Settings,
  MoreHorizontal,
  Download,
  Search,
  ChevronRight,
  Upload,
  Puzzle,
  Power,
  Trash2,
  Info,
  ArrowRight,
} from 'lucide-vue-next';
import { t } from '@tano.page/workbench/i18n';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { isUserFacingInstalledPlugin, type PluginCatalogEntry } from '@tano.page/workbench/plugins/catalog/plugin-catalog';
import { distroEntryExposure, findDistroSandboxModule } from '@tano.page/workbench/kernel-host';
import { retiredSystemPlugin, type InstalledObjectPlugin } from '@tano.page/workbench/plugins/workspace-plugins';
import { useDistroPluginCatalog } from '../catalog/distro-catalog';
import { matchesPlugin, usePluginActions } from '../use-plugin-actions';
import PluginIcon from './PluginIcon.vue';
import PluginTrustDialog from './PluginTrustDialog.vue';
import { workbenchPrefsKey } from '@tano.page/workbench/shell/workbench-context';
import { vScrollFade } from '@tano.page/workbench/shell-workbench';
import { useWindowContext } from '@tano.page/workbench/windows/context';
const { window, document } = useWindowContext();
const root = ref<HTMLElement>();
const contextMenuEl = ref<HTMLElement>();

type ContextMenuTarget =
  | { kind: 'installed'; item: InstalledObjectPlugin }
  | { kind: 'builtin'; item: InstalledObjectPlugin }
  | { kind: 'recommended'; item: PluginCatalogEntry };

interface PluginContextMenuState {
  target: ContextMenuTarget;
  x: number;
  y: number;
  trigger?: HTMLElement | null;
}

const contextMenu = ref<PluginContextMenuState | null>(null);

function closeContextMenu(restoreFocus = false) {
  const trigger = contextMenu.value?.trigger;
  contextMenu.value = null;
  if (restoreFocus) trigger?.focus();
}

async function openContextMenu(target: ContextMenuTarget, event: MouseEvent | KeyboardEvent) {
  for (const details of root.value?.querySelectorAll<HTMLDetailsElement>('details[open]') ?? []) {
    details.open = false;
  }
  const trigger = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
  let x = 8;
  let y = 8;
  if ('clientX' in event && (event.clientX || event.clientY)) {
    x = event.clientX;
    y = event.clientY;
  } else if (trigger) {
    const rect = trigger.getBoundingClientRect();
    x = rect.left + Math.min(24, rect.width / 2);
    y = rect.bottom;
  }
  contextMenu.value = { target, x, y, trigger };
  await nextTick();
  const menu = contextMenuEl.value;
  if (!menu || !contextMenu.value) return;
  contextMenu.value = {
    ...contextMenu.value,
    x: Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8)),
    y: Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8)),
  };
  menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
}

function contextMenuKeydown(event: KeyboardEvent) {
  if (event.isComposing) return;
  if (event.key === 'Escape' || event.key === 'Tab') {
    event.preventDefault();
    closeContextMenu(true);
    return;
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const buttons = [
    ...(contextMenuEl.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []),
  ];
  if (!buttons.length) return;
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? buttons.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
  buttons[next]?.focus();
}

function dismissMenus(event: Event) {
  for (const details of root.value?.querySelectorAll<HTMLDetailsElement>('details[open]') ?? []) {
    if (event.type === 'keydown' && (event as KeyboardEvent).key !== 'Escape') continue;
    if (event.type !== 'keydown' && details.contains(event.target as Node)) continue;
    details.open = false;
    if (event.type === 'keydown') details.querySelector('summary')?.focus();
  }
  if (!contextMenu.value) return;
  if (event.type === 'keydown') {
    if ((event as KeyboardEvent).key === 'Escape') closeContextMenu(true);
    return;
  }
  if (event.target instanceof Node && contextMenuEl.value?.contains(event.target)) return;
  closeContextMenu(false);
}
function dismissContextOnViewport() {
  if (contextMenu.value) closeContextMenu(false);
}
function toggleMenu(event: Event) {
  const current = event.target as HTMLDetailsElement;
  if (current.open) {
    closeContextMenu(false);
    for (const details of root.value?.querySelectorAll<HTMLDetailsElement>('details[open]') ?? [])
      if (details !== current) details.open = false;
  }
}
onMounted(() => {
  window.addEventListener('pointerdown', dismissMenus, true);
  window.addEventListener('keydown', dismissMenus);
  window.addEventListener('scroll', dismissContextOnViewport, true);
  window.addEventListener('resize', dismissContextOnViewport);
});
onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', dismissMenus, true);
  window.removeEventListener('keydown', dismissMenus);
  window.removeEventListener('scroll', dismissContextOnViewport, true);
  window.removeEventListener('resize', dismissContextOnViewport);
});
const PluginImportDialog = defineAsyncComponent(() => import('./center/PluginImportDialog.vue'));
const props = withDefaults(defineProps<{ developerMode?: boolean }>(), { developerMode: undefined });
const workbench = inject(workbenchPrefsKey, null);
const isDeveloperMode = computed(() => props.developerMode ?? Boolean(workbench?.developerMode));
const store = useWorkspaceStore();
const query = ref(''),
  importing = ref(false);
const { manifest, bundled } = useDistroPluginCatalog();
const userPlugins = computed(() => store.installedPlugins.filter(item => isUserFacingInstalledPlugin(item, manifest.value)));
const showBuiltins = ref(false);
const installedOpen = ref(true),
  recommendedOpen = ref(!userPlugins.value.length);
const { error, status, pending, pendingTrustId, busy, change, authorizeById, installFromCatalog } = usePluginActions(undefined, () => bundled.value);
const pendingTrustInstallation = computed(() =>
  pendingTrustId.value
    ? store.installedPlugins.find((item) => item.manifest.id === pendingTrustId.value)
    : undefined,
);
const installed = computed(() =>
  userPlugins.value.filter((item) => matchesPlugin(item.manifest, query.value)),
);
const builtin = computed(() => {
  if (!showBuiltins.value && !query.value.trim()) return [];
  return store.installedPlugins.filter(item => {
    if (!item.factory && !item.system) return false;
    const entry = findDistroSandboxModule(item.manifest.id, manifest.value);
    return entry && distroEntryExposure(entry) === 'builtin' && matchesPlugin(item.manifest, query.value);
  });
});
const recommended = computed(() =>
  bundled.value.filter(
    (item) =>
      !retiredSystemPlugin(item.manifest.id) &&
      !userPlugins.value.some((local) => local.manifest.id === item.manifest.id) &&
      matchesPlugin(item.manifest, query.value),
  ),
);
/** Highlights the row whose detail page is the active tab, like a file in the tree. */
const activePluginId = computed(() => {
  const id = store.activeId ?? '';
  return id.startsWith('plugin:') && store.tabs.find((tab) => tab.id === id)?.pluginDetail ? id.slice(7) : '';
});
const contextPluginId = computed(() => contextMenu.value?.target.item.manifest.id ?? '');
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
          <button type="button" :aria-pressed="showBuiltins" @click="showBuiltins = !showBuiltins">
            <Settings :size="14" />{{ t('显示内置系统组件') }}
          </button>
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
    <p v-if="query && !installed.length && !recommended.length && !builtin.length" class="pe-empty">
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
      </button>
      <section v-if="installedOpen || query" class="pe-list">
        <div
          v-for="item in installed"
          :key="item.manifest.id"
          class="row"
          :class="{
            disabled: !item.enabled,
            active: activePluginId === item.manifest.id,
            'context-open': contextPluginId === item.manifest.id,
          }"
        >
          <button
            type="button"
            class="main"
            :aria-current="activePluginId === item.manifest.id ? 'page' : undefined"
            @click="store.openPluginDetail(item.manifest.id)"
            @contextmenu.stop.prevent="openContextMenu({ kind: 'installed', item }, $event)"
            @keydown.shift.f10.prevent="openContextMenu({ kind: 'installed', item }, $event)"
          >
            <PluginIcon :id="item.manifest.id" :background="item.manifest.iconBackground" /><span class="copy"
              ><strong
                ><span class="name">{{ item.manifest.name }}</span>
                <small v-if="item.scope === 'user'">{{ t('全局') }}</small>
                <small v-if="!item.enabled">{{ t('已停用') }}</small></strong
              ><span class="description">{{ item.manifest.description }}</span></span
            >
          </button>
        </div>
      </section>
      <section v-if="builtin.length" class="pe-list" :aria-label="t('内置系统组件')">
        <span class="group">{{ t('内置系统组件') }}</span>
        <button
          v-for="item in builtin"
          :key="item.manifest.id"
          type="button"
          class="row main"
          :class="{
            disabled: !item.enabled,
            active: activePluginId === item.manifest.id,
            'context-open': contextPluginId === item.manifest.id,
          }"
          @click="store.openPluginDetail(item.manifest.id)"
          @contextmenu.stop.prevent="openContextMenu({ kind: 'builtin', item }, $event)"
          @keydown.shift.f10.prevent="openContextMenu({ kind: 'builtin', item }, $event)"
        >
          <PluginIcon :id="item.manifest.id" :background="item.manifest.iconBackground" /><span class="copy">
            <strong class="name">{{ item.manifest.name }}</strong>
            <span class="description">{{ item.manifest.description }}</span>
          </span>
        </button>
      </section>
      <button
        v-if="recommended.length || !query"
        type="button"
        class="group"
        :aria-expanded="recommendedOpen || !!query"
        @click="recommendedOpen = !recommendedOpen"
      >
        <ChevronRight :size="12" :class="{ expanded: recommendedOpen || !!query }" />{{ t('推荐') }}
      </button>
      <section v-if="recommendedOpen || query" class="pe-list">
        <div
          v-for="item in recommended"
          :key="item.manifest.id"
          class="row"
          :class="{
            active: activePluginId === item.manifest.id,
            'context-open': contextPluginId === item.manifest.id,
          }"
        >
          <button
            type="button"
            class="main"
            :aria-current="activePluginId === item.manifest.id ? 'page' : undefined"
            @click="store.openPluginDetail(item.manifest.id)"
            @contextmenu.stop.prevent="openContextMenu({ kind: 'recommended', item }, $event)"
            @keydown.shift.f10.prevent="openContextMenu({ kind: 'recommended', item }, $event)"
          >
            <PluginIcon :id="item.manifest.id" :background="item.manifest.iconBackground" /><span class="copy"
              ><strong><span class="name">{{ item.manifest.name }}</span></strong
              ><span class="description">{{ item.manifest.description }}</span></span
            >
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
    <Teleport :to="document.body">
      <div
        v-if="contextMenu"
        ref="contextMenuEl"
        class="dropdown compact-action-menu plugin-context-menu"
        data-surface-role="popover"
        role="menu"
        :aria-label="t('{0} 操作', [contextMenu.target.item.manifest.name])"
        :style="{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }"
        @contextmenu.stop.prevent
        @keydown.stop="contextMenuKeydown"
      >
        <button
          type="button"
          role="menuitem"
          @click="
            store.openPluginDetail(contextMenu.target.item.manifest.id);
            closeContextMenu(false);
          "
        >
          <Info :size="14" />{{ t('查看详情') }}
        </button>
        <template v-if="contextMenu.target.kind === 'installed'">
          <button
            type="button"
            role="menuitem"
            :disabled="
              busy ||
              contextMenu.target.item.rule?.mode === 'required' ||
              contextMenu.target.item.rule?.mode === 'disabled'
            "
            @click="
              change({
                id: contextMenu.target.item.manifest.id,
                enabled: !contextMenu.target.item.enabled,
              });
              closeContextMenu(false);
            "
          >
            <Power :size="14" />{{ contextMenu.target.item.enabled ? t('停用插件') : t('启用插件') }}
          </button>
          <button
            v-if="!contextMenu.target.item.system"
            type="button"
            role="menuitem"
            :disabled="busy || (contextMenu.target.item.scope !== 'user' && !store.canManagePlugins)"
            @click="
              change({ uninstall: contextMenu.target.item.manifest.id });
              closeContextMenu(false);
            "
          >
            <Trash2 :size="14" />{{ t('卸载插件') }}
          </button>
        </template>
        <template v-else-if="contextMenu.target.kind === 'recommended'">
          <button
            type="button"
            role="menuitem"
            :disabled="busy || (!contextMenu.target.item.factorySandboxed && !store.canManagePlugins)"
            @click="
              installFromCatalog(contextMenu.target.item.manifest);
              closeContextMenu(false);
            "
          >
            <Download :size="14" />{{
              pending === contextMenu.target.item.manifest.id ? t('正在安装…') : t('安装')
            }}
          </button>
        </template>
      </div>
    </Teleport>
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
  border-radius: 8px;
  transition: background var(--motion-quick) var(--ease-standard);
}
.row:hover,
.row:focus-within,
.row.context-open {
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
  padding: 7px 8px;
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
.plugin-context-menu {
  position: fixed;
  z-index: 90;
  min-width: 152px;
}
</style>
