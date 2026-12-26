<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock3,
  ExternalLink,
  Globe,
  Link2,
  Lock,
  Minus,
  MoreHorizontal,
  Plus,
  Printer,
  RotateCcw,
  RotateCw,
  Search,
  Trash2,
  X,
  ZoomIn,
} from 'lucide-vue-next';
import type { WorkspacePane } from '@tano.page/protocol';
import { vSurfaceMotion } from '@tano.page/editor/surface-motion';
import { t } from '@tano.page/workbench/i18n';
import {
  isNativeRuntime,
  nativePopupMenu,
  openExternalUrl,
  type NativePopupMenuItem,
} from '@tano.page/workbench/platform/native-bridge';
import { useWorkbenchStore } from '@tano.page/workbench/protocol-registry';
import { useWindowContext } from '@tano.page/workbench/windows/context';
import BrowserStartPage from './BrowserStartPage.vue';
import SearchEngineIcon from './SearchEngineIcon.vue';
import { useBrowserEdgeShadow } from '../edge-shadow';
import { useBrowserStore } from '../store';
import {
  BROWSER_SEARCH_ENGINES,
  browserTabId,
  extractBrowserHostTitle,
  getBrowserSearchEngine,
  isBrowserBlankUrl,
  parseBrowserSessionId,
  resolveBrowserInput,
  stepBrowserZoom,
  type BrowserBounds,
  type BrowserSearchEngine,
  type BrowserSearchEngineId,
} from '../types';

const OVERLAY_SELECTOR = [
  '[data-surface-role="backdrop"]',
  '[data-surface-role="dialog"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
].join(', ');

const props = defineProps<{
  pane: WorkspacePane;
  tabId?: string;
  isAuxiliaryWindow?: boolean;
}>();

const { window: win, document: doc } = useWindowContext();
const browserStore = useBrowserStore();
const workbenchStore = useWorkbenchStore<{
  openResourceTab?: (uri: string) => void;
}>();

const isMac = typeof win.navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(win.navigator.platform || '');
const findShortcutLabel = isMac ? '⌘ F' : 'Ctrl + F';
const printShortcutLabel = isMac ? '⌘ P' : 'Ctrl + P';

const effectiveTabId = computed(() => props.tabId || props.pane.activeId);
const sessionId = computed(() => parseBrowserSessionId(effectiveTabId.value) ?? '');
const session = computed(() => (sessionId.value ? browserStore.sessions[sessionId.value] : undefined));
const isActive = computed(() => props.pane.activeId === effectiveTabId.value);
const isBlankPage = computed(() => isBrowserBlankUrl(session.value?.url));
const zoomFactor = computed(() => session.value?.zoom ?? 1);
const zoomPercent = computed(() => `${Math.round(zoomFactor.value * 100)}%`);

const activeEngine = computed(() => getBrowserSearchEngine(browserStore.searchEngineId));
const engineLabel = (engine: BrowserSearchEngine) =>
  engine.id === 'baidu' ? t('百度') : engine.label;
const activeEngineLabel = computed(() => engineLabel(activeEngine.value));

const addressInput = ref('');
const isEditingAddress = ref(false);
const addressInputEl = ref<HTMLInputElement | null>(null);
const startPageRef = ref<InstanceType<typeof BrowserStartPage> | null>(null);
const findInputEl = ref<HTMLInputElement | null>(null);
const viewportEl = ref<HTMLElement | null>(null);
const moreMenuEl = ref<HTMLElement | null>(null);
const moreSubmenuEl = ref<HTMLElement | null>(null);
const localError = ref('');
const overlayObscured = ref(false);

const engineMenuSource = ref<'address' | 'blank' | null>(null);
const engineMenuPos = ref({ top: '0px', left: '0px' });
const engineMenuOpen = computed(() => engineMenuSource.value !== null);

const moreMenuOpen = ref(false);
const moreMenuPos = ref({ top: '0px', right: '8px' });
const moreSubmenu = ref<'history' | 'engine' | null>(null);
const moreSubmenuPos = ref({ top: '0px', left: '0px' });
const moreSubmenuSide = ref<'left' | 'right' | 'down'>('left');

const findBarOpen = ref(false);
const findQuery = ref('');

const addressResolution = computed(() =>
  resolveBrowserInput(addressInput.value, browserStore.searchEngineId),
);
const addressIconKind = computed<'https' | 'http' | 'search'>(() => {
  if (isEditingAddress.value) {
    if (!addressInput.value.trim()) return 'search';
    if (addressResolution.value.ok) {
      if (addressResolution.value.kind === 'search' || addressResolution.value.kind === 'blank') {
        return 'search';
      }
      return addressResolution.value.url.startsWith('https://') ? 'https' : 'http';
    }
    return 'http';
  }
  if (isBlankPage.value) return 'search';
  return (session.value?.url ?? '').startsWith('https://') ? 'https' : 'http';
});

let resizeObserver: ResizeObserver | undefined;
let overlayObserver: MutationObserver | undefined;
let syncRaf: number | undefined;
let submenuCloseTimer: number | undefined;

function displayAddressForUrl(url?: string): string {
  return isBrowserBlankUrl(url) ? '' : (url ?? '');
}

function detectVisibleOverlay(): boolean {
  const nodes = doc.body.querySelectorAll<HTMLElement>(OVERLAY_SELECTOR);
  for (const node of nodes) {
    if (node.closest('.tano-browser-view')) continue;
    const style = win.getComputedStyle(node);
    if (style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0') {
      return true;
    }
  }
  return false;
}

function readViewportBounds(): BrowserBounds | null {
  const el = viewportEl.value;
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  return {
    x: Math.round(rect.left),
    y: Math.round(rect.top),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
  };
}

