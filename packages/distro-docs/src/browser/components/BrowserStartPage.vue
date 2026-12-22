<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import { ArrowRight, Globe, Plus, X } from 'lucide-vue-next';
import { vSurfaceMotion } from '@tano.page/editor/surface-motion';
import ModalBackdrop from '@tano.page/workbench/components/ModalBackdrop.vue';
import { t } from '@tano.page/workbench/i18n';
import tanoLogoUrl from '@tano.page/workbench/assets/tano-logo.svg';
import { useWindowContext } from '@tano.page/workbench/windows/context';
import SearchEngineIcon from './SearchEngineIcon.vue';
import { useBrowserStore } from '../store';
import {
  extractBrowserHostTitle,
  resolveBrowserInput,
  type BrowserSearchEngineId,
  type BrowserShortcut,
} from '../types';

const props = defineProps<{
  activeEngineLabel: string;
  engineMenuOpen: boolean;
}>();

const emit = defineEmits<{
  navigate: [input: string];
  'open-engine-menu': [event: MouseEvent];
}>();

const { document: doc } = useWindowContext();
const browserStore = useBrowserStore();
const searchInput = ref('');
const searchInputEl = ref<HTMLInputElement | null>(null);

const addingShortcut = ref(false);
const shortcutName = ref('');
const shortcutUrl = ref('');
const shortcutError = ref('');
const shortcutUrlInputEl = ref<HTMLInputElement | null>(null);

const searchResolution = computed(() =>
  resolveBrowserInput(searchInput.value, browserStore.searchEngineId),
);
const searchIsUrl = computed(
  () =>
    searchInput.value.trim().length > 0 &&
    searchResolution.value.ok &&
    searchResolution.value.kind === 'url',
);

const MONOGRAM_COLORS = [
  '#2563EB',
  '#0D9488',
  '#7C3AED',
  '#D97706',
  '#DB2777',
  '#059669',
  '#4F46E5',
  '#DC2626',
];

function shortcutHost(url: string): string {
  return extractBrowserHostTitle(url).toLowerCase().replace(/^www\./, '');
}

function knownEngineIcon(url: string): BrowserSearchEngineId | null {
  const host = shortcutHost(url);
  if (host === 'google.com' || host.endsWith('.google.com')) return 'google';
  if (host === 'bing.com' || host.endsWith('.bing.com')) return 'bing';
  if (host === 'baidu.com' || host.endsWith('.baidu.com')) return 'baidu';
  if (host === 'duckduckgo.com' || host.endsWith('.duckduckgo.com')) return 'duckduckgo';
  return null;
}

function knownSiteBrand(url: string): 'github' | 'wikipedia' | 'youtube' | 'bilibili' | 'tano' | null {
  const host = shortcutHost(url);
  if (host === 'github.com' || host.endsWith('.github.com')) return 'github';
  if (host === 'wikipedia.org' || host.endsWith('.wikipedia.org')) return 'wikipedia';
  if (host === 'youtube.com' || host.endsWith('.youtube.com')) return 'youtube';
  if (host === 'bilibili.com' || host.endsWith('.bilibili.com')) return 'bilibili';
  if (host === 'tano.page' || host.endsWith('.tano.page')) return 'tano';
  return null;
}

function shortcutInitial(item: BrowserShortcut): string {
  const source = item.title.trim() || shortcutHost(item.url);
  return (source.charAt(0) || '?').toUpperCase();
}

function shortcutAccent(item: BrowserShortcut): string {
  const key = shortcutHost(item.url) || item.title;
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  }
  return MONOGRAM_COLORS[hash % MONOGRAM_COLORS.length];
}

function submitSearch() {
  if (!searchInput.value.trim()) return;
  emit('navigate', searchInput.value);
  searchInput.value = '';
}

function openShortcut(url: string) {
  emit('navigate', url);
}

function removeShortcut(id: string) {
  browserStore.removeShortcut(id);
}

async function openAddShortcut() {
  addingShortcut.value = true;
  shortcutName.value = '';
  shortcutUrl.value = '';
  shortcutError.value = '';
  await nextTick();
  shortcutUrlInputEl.value?.focus();
}

