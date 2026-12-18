<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ArrowLeft, ArrowRight, ExternalLink, Globe, Lock, Plus, RotateCw } from 'lucide-vue-next';
import type { WorkspacePane } from '@tano.page/protocol';
import { t } from '@tano.page/workbench/i18n/i18n';
import { openExternalUrl } from '@tano.page/workbench/platform/native-bridge';
import { useWorkbenchStore } from '@tano.page/workbench/shell/contracts/workbench-store';
import { useWindowContext } from '@tano.page/workbench/windows/context';
import { useBrowserStore } from '../store';
import { browserTabId, parseBrowserSessionId, type BrowserBounds } from '../types';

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

const effectiveTabId = computed(() => props.tabId || props.pane.activeId);
const sessionId = computed(() => parseBrowserSessionId(effectiveTabId.value) ?? '');
const session = computed(() => (sessionId.value ? browserStore.sessions[sessionId.value] : undefined));
const isActive = computed(() => props.pane.activeId === effectiveTabId.value);
const isHttps = computed(() => (session.value?.url ?? '').startsWith('https://'));

const addressInput = ref('');
const viewportEl = ref<HTMLElement | null>(null);
const localError = ref('');
const overlayObscured = ref(false);

let resizeObserver: ResizeObserver | undefined;
let overlayObserver: MutationObserver | undefined;
let syncRaf: number | undefined;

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
  return isActive.value && !overlayObscured.value;
}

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

async function submitAddress() {
  const id = sessionId.value;
  if (!id) return;
  localError.value = '';
  try {
    const updated = await browserStore.navigate(id, addressInput.value);
    addressInput.value = updated.url;
    scheduleSync();
  } catch (cause) {
    localError.value = cause instanceof Error ? cause.message : String(cause);
  }
}

function goBack() {
  if (!sessionId.value) return;
  void browserStore.goBack(sessionId.value).catch((cause) => {
    localError.value = cause instanceof Error ? cause.message : String(cause);
  });
}

function goForward() {
  if (!sessionId.value) return;
  void browserStore.goForward(sessionId.value).catch((cause) => {
    localError.value = cause instanceof Error ? cause.message : String(cause);
  });
}

function reloadPage() {
  if (!sessionId.value) return;
  void browserStore.reload(sessionId.value).catch((cause) => {
    localError.value = cause instanceof Error ? cause.message : String(cause);
  });
}

function openInSystemBrowser() {
  const url = session.value?.url;
  if (!url || url === 'about:blank') return;
  void openExternalUrl(url).catch(() => {});
}

function openAnotherBrowserTab() {
  const created = browserStore.prepareSession();
  workbenchStore.openResourceTab?.(browserTabId(created.id));
}

watch(
  () => session.value?.url,
  (nextUrl) => {
    if (nextUrl && nextUrl !== addressInput.value) {
      addressInput.value = nextUrl;
    }
  },
  { immediate: true },
);

watch(isActive, () => {
  scheduleSync();
});

onMounted(async () => {
  if (sessionId.value && !browserStore.sessions[sessionId.value]) {
    browserStore.prepareSession({ id: sessionId.value });
  }
  addressInput.value = session.value?.url ?? '';

  overlayObscured.value = detectVisibleOverlay();
  overlayObserver = new MutationObserver(() => refreshOverlayState());
  overlayObserver.observe(doc.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['style', 'class', 'hidden', 'data-surface-role', 'role'],
  });

  if (viewportEl.value) {
    resizeObserver = new ResizeObserver(() => scheduleSync());
    resizeObserver.observe(viewportEl.value);
  }
  win.addEventListener('resize', scheduleSync);

  await nextTick();
  scheduleSync();
});

onBeforeUnmount(() => {
  if (syncRaf !== undefined) win.cancelAnimationFrame(syncRaf);
  win.removeEventListener('resize', scheduleSync);
  resizeObserver?.disconnect();
  overlayObserver?.disconnect();
  const id = sessionId.value;
  if (id && session.value?.mounted) {
    void browserStore.setBounds(id, { x: 0, y: 0, width: 0, height: 0 }, false).catch(() => {});
  }
});
</script>

<template>
  <section
    class="tano-browser-view"
    data-autp-id="browser-view"
    :aria-label="session ? `${t('内置浏览器')} ${session.title}` : t('内置浏览器')"
  >
    <header class="tano-browser-toolbar">
      <div class="tano-browser-nav">
        <button
          type="button"
          class="icon-button tano-browser-btn"
          data-autp-id="browser-back"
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
          :aria-label="t('刷新')"
          :data-tooltip="t('刷新')"
          @click="reloadPage"
        >
          <RotateCw :size="14" :stroke-width="1.8" aria-hidden="true" />
        </button>
      </div>

      <form class="tano-browser-address-form" @submit.prevent="submitAddress">
        <Lock v-if="isHttps" class="tano-browser-scheme-icon" :size="13" aria-hidden="true" />
        <Globe v-else class="tano-browser-scheme-icon" :size="13" aria-hidden="true" />
        <input
          v-model="addressInput"
          class="tano-browser-address-input"
          data-autp-id="browser-address"
          type="text"
          spellcheck="false"
          autocomplete="off"
          :placeholder="t('输入网址并按 Enter 访问…')"
          :aria-label="t('网页地址')"
        />
      </form>

      <div class="tano-browser-actions">
        <button
          type="button"
          class="icon-button tano-browser-btn"
          data-autp-id="browser-open-external"
          :aria-label="t('在系统浏览器中打开')"
          :data-tooltip="t('在系统浏览器中打开')"
          @click="openInSystemBrowser"
        >
          <ExternalLink :size="14" :stroke-width="1.7" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="icon-button tano-browser-btn"
          data-autp-id="browser-new"
          :aria-label="t('新建网页')"
          :data-tooltip="t('新建网页')"
          @click="openAnotherBrowserTab"
        >
          <Plus :size="14" :stroke-width="1.8" aria-hidden="true" />
        </button>
      </div>
    </header>

    <p v-if="localError || session?.error || browserStore.error" class="tano-browser-error" role="alert">
      {{ localError || session?.error || browserStore.error }}
    </p>

    <div ref="viewportEl" class="tano-browser-viewport">
      <div v-if="overlayObscured" class="tano-browser-placeholder">
        <Globe :size="20" :stroke-width="1.5" aria-hidden="true" />
        <span>{{ t('弹窗打开时已暂时隐藏网页视图') }}</span>
      </div>
      <div v-else-if="!session?.mounted" class="tano-browser-placeholder">
        <Globe :size="20" :stroke-width="1.5" aria-hidden="true" />
        <span>{{ t('正在准备网页视图…') }}</span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.tano-browser-view {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--surface, var(--bg));
  color: var(--text);
}

.tano-browser-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--border);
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

.tano-browser-address-form {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
  height: 28px;
  padding: 0 10px;
  border-radius: 6px;
  background: var(--bg);
  border: 1px solid var(--border);
}

.tano-browser-address-form:focus-within {
  border-color: var(--accent);
}

.tano-browser-scheme-icon {
  color: var(--muted);
  flex-shrink: 0;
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

.tano-browser-error {
  margin: 0;
  padding: 6px 12px;
  font-size: 12px;
  color: var(--danger, #ef4444);
  border-bottom: 1px solid var(--border);
}

.tano-browser-viewport {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg);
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