function shouldShowNativeWebview(): boolean {
  return isActive.value && !overlayObscured.value && !isBlankPage.value;
}

const { shadow: paneShadow, refresh: refreshShadow } = useBrowserEdgeShadow(
  viewportEl,
  () => shouldShowNativeWebview() && session.value?.mounted && session.value.visible
    ? session.value : undefined,
  browserStore.sampleEdge,
);

async function syncNativeWebview() {
  const id = sessionId.value;
  if (!id) return;
  const bounds = readViewportBounds();
  if (!bounds) return;
  const visible = shouldShowNativeWebview() && bounds.width > 1 && bounds.height > 1;
  try {
    if (!session.value?.mounted) {
      if (!visible) return;
      await browserStore.mountWebview(id, bounds, true);
    } else {
      await browserStore.setBounds(id, bounds, visible);
    }
  } catch (cause) {
    localError.value = cause instanceof Error ? cause.message : String(cause);
  }
}

function scheduleSync() {
  if (syncRaf !== undefined) win.cancelAnimationFrame(syncRaf);
  syncRaf = win.requestAnimationFrame(() => {
    syncRaf = undefined;
    void syncNativeWebview();
  });
}

function refreshOverlayState() {
  const next = detectVisibleOverlay();
  if (next !== overlayObscured.value) {
    overlayObscured.value = next;
    scheduleSync();
  }
}

function onAddressFocus(event: FocusEvent) {
  isEditingAddress.value = true;
  const target = event.target as HTMLInputElement | null;
  if (target?.value) {
    target.select();
  }
}

function onAddressBlur() {
  if (engineMenuSource.value === 'address') return;
  isEditingAddress.value = false;
  addressInput.value = displayAddressForUrl(session.value?.url);
}

function cancelSubmenuClose() {
  if (submenuCloseTimer !== undefined) {
    win.clearTimeout(submenuCloseTimer);
    submenuCloseTimer = undefined;
  }
}

function scheduleSubmenuClose() {
  cancelSubmenuClose();
  submenuCloseTimer = win.setTimeout(() => {
    submenuCloseTimer = undefined;
    moreSubmenu.value = null;
  }, 140);
}

function closeEngineMenu() {
  if (!engineMenuSource.value) return;
  engineMenuSource.value = null;
}

function closeMoreMenu() {
  cancelSubmenuClose();
  moreSubmenu.value = null;
  if (!moreMenuOpen.value) return;
  moreMenuOpen.value = false;
}

function closeAllMenus() {
  closeEngineMenu();
  closeMoreMenu();
}

function applyEngineSelection(source: 'address' | 'blank' | null, id: BrowserSearchEngineId) {
  browserStore.setSearchEngine(id);
  closeEngineMenu();
  if (source === 'address') {
    isEditingAddress.value = true;
    addressInputEl.value?.focus();
  } else if (source === 'blank') {
    startPageRef.value?.focusSearch();
  }
}

function buildEngineNativeMenuItems(source: 'address' | 'blank'): NativePopupMenuItem[] {
  return BROWSER_SEARCH_ENGINES.map((engine) => ({
    kind: 'check',
    id: `browser-engine-${engine.id}`,
    text: engineLabel(engine),
    checked: browserStore.searchEngineId === engine.id,
    action: () => applyEngineSelection(source, engine.id),
  }));
}

function buildMoreNativeMenuItems(): NativePopupMenuItem[] {
  const historyItems: NativePopupMenuItem[] = browserStore.historyEntries.length
    ? browserStore.historyEntries.slice(0, 10).map((entry, index) => ({
        kind: 'item',
        id: `browser-history-${index}`,
        text: entry.title || extractBrowserHostTitle(entry.url),
        action: () => {
          void openHistoryUrl(entry.url);
        },
      }))
    : [
        {
          kind: 'item',
          id: 'browser-history-empty',
          text: t('暂无浏览记录'),
          enabled: false,
        },
      ];

  const engineItems: NativePopupMenuItem[] = BROWSER_SEARCH_ENGINES.map((engine) => ({
    kind: 'check',
    id: `browser-more-engine-${engine.id}`,
    text: engineLabel(engine),
    checked: browserStore.searchEngineId === engine.id,
    action: () => chooseEngineFromMoreSubmenu(engine.id),
  }));

  return [
    {
      kind: 'item',
      id: 'browser-more-find',
      text: t('在页面中查找'),
      enabled: !isBlankPage.value,
      accelerator: 'CmdOrCtrl+F',
      action: () => {
        void openFindBar();
      },
    },
    {
      kind: 'item',
      id: 'browser-more-print',
      text: t('打印'),
      enabled: !isBlankPage.value,
      accelerator: 'CmdOrCtrl+P',
      action: () => printCurrentPage(),
    },
    { kind: 'separator' },
    {
      kind: 'submenu',
      id: 'browser-more-zoom',
      text: `${t('缩放')} (${zoomPercent.value})`,
      enabled: !isBlankPage.value,
      items: [
        {
          kind: 'item',
          id: 'browser-zoom-in',
          text: t('放大'),
          enabled: !isBlankPage.value && zoomFactor.value < 3,
          action: () => adjustZoom('in'),
        },
        {
          kind: 'item',
          id: 'browser-zoom-out',
          text: t('缩小'),
          enabled: !isBlankPage.value && zoomFactor.value > 0.25,
          action: () => adjustZoom('out'),
        },
        { kind: 'separator' },
        {
          kind: 'item',
          id: 'browser-zoom-reset',
          text: t('重置缩放'),
          enabled: !isBlankPage.value && Math.abs(zoomFactor.value - 1) >= 0.001,
          action: () => adjustZoom('reset'),
        },
      ],
    },
    { kind: 'separator' },
    {
      kind: 'item',
      id: 'browser-more-new-tab',
      text: t('新建网页'),
      action: () => openAnotherBrowserTab(),
    },
    {
      kind: 'item',
      id: 'browser-more-copy-url',
      text: t('复制当前网址'),
      enabled: !isBlankPage.value,
      action: () => {
        void copyCurrentUrl();
      },
    },
    { kind: 'separator' },
    {
      kind: 'submenu',
      id: 'browser-more-history',
      text: t('历史记录'),
      items: historyItems,
    },
    {
      kind: 'submenu',
      id: 'browser-more-engine',
      text: t('默认搜索引擎'),
      items: engineItems,
    },
    { kind: 'separator' },
    {
      kind: 'item',
      id: 'browser-more-clear-data',
      text: t('清除浏览数据'),
      action: () => {
        void clearBrowsingData();
      },
    },
  ];
}