function cancelAddShortcut() {
  addingShortcut.value = false;
  shortcutError.value = '';
}

function submitAddShortcut() {
  shortcutError.value = '';
  try {
    browserStore.addShortcut(shortcutName.value, shortcutUrl.value);
    addingShortcut.value = false;
    shortcutName.value = '';
    shortcutUrl.value = '';
  } catch (cause) {
    shortcutError.value = cause instanceof Error ? cause.message : String(cause);
  }
}

function focusSearch() {
  searchInputEl.value?.focus();
}

defineExpose({ focusSearch });
</script>

<template>
  <div class="tano-start-page" data-autp-id="browser-blank-page">
    <div class="tano-start-inner">
      <div class="tano-start-brand" aria-hidden="true">
        <img :src="tanoLogoUrl" class="tano-start-logo" alt="" draggable="false" />
        <span class="tano-start-wordmark">Tano</span>
      </div>

      <form class="tano-start-search" @submit.prevent="submitSearch">
        <Globe
          v-if="searchIsUrl"
          class="tano-start-search-globe"
          :size="18"
          :stroke-width="1.8"
          aria-hidden="true"
        />
        <button
          v-else
          type="button"
          class="tano-browser-engine-trigger tano-start-engine-trigger"
          :class="{ 'is-open': props.engineMenuOpen }"
          data-autp-id="browser-blank-engine-trigger"
          aria-haspopup="menu"
          :aria-expanded="props.engineMenuOpen"
          :aria-label="t('切换搜索引擎（当前：{0}）', [props.activeEngineLabel])"
          :data-tooltip="t('切换搜索引擎（当前：{0}）', [props.activeEngineLabel])"
          @mousedown.prevent
          @click="emit('open-engine-menu', $event)"
        >
          <SearchEngineIcon :engine-id="browserStore.searchEngineId" :size="19" />
        </button>

        <input
          ref="searchInputEl"
          v-model="searchInput"
          class="tano-start-search-input"
          data-autp-id="browser-blank-search"
          type="text"
          spellcheck="false"
          autocomplete="off"
          :placeholder="t('使用 {0} 搜索，或输入网址…', [props.activeEngineLabel])"
          :aria-label="t('搜索或输入网址')"
        />

        <button
          v-if="searchInput.trim()"
          type="submit"
          class="tano-start-search-submit"
          data-autp-id="browser-blank-submit"
          :aria-label="searchIsUrl ? t('访问网址') : t('搜索')"
        >
          <ArrowRight :size="16" :stroke-width="2" aria-hidden="true" />
        </button>
      </form>

      <div class="tano-start-shortcuts tano-start-shortcuts-grid" data-autp-id="browser-shortcuts">
        <div
          v-for="item in browserStore.shortcuts"
          :key="item.id"
          class="tano-start-tile-wrap"
        >
          <button
            type="button"
            class="tano-start-tile"
            :data-autp-id="`browser-shortcut-${item.id}`"
            :title="item.url"
            @click="openShortcut(item.url)"
          >
            <span class="tano-start-tile-card" aria-hidden="true">
              <SearchEngineIcon
                v-if="knownEngineIcon(item.url)"
                :engine-id="knownEngineIcon(item.url)!"
                :size="26"
              />
              <img
                v-else-if="knownSiteBrand(item.url) === 'tano'"
                :src="tanoLogoUrl"
                class="tano-start-tile-img"
                alt=""
                draggable="false"
              />
              <!-- GitHub -->
              <svg
                v-else-if="knownSiteBrand(item.url) === 'github'"
                width="26"
                height="26"
                viewBox="0 0 24 24"
                fill="currentColor"
                class="tano-start-brand-github"
              >
                <path
                  d="M12 2C6.48 2 2 6.58 2 12.26c0 4.53 2.87 8.37 6.84 9.73.5.09.68-.22.68-.49 0-.24-.01-.87-.01-1.71-2.78.62-3.37-1.37-3.37-1.37-.45-1.18-1.11-1.5-1.11-1.5-.91-.64.07-.63.07-.63 1 .07 1.53 1.06 1.53 1.06.9 1.57 2.36 1.12 2.94.86.09-.67.35-1.12.63-1.38-2.22-.26-4.56-1.14-4.56-5.07 0-1.12.39-2.03 1.03-2.75-.1-.26-.45-1.3.1-2.71 0 0 .84-.27 2.75 1.05A9.3 9.3 0 0 1 12 6.84c.85 0 1.71.12 2.51.35 1.91-1.32 2.75-1.05 2.75-1.05.55 1.41.2 2.45.1 2.71.64.72 1.03 1.63 1.03 2.75 0 3.94-2.34 4.81-4.57 5.06.36.32.68.94.68 1.9 0 1.37-.01 2.47-.01 2.81 0 .27.18.59.69.49A10.25 10.25 0 0 0 22 12.26C22 6.58 17.52 2 12 2Z"
                />
              </svg>
              <!-- Wikipedia -->
              <svg
                v-else-if="knownSiteBrand(item.url) === 'wikipedia'"
                width="26"
                height="26"
                viewBox="0 0 24 24"
                fill="none"
              >
                <circle cx="12" cy="12" r="10.5" fill="var(--surface, #f3f4f6)" stroke="var(--line, #e5e7eb)" />
                <text
                  x="12"
                  y="16.2"
                  text-anchor="middle"
                  font-family="Georgia, 'Times New Roman', serif"
                  font-size="13.5"
                  font-weight="700"
                  fill="var(--text, #1f2937)"
                >
                  W
                </text>
              </svg>
              <!-- YouTube -->
              <svg
                v-else-if="knownSiteBrand(item.url) === 'youtube'"
                width="27"
                height="27"
                viewBox="0 0 24 24"
                fill="none"
              >
                <rect x="2" y="5" width="20" height="14" rx="4.2" fill="#FF0000" />
                <path d="M10 9.2 15.6 12 10 14.8V9.2Z" fill="#FFFFFF" />
              </svg>
              <!-- Bilibili -->
              <svg
                v-else-if="knownSiteBrand(item.url) === 'bilibili'"
                width="26"
                height="26"
                viewBox="0 0 24 24"
                fill="none"
              >
                <path
                  d="M7.5 4.2 10 6.8h4l2.5-2.6"
                  stroke="#FB7299"
                  stroke-width="1.8"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
                <rect x="3" y="6.8" width="18" height="12.6" rx="3.4" fill="#FB7299" />
                <rect x="5.4" y="9" width="13.2" height="8.2" rx="1.8" fill="#FFFFFF" />
                <rect x="8.2" y="11.4" width="2" height="3.2" rx="1" fill="#FB7299" />
                <rect x="13.8" y="11.4" width="2" height="3.2" rx="1" fill="#FB7299" />
              </svg>
              <!-- Custom site monogram -->
              <span
                v-else
                class="tano-start-tile-monogram"
                :style="{ background: shortcutAccent(item) }"
              >
                {{ shortcutInitial(item) }}
              </span>
            </span>
            <span class="tano-start-tile-label">{{ item.title }}</span>
          </button>

          <button
            type="button"
            class="tano-start-tile-remove"
            :data-autp-id="`browser-shortcut-remove-${item.id}`"
            :aria-label="t('移除快捷方式')"
            @click.stop="removeShortcut(item.id)"
          >
            <X :size="11" :stroke-width="2.2" aria-hidden="true" />
          </button>
        </div>

        <div class="tano-start-tile-wrap">
          <button
            type="button"
            class="tano-start-tile is-add"
            data-autp-id="browser-shortcut-add"
            @click="openAddShortcut"
          >
            <span class="tano-start-tile-card is-add-card" aria-hidden="true">
              <Plus :size="20" :stroke-width="1.8" />
            </span>
            <span class="tano-start-tile-label">{{ t('添加快捷方式') }}</span>
          </button>
        </div>
      </div>

      <Teleport :to="doc.body">
        <ModalBackdrop
          v-if="addingShortcut"
          v-surface-motion="'BrowserStartPage:shortcut'"
          @close="cancelAddShortcut"
          @keydown.esc.stop.prevent="cancelAddShortcut"
        >
          <section
            class="modal workbench-modal-surface tano-form tano-start-shortcut-dialog"
            data-surface-role="dialog"
            data-autp-id="browser-shortcut-form"
            role="dialog"
            aria-modal="true"
            :aria-label="t('添加快捷方式')"
          >
            <header>
              <h2>{{ t('添加快捷方式') }}</h2>
              <button
                type="button"
                class="icon-button tano-start-dialog-close"
                :aria-label="t('关闭')"
                @click="cancelAddShortcut"
              >
                <X :size="16" :stroke-width="1.8" aria-hidden="true" />
              </button>
            </header>

            <form class="tano-start-dialog-form" @submit.prevent="submitAddShortcut">
              <div class="tano-start-dialog-field">
                <label for="tano-shortcut-name">{{ t('名称') }}</label>
                <input
                  id="tano-shortcut-name"
                  v-model="shortcutName"
                  data-autp-id="browser-shortcut-name-input"
                  type="text"
                  autocomplete="off"
                  :placeholder="t('名称（可选）')"
                />
              </div>

              <div class="tano-start-dialog-field">
                <label for="tano-shortcut-url">{{ t('网址') }}</label>
                <input
                  id="tano-shortcut-url"
                  ref="shortcutUrlInputEl"
                  v-model="shortcutUrl"
                  data-autp-id="browser-shortcut-url-input"
                  type="text"
                  spellcheck="false"
                  autocomplete="off"
                  required
                  :placeholder="t('网址，如 https://example.com')"
                />
              </div>

              <p v-if="shortcutError" class="form-error tano-start-dialog-error" role="alert">
                {{ shortcutError }}
              </p>

              <div class="modal-actions tano-start-dialog-actions">
                <button
                  type="button"
                  class="secondary-button"
                  @click="cancelAddShortcut"
                >
                  {{ t('取消') }}
                </button>
                <button
                  type="submit"
                  class="primary-button"
                  data-autp-id="browser-shortcut-save"
                  :disabled="!shortcutUrl.trim()"
                >
                  {{ t('添加') }}
                </button>
              </div>
            </form>
          </section>
        </ModalBackdrop>
      </Teleport>
    </div>
  </div>