async function toggleEngineMenu(source: 'address' | 'blank', event: MouseEvent) {
  closeMoreMenu();
  const trigger = event.currentTarget as HTMLElement | null;
  if (isNativeRuntime()) {
    closeEngineMenu();
    const rect = trigger?.getBoundingClientRect();
    try {
      const opened = await nativePopupMenu(
        buildEngineNativeMenuItems(source),
        rect ? { x: rect.left, y: rect.bottom + 4 } : undefined,
      );
      if (opened) return;
    } catch {
      // Fall back to the DOM menu if native popup fails.
    }
  }
  if (engineMenuSource.value === source) {
    closeEngineMenu();
    return;
  }
  if (trigger) {
    const rect = trigger.getBoundingClientRect();
    const viewportWidth = doc.documentElement.clientWidth || win.innerWidth;
    const menuWidth = 168;
    const maxLeft = Math.max(8, viewportWidth - menuWidth - 8);
    const left = Math.min(Math.max(8, rect.left), maxLeft);
    engineMenuPos.value = {
      top: `${rect.bottom + 6}px`,
      left: `${left}px`,
    };
  }
  engineMenuSource.value = source;
}

async function toggleMoreMenu(event: MouseEvent) {
  closeEngineMenu();
  const trigger = event.currentTarget as HTMLElement | null;
  if (isNativeRuntime()) {
    closeMoreMenu();
    const rect = trigger?.getBoundingClientRect();
    try {
      const opened = await nativePopupMenu(
        buildMoreNativeMenuItems(),
        rect ? { x: rect.left, y: rect.bottom + 4 } : undefined,
      );
      if (opened) return;
    } catch {
      // Fall back to the DOM menu if native popup fails.
    }
  }
  if (moreMenuOpen.value) {
    closeMoreMenu();
    return;
  }
  if (trigger) {
    const rect = trigger.getBoundingClientRect();
    const viewportWidth = doc.documentElement.clientWidth || win.innerWidth;
    moreMenuPos.value = {
      top: `${rect.bottom + 6}px`,
      right: `${Math.max(8, viewportWidth - rect.right)}px`,
    };
  }
  moreSubmenu.value = null;
  moreMenuOpen.value = true;
}

async function openMoreSubmenu(section: 'history' | 'engine', event: MouseEvent | PointerEvent) {
  cancelSubmenuClose();
  const rowEl = event.currentTarget as HTMLElement | null;
  moreSubmenu.value = section;
  await nextTick();
  const anchor = moreMenuEl.value?.getBoundingClientRect();
  const row = rowEl?.getBoundingClientRect();
  const panel = moreSubmenuEl.value;
  if (!anchor || !row || !panel) return;
  const { width, height } = panel.getBoundingClientRect();
  const gap = 4;
  const edge = 8;
  let left = anchor.left - width - gap;
  let top = row.top - 5;
  let side: 'left' | 'right' | 'down' = 'left';
  if (left < edge) {
    if (anchor.right + gap + width <= win.innerWidth - edge) {
      left = anchor.right + gap;
      side = 'right';
    } else {
      left = anchor.right - width;
      top = row.bottom + gap;
      side = 'down';
    }
  }
  moreSubmenuSide.value = side;
  moreSubmenuPos.value = {
    left: `${Math.max(edge, Math.min(left, win.innerWidth - width - edge))}px`,
    top: `${Math.max(edge, Math.min(top, win.innerHeight - height - edge))}px`,
  };
}

function chooseEngineFromMenu(id: BrowserSearchEngineId) {
  applyEngineSelection(engineMenuSource.value, id);
}

function chooseEngineFromMoreSubmenu(id: BrowserSearchEngineId) {
  browserStore.setSearchEngine(id);
  closeMoreMenu();
}

function onDocumentPointerDown(event: PointerEvent) {
  if (!engineMenuOpen.value && !moreMenuOpen.value) return;
  const target = event.target as HTMLElement | null;
  if (
    target?.closest('.tano-browser-engine-menu') ||
    target?.closest('.tano-browser-engine-trigger') ||
    target?.closest('.tano-browser-more-menu') ||
    target?.closest('.tano-browser-more-submenu') ||
    target?.closest('[data-autp-id="browser-more"]')
  ) {
    return;
  }
  closeAllMenus();
}

function onWindowKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    if (engineMenuOpen.value || moreMenuOpen.value) {
      event.preventDefault();
      event.stopPropagation();
      closeAllMenus();
    } else if (findBarOpen.value) {
      event.preventDefault();
      event.stopPropagation();
      closeFindBar();
    }
  }
}

function onWindowResize() {
  closeAllMenus();
  scheduleSync();
}

async function navigateToInput(rawInput: string) {
  const id = sessionId.value;
  if (!id) return;
  closeAllMenus();
  localError.value = '';
  try {
    const updated = await browserStore.navigate(id, rawInput);
    isEditingAddress.value = false;
    addressInput.value = displayAddressForUrl(updated.url);
    if (!isBrowserBlankUrl(updated.url)) {
      addressInputEl.value?.blur();
    }
    scheduleSync();
  } catch (cause) {
    localError.value = cause instanceof Error ? cause.message : String(cause);
  }
}

async function submitAddress() {
  await navigateToInput(addressInput.value);
}

function goBack() {
  if (!sessionId.value || !session.value?.mounted) return;
  void browserStore.goBack(sessionId.value).catch((cause) => {
    localError.value = cause instanceof Error ? cause.message : String(cause);
  });
}

function goForward() {
  if (!sessionId.value || !session.value?.mounted) return;
  void browserStore.goForward(sessionId.value).catch((cause) => {
    localError.value = cause instanceof Error ? cause.message : String(cause);
  });
}

function reloadPage() {
  if (!sessionId.value || !session.value?.mounted || isBlankPage.value) return;
  void browserStore.reload(sessionId.value).catch((cause) => {
    localError.value = cause instanceof Error ? cause.message : String(cause);
  });
}

function openInSystemBrowser() {
  const url = session.value?.url;
  if (isBrowserBlankUrl(url) || !url) return;
  closeAllMenus();
  void openExternalUrl(url).catch(() => {});
}

function openAnotherBrowserTab() {
  closeAllMenus();
  const created = browserStore.prepareSession();
  workbenchStore.openResourceTab?.(browserTabId(created.id));
}

async function openFindBar() {
  if (isBlankPage.value) return;
  closeAllMenus();
  findBarOpen.value = true;
  await nextTick();
  findInputEl.value?.focus();
  findInputEl.value?.select();
  scheduleSync();
}

function handleViewSearch(event: Event) {
  event.preventDefault();
  if (isBlankPage.value) {
    startPageRef.value?.focusSearch();
    return;
  }
  void openFindBar();
}

function closeFindBar() {
  findBarOpen.value = false;
  findQuery.value = '';
  if (sessionId.value && session.value?.mounted) {
    void browserStore.findInPage(sessionId.value, '').catch(() => {});
  }
  scheduleSync();
}

function runFind(backwards = false) {
  const id = sessionId.value;
  if (!id || isBlankPage.value) return;
  localError.value = '';
  void browserStore.findInPage(id, findQuery.value, backwards).catch((cause) => {
    localError.value = cause instanceof Error ? cause.message : String(cause);
  });
}

function printCurrentPage() {
  const id = sessionId.value;
  if (!id || isBlankPage.value) return;
  closeAllMenus();
  localError.value = '';
  void browserStore.printPage(id).catch((cause) => {
    localError.value = cause instanceof Error ? cause.message : String(cause);
  });
}

function adjustZoom(action: 'in' | 'out' | 'reset') {
  const id = sessionId.value;
  if (!id || isBlankPage.value) return;
  const nextZoom =
    action === 'reset' ? 1 : stepBrowserZoom(zoomFactor.value, action);
  localError.value = '';
  void browserStore.setZoom(id, nextZoom).catch((cause) => {
    localError.value = cause instanceof Error ? cause.message : String(cause);
  });
}

async function copyCurrentUrl() {
  const url = session.value?.url;
  if (!url || isBrowserBlankUrl(url)) return;
  closeAllMenus();
  try {
    await win.navigator.clipboard?.writeText(url);
  } catch {
    // Clipboard may be restricted in non-focused contexts.
  }
}

async function openHistoryUrl(url: string) {
  await navigateToInput(url);
}

async function clearBrowsingData() {
  closeAllMenus();
  localError.value = '';
  try {
    await browserStore.clearBrowsingData(sessionId.value || undefined);
  } catch (cause) {
    localError.value = cause instanceof Error ? cause.message : String(cause);
  }
}

watch(
  () => session.value?.url,
  (nextUrl) => {
    if (!isEditingAddress.value) {
      addressInput.value = displayAddressForUrl(nextUrl);
    }
    if (isBrowserBlankUrl(nextUrl) && findBarOpen.value) {
      findBarOpen.value = false;
      findQuery.value = '';
    }
    scheduleSync();
  },
  { immediate: true },
);

watch(isActive, () => {
  if (!isActive.value) closeAllMenus();
  scheduleSync();
});

onMounted(async () => {
  if (sessionId.value && !browserStore.sessions[sessionId.value]) {
    browserStore.prepareSession({ id: sessionId.value });
  }
  addressInput.value = displayAddressForUrl(session.value?.url);

  overlayObscured.value = detectVisibleOverlay();
  overlayObserver = new MutationObserver(() => refreshOverlayState());
  overlayObserver.observe(doc.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['style', 'class', 'hidden', 'data-surface-role', 'role'],
  });

  if (viewportEl.value) {
    resizeObserver = new ResizeObserver(() => {
      scheduleSync();
      refreshShadow();
    });
    resizeObserver.observe(viewportEl.value);
  }
  win.addEventListener('resize', onWindowResize);
  win.addEventListener('keydown', onWindowKeydown);
  doc.addEventListener('pointerdown', onDocumentPointerDown);

  await nextTick();
  if (isBlankPage.value && isActive.value && !overlayObscured.value) {
    startPageRef.value?.focusSearch();
  }
  scheduleSync();
});