</template>

<style scoped>
.tano-start-page {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-start;
  width: 100%;
  height: 100%;
  overflow-y: auto;
  padding: clamp(56px, 13vh, 132px) 24px 48px;
  box-sizing: border-box;
  background: var(--paper, var(--bg));
}

.tano-start-inner {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: min(760px, 100%);
  gap: 28px;
}

.tano-start-brand {
  display: inline-flex;
  align-items: center;
  gap: 12px;
  user-select: none;
}

.tano-start-logo {
  width: 40px;
  height: 40px;
  object-fit: contain;
}

.tano-start-wordmark {
  font-size: 30px;
  font-weight: 700;
  letter-spacing: -0.025em;
  line-height: 1;
  color: var(--text);
}

.tano-start-search {
  display: flex;
  align-items: center;
  gap: 10px;
  width: min(580px, 100%);
  height: 50px;
  padding: 0 10px 0 14px;
  border-radius: 999px;
  background: var(--surface-raised, var(--paper, #fff));
  border: 1px solid var(--line, var(--border));
  box-shadow:
    0 2px 8px rgba(0, 0, 0, 0.045),
    0 8px 24px rgba(0, 0, 0, 0.04);
  box-sizing: border-box;
  transition:
    border-color 0.16s ease,
    box-shadow 0.16s ease;
}

.tano-start-search:focus-within {
  border-color: var(--accent);
  box-shadow:
    0 3px 12px rgba(0, 0, 0, 0.06),
    0 10px 28px rgba(0, 0, 0, 0.05);
}

.tano-start-search-globe {
  flex-shrink: 0;
  margin-left: 4px;
  color: var(--muted);
}

.tano-start-engine-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: none;
  border-radius: 999px;
  background: transparent;
  cursor: pointer;
  flex-shrink: 0;
}

.tano-start-engine-trigger:hover,
.tano-start-engine-trigger.is-open {
  background: var(--hover);
}

.tano-start-search-input {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  color: var(--text);
  font-size: 14.5px;
  outline: none;
}

.tano-start-search-input::placeholder {
  color: var(--muted);
}

.tano-start-search-submit {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 32px;
  height: 32px;
  padding: 0;
  border: none;
  border-radius: 999px;
  background: var(--hover);
  color: var(--text);
  cursor: pointer;
}

.tano-start-search-submit:hover {
  background: var(--accent);
  color: #fff;
}

.tano-start-shortcuts-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, 84px);
  justify-content: center;
  gap: 14px 8px;
  width: 100%;
  max-width: 740px;
  padding-top: 6px;
}