onBeforeUnmount(() => {
  closeAllMenus();
  if (syncRaf !== undefined) win.cancelAnimationFrame(syncRaf);
  win.removeEventListener('resize', onWindowResize);
  win.removeEventListener('keydown', onWindowKeydown);
  doc.removeEventListener('pointerdown', onDocumentPointerDown);
  resizeObserver?.disconnect();
  overlayObserver?.disconnect();
  const id = sessionId.value;
  if (id && (session.value?.mounted || !isBlankPage.value)) {
    void browserStore.setBounds(id, { x: 0, y: 0, width: 0, height: 0 }, false).catch(() => {});
  }
});
</script>

<template>
  <section
    class="tano-browser-view"
    data-autp-id="browser-view"
    data-view-search-handler
    :aria-label="session ? `${t('内置浏览器')} ${session.title}` : t('内置浏览器')"
    @tano:view-search="handleViewSearch"
  >
    <header class="tano-browser-toolbar">
      <div class="tano-browser-nav">
        <button
          type="button"
          class="icon-button tano-browser-btn"
          data-autp-id="browser-back"
          :disabled="!session?.mounted"
          :aria-label="t('后退')"
          :data-tooltip="t('后退')"
          @click="goBack"
        >
          <ArrowLeft :size="14" :stroke-width="1.8" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="icon-button tano-browser-btn"
          data-autp-id="browser-forward"
          :disabled="!session?.mounted"
          :aria-label="t('前进')"
          :data-tooltip="t('前进')"
          @click="goForward"
        >
          <ArrowRight :size="14" :stroke-width="1.8" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="icon-button tano-browser-btn"
          data-autp-id="browser-reload"
          :disabled="!session?.mounted || isBlankPage"
          :aria-label="t('刷新')"
          :data-tooltip="t('刷新')"
          @click="reloadPage"
        >
          <RotateCw :size="14" :stroke-width="1.8" aria-hidden="true" />
        </button>
      </div>

      <form class="tano-browser-address-form" @submit.prevent="submitAddress">
        <Lock
          v-if="addressIconKind === 'https'"
          class="tano-browser-scheme-icon"
          :size="13"
          aria-hidden="true"
        />
        <button
          v-else-if="addressIconKind === 'search'"
          type="button"
          class="tano-browser-engine-trigger"
          :class="{ 'is-open': engineMenuSource === 'address' }"
          data-autp-id="browser-address-engine-trigger"
          aria-haspopup="menu"
          :aria-expanded="engineMenuSource === 'address'"
          :aria-label="t('切换搜索引擎（当前：{0}）', [activeEngineLabel])"
          :data-tooltip="t('切换搜索引擎（当前：{0}）', [activeEngineLabel])"
          @mousedown.prevent
          @click="toggleEngineMenu('address', $event)"
        >
          <SearchEngineIcon :engine-id="browserStore.searchEngineId" :size="15" />
        </button>
        <Globe v-else class="tano-browser-scheme-icon" :size="13" aria-hidden="true" />
        <input
          ref="addressInputEl"
          v-model="addressInput"
          class="tano-browser-address-input"
          data-autp-id="browser-address"
          type="text"
          spellcheck="false"
          autocomplete="off"
          :placeholder="t('搜索或输入网址…')"
          :aria-label="t('搜索或输入网址')"
          @focus="onAddressFocus"
          @blur="onAddressBlur"
        />
      </form>

      <div class="tano-browser-actions">
        <button
          type="button"
          class="icon-button tano-browser-btn"
          data-autp-id="browser-open-external"
          :disabled="isBlankPage"
          :aria-label="t('在系统浏览器中打开')"
          :data-tooltip="t('在系统浏览器中打开')"
          @click="openInSystemBrowser"
        >
          <ExternalLink :size="14" :stroke-width="1.7" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="icon-button tano-browser-btn"
          :class="{ 'is-open': moreMenuOpen }"
          data-autp-id="browser-more"
          aria-haspopup="menu"
          :aria-expanded="moreMenuOpen"
          :aria-label="t('更多')"
          :data-tooltip="t('更多')"
          @click="toggleMoreMenu"
        >
          <MoreHorizontal :size="15" :stroke-width="1.8" aria-hidden="true" />
        </button>
      </div>
    </header>

    <div
      v-if="findBarOpen"
      class="tano-browser-find-bar"
      data-autp-id="browser-find-bar"
    >
      <input
        ref="findInputEl"
        v-model="findQuery"
        class="tano-browser-find-input"
        data-autp-id="browser-find-input"
        type="text"
        spellcheck="false"
        autocomplete="off"
        :placeholder="t('在页面中查找…')"
        :aria-label="t('在页面中查找')"
        @keydown.enter.exact.prevent="runFind(false)"
        @keydown.shift.enter.prevent="runFind(true)"
        @keydown.esc.prevent="closeFindBar"
      />
      <button
        type="button"
        class="icon-button tano-browser-btn"
        data-autp-id="browser-find-prev"
        :disabled="!findQuery"
        :aria-label="t('查找上一个')"
        @click="runFind(true)"
      >
        <ChevronUp :size="14" :stroke-width="1.8" aria-hidden="true" />
      </button>
      <button
        type="button"
        class="icon-button tano-browser-btn"
        data-autp-id="browser-find-next"
        :disabled="!findQuery"
        :aria-label="t('查找下一个')"
        @click="runFind(false)"
      >
        <ChevronDown :size="14" :stroke-width="1.8" aria-hidden="true" />
      </button>
      <button
        type="button"
        class="icon-button tano-browser-btn"
        data-autp-id="browser-find-close"
        :aria-label="t('关闭')"
        @click="closeFindBar"
      >
        <X :size="14" :stroke-width="1.8" aria-hidden="true" />
      </button>
    </div>

    <p v-if="localError || session?.error || browserStore.error" class="tano-browser-error" role="alert">
      {{ localError || session?.error || browserStore.error }}
    </p>

    <div ref="viewportEl" class="tano-browser-viewport">
      <BrowserStartPage
        v-if="isBlankPage"
        ref="startPageRef"
        :active-engine-label="activeEngineLabel"
        :engine-menu-open="engineMenuSource === 'blank'"
        @navigate="navigateToInput"
        @open-engine-menu="toggleEngineMenu('blank', $event)"
      />

      <div v-else-if="overlayObscured" class="tano-browser-placeholder">
        <Globe :size="20" :stroke-width="1.5" aria-hidden="true" />
        <span>{{ t('弹窗打开时已暂时隐藏网页视图') }}</span>
      </div>
      <div v-else-if="!session?.mounted" class="tano-browser-placeholder">
        <Globe :size="20" :stroke-width="1.5" aria-hidden="true" />
        <span>{{ t('正在准备网页视图…') }}</span>
      </div>
    </div>

    <Teleport v-if="paneShadow" :to="paneShadow.sidebar">
      <span
        class="tano-browser-pane-shadow"
        aria-hidden="true"
        :style="{ top: paneShadow.top + 'px', height: paneShadow.height + 'px' }"
      />
    </Teleport>
    <Teleport :to="doc.body">
      <div
        v-if="engineMenuOpen"
        v-surface-motion="'BrowserTabView:engine'"
        class="dropdown compact-action-menu tano-browser-engine-menu"
        data-surface-role="popover"
        data-autp-id="browser-engine-menu"
        role="menu"
        :aria-label="t('切换搜索引擎')"
        :style="engineMenuPos"
      >
        <button
          v-for="engine in BROWSER_SEARCH_ENGINES"
          :key="engine.id"
          type="button"
          role="menuitemradio"
          :class="{ 'is-active': browserStore.searchEngineId === engine.id }"
          :aria-checked="browserStore.searchEngineId === engine.id"
          :data-autp-id="`browser-engine-option-${engine.id}`"
          @mousedown.prevent
          @click="chooseEngineFromMenu(engine.id)"
        >
          <SearchEngineIcon :engine-id="engine.id" :size="15" />
          <span class="tano-browser-menu-label">{{ engineLabel(engine) }}</span>
          <Check
            v-if="browserStore.searchEngineId === engine.id"
            class="tano-browser-menu-check"
            :size="14"
            :stroke-width="2"
            aria-hidden="true"
          />
        </button>
      </div>

      <div
        v-if="moreMenuOpen"
        ref="moreMenuEl"
        v-surface-motion="'BrowserTabView:more'"
        class="dropdown compact-action-menu tano-browser-more-menu"
        data-surface-role="popover"
        data-autp-id="browser-more-menu"
        role="menu"
        :aria-label="t('更多')"
        :style="moreMenuPos"
      >
        <button
          type="button"
          role="menuitem"
          data-autp-id="browser-more-find"
          :disabled="isBlankPage"
          @pointerenter="scheduleSubmenuClose"
          @click="openFindBar"
        >
          <Search :size="15" />{{ t('在页面中查找') }}<span class="menu-shortcut">{{ findShortcutLabel }}</span>
        </button>
        <button
          type="button"
          role="menuitem"
          data-autp-id="browser-more-print"
          :disabled="isBlankPage"
          @pointerenter="scheduleSubmenuClose"
          @click="printCurrentPage"
        >
          <Printer :size="15" />{{ t('打印') }}<span class="menu-shortcut">{{ printShortcutLabel }}</span>
        </button>

        <div class="menu-divider" role="separator" />

        <div
          class="tano-browser-zoom-row"
          data-autp-id="browser-more-zoom"
          @pointerenter="scheduleSubmenuClose"
        >
          <span class="tano-browser-zoom-title">
            <ZoomIn :size="14" aria-hidden="true" />{{ t('缩放') }}
          </span>
          <div class="tano-browser-zoom-controls">
            <div class="tano-browser-zoom-pill">
              <button
                type="button"
                class="tano-browser-zoom-step"
                data-autp-id="browser-zoom-out"
                :disabled="isBlankPage || zoomFactor <= 0.25"
                :aria-label="t('缩小')"
                @click="adjustZoom('out')"
              >
                <Minus :size="12" :stroke-width="1.9" aria-hidden="true" />
              </button>
              <span class="tano-browser-zoom-value" data-autp-id="browser-zoom-value">{{ zoomPercent }}</span>
              <button
                type="button"
                class="tano-browser-zoom-step"
                data-autp-id="browser-zoom-in"
                :disabled="isBlankPage || zoomFactor >= 3"
                :aria-label="t('放大')"
                @click="adjustZoom('in')"
              >
                <Plus :size="12" :stroke-width="1.9" aria-hidden="true" />
              </button>
            </div>
            <button
              type="button"
              class="tano-browser-zoom-reset"
              data-autp-id="browser-zoom-reset"
              :disabled="isBlankPage || Math.abs(zoomFactor - 1) < 0.001"
              :aria-label="t('重置缩放')"
              @click="adjustZoom('reset')"
            >
              <RotateCcw :size="13" :stroke-width="1.8" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div class="menu-divider" role="separator" />

        <button
          type="button"
          role="menuitem"
          data-autp-id="browser-more-new-tab"
          @pointerenter="scheduleSubmenuClose"
          @click="openAnotherBrowserTab"
        >
          <Plus :size="15" />{{ t('新建网页') }}
        </button>
        <button
          type="button"
          role="menuitem"
          data-autp-id="browser-more-copy-url"
          :disabled="isBlankPage"
          @pointerenter="scheduleSubmenuClose"
          @click="copyCurrentUrl"
        >
          <Link2 :size="15" />{{ t('复制当前网址') }}
        </button>

        <div class="menu-divider" role="separator" />

        <button
          type="button"
          role="menuitem"
          class="tano-browser-submenu-trigger"
          data-autp-id="browser-more-history"
          aria-haspopup="menu"
          :aria-expanded="moreSubmenu === 'history'"
          @pointerenter="openMoreSubmenu('history', $event)"
          @pointerleave="scheduleSubmenuClose"
          @click="openMoreSubmenu('history', $event)"
        >
          <Clock3 :size="15" />{{ t('历史记录') }}<ChevronRight class="tano-browser-menu-chevron" :size="14" />
        </button>
        <button
          type="button"
          role="menuitem"
          class="tano-browser-submenu-trigger"
          data-autp-id="browser-more-engine"
          aria-haspopup="menu"
          :aria-expanded="moreSubmenu === 'engine'"
          @pointerenter="openMoreSubmenu('engine', $event)"
          @pointerleave="scheduleSubmenuClose"
          @click="openMoreSubmenu('engine', $event)"
        >
          <SearchEngineIcon :engine-id="browserStore.searchEngineId" :size="15" />{{ t('默认搜索引擎') }}<ChevronRight class="tano-browser-menu-chevron" :size="14" />
        </button>

        <div class="menu-divider" role="separator" />

        <button
          type="button"
          role="menuitem"
          class="danger-text"
          data-autp-id="browser-more-clear-data"
          @pointerenter="scheduleSubmenuClose"
          @click="clearBrowsingData"
        >
          <Trash2 :size="15" />{{ t('清除浏览数据') }}
        </button>
      </div>

      <div
        v-if="moreMenuOpen && moreSubmenu"
        ref="moreSubmenuEl"
        v-surface-motion="'BrowserTabView:submenu'"
        class="dropdown compact-action-menu tano-browser-more-submenu"
        :class="{ 'is-history': moreSubmenu === 'history' }"
        data-surface-role="popover"
        :data-surface-side="moreSubmenuSide"
        :data-autp-id="moreSubmenu === 'history' ? 'browser-more-history-list' : 'browser-more-engine-list'"
        role="menu"
        :aria-label="moreSubmenu === 'history' ? t('历史记录') : t('默认搜索引擎')"
        :style="moreSubmenuPos"
        @pointerenter="cancelSubmenuClose"
        @pointerleave="scheduleSubmenuClose"
      >
        <template v-if="moreSubmenu === 'history'">
          <p v-if="!browserStore.historyEntries.length" class="tano-browser-submenu-empty">
            {{ t('暂无浏览记录') }}
          </p>
          <button
            v-for="entry in browserStore.historyEntries.slice(0, 10)"
            :key="entry.url"
            type="button"
            role="menuitem"
            class="tano-browser-history-item"
            :title="entry.url"
            @click="openHistoryUrl(entry.url)"
          >
            <Globe :size="14" />
            <span class="tano-browser-menu-label">{{ entry.title }}</span>
            <span class="tano-browser-history-host">{{ extractBrowserHostTitle(entry.url) }}</span>
          </button>
        </template>
        <template v-else>
          <button
            v-for="engine in BROWSER_SEARCH_ENGINES"
            :key="engine.id"
            type="button"
            role="menuitemradio"
            :class="{ 'is-active': browserStore.searchEngineId === engine.id }"
            :aria-checked="browserStore.searchEngineId === engine.id"
            :data-autp-id="`browser-more-engine-option-${engine.id}`"
            @click="chooseEngineFromMoreSubmenu(engine.id)"
          >
            <SearchEngineIcon :engine-id="engine.id" :size="15" />
            <span class="tano-browser-menu-label">{{ engineLabel(engine) }}</span>
            <Check
              v-if="browserStore.searchEngineId === engine.id"
              class="tano-browser-menu-check"
              :size="14"
              :stroke-width="2"
              aria-hidden="true"
            />
          </button>
        </template>
      </div>
    </Teleport>
  </section>
</template>

<style scoped>
/* The child WebView and the pane are clipped. Cast the shadow onto the
   neighbouring sidebar only, without moving the child or its hit targets. */
.tano-browser-pane-shadow {
  --pane-edge-shadow: -4px 5px 15px -4px rgb(39 36 28 / 8.5%), -2px 2px 4px -2px rgb(39 36 28 / 5.3%);
  position: absolute;
  right: 0;
  width: 20px;
  min-width: 0;
  overflow: hidden;
  pointer-events: none;
  z-index: 5;
}

:root[data-theme='dark'] .tano-browser-pane-shadow {
  --pane-edge-shadow: -4px 5px 15px -4px rgb(0 0 0 / 30%), -2px 2px 4px -2px rgb(0 0 0 / 20%);
}

.tano-browser-pane-shadow::after {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 100%;
  width: 32px;
  border-top-left-radius: var(--radius-card, 9px);
  box-shadow: var(--pane-edge-shadow);
}

.tano-browser-view {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: transparent;
  color: var(--text);
}

.tano-browser-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--line, var(--border));
  flex-shrink: 0;
}

.tano-browser-nav,
.tano-browser-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}

.tano-browser-btn {
  width: 26px;
  height: 26px;
}

.tano-browser-btn.is-open {
  background: var(--hover);
  color: var(--text);
}