.tano-start-tile-wrap {
  position: relative;
  width: 84px;
}

.tano-start-tile {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 2px;
  border: none;
  border-radius: 12px;
  background: transparent;
  color: var(--text);
  cursor: pointer;
}

.tano-start-tile:hover .tano-start-tile-card {
  transform: translateY(-2px);
  box-shadow:
    0 4px 12px rgba(0, 0, 0, 0.08),
    0 1px 3px rgba(0, 0, 0, 0.05);
}

.tano-start-tile-card {
  display: grid;
  place-items: center;
  width: 56px;
  height: 56px;
  border-radius: 14px;
  background: var(--surface-raised, var(--paper, #fff));
  border: 1px solid var(--line, var(--border));
  box-shadow:
    0 2px 6px rgba(0, 0, 0, 0.045),
    0 1px 2px rgba(0, 0, 0, 0.03);
  transition:
    transform 0.16s ease,
    box-shadow 0.16s ease,
    background-color 0.16s ease;
}

.tano-start-tile-card.is-add-card {
  background: var(--surface, var(--hover));
  border-style: dashed;
  box-shadow: none;
  color: var(--muted);
}

.tano-start-tile.is-add:hover .tano-start-tile-card.is-add-card {
  background: var(--hover);
  color: var(--text);
  box-shadow: none;
}

.tano-start-tile-img {
  width: 26px;
  height: 26px;
  object-fit: contain;
}

.tano-start-brand-github {
  color: var(--text);
}

.tano-start-tile-monogram {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border-radius: 9px;
  color: #fff;
  font-size: 14px;
  font-weight: 600;
  line-height: 1;
}

.tano-start-tile-label {
  width: 100%;
  font-size: 12px;
  line-height: 16px;
  color: var(--text-secondary, var(--text));
  text-align: center;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tano-start-tile-remove {
  position: absolute;
  top: 2px;
  right: 4px;
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 1px solid var(--line, var(--border));
  border-radius: 999px;
  background: var(--surface-raised, var(--paper, #fff));
  color: var(--muted);
  cursor: pointer;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.12s ease;
}

.tano-start-tile-wrap:hover .tano-start-tile-remove,
.tano-start-tile-remove:focus-visible {
  opacity: 1;
  pointer-events: auto;
}

.tano-start-tile-remove:hover {
  color: var(--text);
  background: var(--hover);
}

.tano-start-shortcut-dialog {
  width: min(400px, 100%);
  padding: 20px 22px 22px;
  box-sizing: border-box;
}

.tano-start-shortcut-dialog > header {
  margin-bottom: 16px;
}

.tano-start-shortcut-dialog > header h2 {
  font-size: 16px;
  font-weight: 600;
}

.tano-start-dialog-close {
  width: 28px;
  height: 28px;
  color: var(--muted);
}

.tano-start-dialog-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.tano-start-dialog-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.tano-start-dialog-field label {
  margin-bottom: 0;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-secondary);
}

.tano-start-dialog-error {
  margin: 0;
}

.tano-start-dialog-actions {
  margin-top: 6px;
  gap: 8px;
}

.tano-start-dialog-actions .secondary-button,
.tano-start-dialog-actions .primary-button {
  height: 32px;
  padding: 0 14px;
  font-size: 13px;
}
</style>