.tano-browser-btn:disabled {
  opacity: 0.38;
  cursor: default;
  pointer-events: none;
}

.tano-browser-address-form {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
  height: 28px;
  padding: 0 8px 0 6px;
  border-radius: var(--radius-control, 6px);
  background: var(--surface, var(--bg));
  border: 1px solid var(--line, var(--border));
}

.tano-browser-address-form:focus-within {
  border-color: var(--accent);
}

.tano-browser-scheme-icon {
  margin-left: 4px;
  color: var(--muted);
  flex-shrink: 0;
}

.tano-browser-engine-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: max(0px, calc(var(--radius-control, 6px) - 2px));
  background: transparent;
  color: var(--muted);
  cursor: pointer;
  flex-shrink: 0;
}

.tano-browser-engine-trigger.is-blank {
  width: 28px;
  height: 28px;
  margin-left: -4px;
  border-radius: var(--radius-control, 6px);
}

.tano-browser-engine-trigger:hover,
.tano-browser-engine-trigger.is-open {
  background: var(--hover);
  color: var(--text);
}

.tano-browser-address-input {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  color: var(--text);
  font-size: 12.5px;
  outline: none;
}

.tano-browser-address-input::placeholder {
  color: var(--muted);
}

.tano-browser-find-bar {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 5px 10px;
  border-bottom: 1px solid var(--line, var(--border));
  background: var(--surface, var(--bg));
  flex-shrink: 0;
}

.tano-browser-find-input {
  flex: 1;
  min-width: 0;
  max-width: 280px;
  height: 26px;
  padding: 0 8px;
  border: 1px solid var(--line, var(--border));
  border-radius: var(--radius-control, 6px);
  background: var(--paper, var(--bg));
  color: var(--text);
  font-size: 12.5px;
  outline: none;
}

.tano-browser-find-input:focus {
  border-color: var(--accent);
}

.tano-browser-engine-menu {
  position: fixed;
  z-index: 100;
  width: 168px;
  margin: 0;
  box-sizing: border-box;
}

.tano-browser-more-menu {
  position: fixed;
  z-index: 100;
  width: 224px;
  margin: 0;
  max-height: calc(100dvh - 80px);
  overflow-y: auto;
  box-sizing: border-box;
}

.tano-browser-more-submenu {
  position: fixed;
  z-index: 101;
  width: 176px;
  margin: 0;
  max-height: calc(100dvh - 80px);
  overflow-y: auto;
  box-sizing: border-box;
}

.tano-browser-more-submenu.is-history {
  width: 240px;
}

.tano-browser-engine-menu button.is-active,
.tano-browser-more-submenu button.is-active,
.tano-browser-submenu-trigger[aria-expanded='true'] {
  background: var(--hover);
}

.tano-browser-menu-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tano-browser-menu-check {
  margin-left: auto;
  color: var(--accent);
  flex-shrink: 0;
}

.tano-browser-menu-chevron {
  margin-left: auto;
  color: var(--muted);
  flex-shrink: 0;
}

.tano-browser-zoom-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 28px;
  padding: 2px 7px;
  font-size: 12px;
  color: var(--text);
}

.tano-browser-zoom-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  user-select: none;
}

.tano-browser-zoom-controls {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.tano-browser-zoom-pill {
  display: inline-flex;
  align-items: center;
  height: 22px;
  border: 1px solid var(--line, var(--border));
  border-radius: var(--radius-control, 6px);
  background: var(--surface, var(--bg));
  overflow: hidden;
}

.tano-browser-more-menu .tano-browser-zoom-step {
  display: grid;
  place-items: center;
  width: 22px;
  min-height: 20px;
  height: 100%;
  padding: 0;
  gap: 0;
  border: none;
  border-radius: 0;
  background: transparent;
  color: var(--text-secondary, var(--text));
  cursor: pointer;
}

.tano-browser-more-menu .tano-browser-zoom-step svg {
  width: 12px;
  height: 12px;
}

.tano-browser-more-menu .tano-browser-zoom-step:hover:not(:disabled) {
  background: var(--hover);
  color: var(--text);
}

.tano-browser-more-menu .tano-browser-zoom-step:disabled {
  opacity: 0.35;
  cursor: default;
}

.tano-browser-zoom-value {
  min-width: 40px;
  padding: 0 3px;
  border-inline: 1px solid var(--line, var(--border));
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  text-align: center;
  color: var(--text);
  user-select: none;
}

.tano-browser-more-menu .tano-browser-zoom-reset {
  display: grid;
  place-items: center;
  width: 22px;
  min-height: 22px;
  height: 22px;
  padding: 0;
  gap: 0;
  border: none;
  border-radius: var(--radius-control, 6px);
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}

.tano-browser-more-menu .tano-browser-zoom-reset svg {
  width: 13px;
  height: 13px;
}

.tano-browser-more-menu .tano-browser-zoom-reset:hover:not(:disabled) {
  background: var(--hover);
  color: var(--text);
}

.tano-browser-more-menu .tano-browser-zoom-reset:disabled {
  opacity: 0.35;
  cursor: default;
}

.tano-browser-submenu-empty {
  margin: 0;
  padding: 8px 10px;
  font-size: 12px;
  color: var(--muted);
  text-align: center;
}

.tano-browser-history-host {
  flex-shrink: 0;
  max-width: 76px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  color: var(--muted);
}

.tano-browser-error {
  margin: 0;
  padding: 6px 12px;
  font-size: 12px;
  color: var(--danger, #ef4444);
  border-bottom: 1px solid var(--line, var(--border));
}

.tano-browser-viewport {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
}

.tano-browser-placeholder {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  color: var(--muted);
  font-size: 12.5px;
  user-select: none;
}
</style>
