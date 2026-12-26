<script setup lang="ts">
import { useWindowContext } from '../../windows/context';
const { window, document } = useWindowContext();

import { vSurfaceMotion } from '../../../../primitives/surface-motion';
import { t } from '../../../../i18n/i18n';
import { vEnterStagger } from '../../layout/enter-stagger';
import { vScrollFade } from '../../layout/scroll-fade';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type Component } from 'vue';
import { getActivePinia } from 'pinia';
import {
  ArrowDown,
  ArrowUp,
  CornerDownLeft,
  FilePlus2,
  FileText,
  LoaderCircle,
  Search,
  X,
  Table2,
} from 'lucide-vue-next';
import { basename, isMarkdown, isDataTableFilePath, isWorkspaceInternalPath } from '@tano.page/protocol';
import type { FileEntry } from '@tano.page/protocol';
import { useWorkbenchStore, type NewTabPickerStorePort } from '../../../../shell/contracts/workbench-store';
import { useWorkbenchContributions } from '../../../../shell/contributions/registry';
import type { WorkbenchCommand } from '../../navigation/command-palette';
import { tableFileId } from '../../navigation/view-tabs';
import { vUiNode } from '../../../../ui-tree/vue';
import { recordHelpCompleted } from '../../../../help/help-checklist';

type SearchResultEntry = FileEntry & { preview: string };
type HighlightPart = { text: string; matched: boolean };

const props = withDefaults(
  defineProps<{
    dataTables?: boolean;
    showCreateActions?: boolean;
    query?: string;
    searchResults?: SearchResultEntry[];
    searching?: boolean;
    searchError?: string;
    searchHighlightParts?: (text: string) => HighlightPart[];
    modalId?: 'newTab' | 'search';
  }>(),
  {
    dataTables: true,
    showCreateActions: true,
    searchResults: () => [],
    searching: false,
    searchError: '',
    modalId: 'newTab',
  },
);
const emit = defineEmits<{
  close: [];
  'new-document': [];
  'new-table': [];
  'update:query': [value: string];
  'opened-search-result': [file: FileEntry];
}>();
const store = useWorkbenchStore<NewTabPickerStorePort>();
const activePinia = getActivePinia();
const contributions = activePinia ? useWorkbenchContributions(activePinia) : undefined;
const localQuery = ref(props.query ?? '');
watch(
  () => props.query,
  (value) => {
    if (value !== undefined && value !== localQuery.value) localQuery.value = value;
  },
);
const query = computed({
  get: () => (props.query !== undefined ? props.query : localQuery.value),
  set: (value: string) => {
    localQuery.value = value;
    emit('update:query', value);
  },
});
const input = ref<HTMLInputElement>();
const list = ref<HTMLElement>();
const selected = ref(0);
const opening = ref(false);
const error = ref('');
const previousFocus = document.activeElement as HTMLElement | null;
const title = (path: string) => basename(path).replace(/(\.table\.json|\.(md|markdown))$/i, '');
const dirPath = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
const openIds = computed(
  () => new Set(store.tabs.map((tab) => (tab.id.startsWith('table:') ? tableFileId(tab.id) : tab.id))),
);
const matches = computed(() => {
  const terms = query.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return (store.workspace?.files ?? [])
    .filter(
      (file) =>
        file.kind === 'file' &&
        (isMarkdown(file.path) || (props.dataTables && isDataTableFilePath(file.path))) &&
        !isWorkspaceInternalPath(file.path) &&
        terms.every((term) => file.path.toLocaleLowerCase().includes(term)),
    )
    .sort(
      (a, b) =>
        Number(openIds.value.has(b.id)) - Number(openIds.value.has(a.id)) ||
        b.modified - a.modified ||
        a.path.localeCompare(b.path, 'zh-CN'),
    );
});
const contentMatches = computed<SearchResultEntry[]>(() => {
  if (!query.value.trim() || !props.searchResults.length) return [];
  const instantIds = new Set(matches.value.slice(0, 60).map((file) => file.id));
  return props.searchResults.filter((hit) => !instantIds.has(hit.id));
});
function highlightParts(text: string): HighlightPart[] {
  if (!text || !query.value.trim()) return [{ text, matched: false }];
  if (props.searchHighlightParts) return props.searchHighlightParts(text);
  const terms = query.value
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!terms.length) return [{ text, matched: false }];
  const pattern = new RegExp(terms.join('|'), 'giu');
  const parts: HighlightPart[] = [];
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > cursor) parts.push({ text: text.slice(cursor, match.index), matched: false });
    parts.push({ text: match[0], matched: true });
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), matched: false });
  return parts.length ? parts : [{ text, matched: false }];
}
type Choice = {
  id: string;
  label: string;
  group: string;
  file?: FileEntry;
  preview?: string;
  icon?: Component;
  run?: () => void | Promise<void>;
};
const contributedNewTabActions = computed<Choice[]>(() => {
  if (!props.showCreateActions || !contributions) return [];
  const terms = query.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return contributions
    .entries('commands')
    .filter((entry): entry is WorkbenchCommand & { placement: 'new-tab'; icon?: Component } =>
      entry.placement === 'new-tab' && 'run' in entry && typeof entry.run === 'function',
    )
    .filter((entry) => entry.available !== false)
    .filter((entry) => {
      if (!terms.length) return true;
      const haystack = `${entry.label} ${entry.keywords ?? ''}`.toLocaleLowerCase();
      return terms.every((term) => haystack.includes(term));
    })
    .map((entry) => ({
      id: `cmd:${entry.id}`,
      label: entry.label,
      group: '',
      icon: entry.icon,
      run: async () => {
        // DOM events can arrive after withdrawal and before Vue patches the list.
        if (entry.available === false || !contributions.entries('commands').includes(entry)) {
          throw new Error(t('命令已不可用'));
        }
        await entry.run();
      },
    }));
});
const builtinCreateActions = computed<Choice[]>(() => {
  if (!props.showCreateActions || store.workspace?.readOnly) return [];
  const terms = query.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const actions: Array<{ id: string; label: string; keywords: string }> = [
    { id: 'create', label: t('新建文档'), keywords: 'new document doc markdown' },
    ...(props.dataTables
      ? [{ id: 'create-table', label: t('新建数据表'), keywords: 'new table data' }]
      : []),
  ];
  return actions
    .filter((action) => {
      if (!terms.length) return true;
      const haystack = `${action.label} ${action.keywords}`.toLocaleLowerCase();
      return terms.every((term) => haystack.includes(term));
    })
    .map((action) => ({ id: action.id, label: action.label, group: '' }));
});
const choices = computed<Choice[]>(() => [
  ...builtinCreateActions.value,
  ...contributedNewTabActions.value,
  ...matches.value.slice(0, 60).map((file) => ({
    id: `file-${file.id}`,
    label: title(file.path),
    file,
    group: query.value.trim() ? t('标题与路径') : openIds.value.has(file.id) ? t('已打开') : t('最近修改'),
  })),
  ...contentMatches.value.map((hit) => ({
    id: `content-${hit.id}`,
    label: title(hit.path),
    file: hit,
    preview: hit.preview,
    group: t('正文内容'),
  })),
]);

watch(
  query,
  () => {
    selected.value = query.value.trim()
      ? Math.max(
          0,
          choices.value.findIndex((choice) => !!choice.file),
        )
      : 0;
  },
  { immediate: true },
);
watch(choices, (next) => {
  if (!next.length) {
    selected.value = 0;
    return;
  }
  if (selected.value >= next.length) {
    selected.value = next.length - 1;
    return;
  }
  if (query.value.trim() && !next[selected.value]?.file) {
    const firstFile = next.findIndex((choice) => !!choice.file);
    if (firstFile >= 0) selected.value = firstFile;
  }
});
watch(
  () => store.workspace?.id,
  () => emit('close'),
);
onMounted(() => input.value?.focus());
onBeforeUnmount(() => {
  if (previousFocus?.isConnected) previousFocus.focus();
});

async function choose(choice: Choice) {
  if (opening.value || store.busy) return;
  if (choice.run) {
    opening.value = true;
    error.value = '';
    try {
      await choice.run();
      emit('close');
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : String(cause);
    } finally {
      opening.value = false;
    }
    return;
  }
  if (!choice.file) {
    if (choice.id === 'create-table') emit('new-table');
    else emit('new-document');
    return;
  }
  opening.value = true;
  error.value = '';
  try {
    if (choice.file) await store.openFile(choice.file);
    if (
      store.activeId ===
      (choice.file && isDataTableFilePath(choice.file.path)
        ? `table:${choice.file.id}`
        : choice.file?.id)
    ) {
      if (query.value.trim()) {
        recordHelpCompleted('find');
        emit('opened-search-result', choice.file);
      }
      emit('close');
    } else error.value = store.fatal || t('无法打开此内容，请重试。');
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    opening.value = false;
  }
}

async function onSearchKeydown(event: KeyboardEvent) {
  if (event.isComposing) return;
  if (event.key === 'Enter') {
    event.preventDefault();
    const choice = choices.value[selected.value];
    if (choice) await choose(choice);
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    if (!choices.value.length) return;
    selected.value =
      (selected.value + (event.key === 'ArrowDown' ? 1 : -1) + choices.value.length) %
      choices.value.length;
    await nextTick();
    list.value?.querySelector('.new-tab-choice-selected')?.scrollIntoView({ block: 'nearest' });
  }
}

</script>

<template>
  <Teleport :to="document.body">
    <div v-surface-motion="'NewTabPicker:0'"
      class="new-tab-backdrop" data-surface-role="backdrop"
      @mousedown.self="emit('close')"
      @keydown.esc.stop.prevent="emit('close')"
    >
      <!-- Rows enter once as the dialog opens; filtering never replays it. -->
      <section v-enter-stagger="{ items: '.new-tab-group, .new-tab-choice, .new-tab-empty', delay: 40, step: 20 }"
        v-ui-node="{
          id: `modal:${modalId}`,
          parent: 'modals',
          kind: 'modal',
          label: t('搜索或打开文档'),
          ariaFallback: { maxControls: 25 },
          actions: [
            {
              name: 'close',
              description: t('关闭搜索面板'),
              risk: 'reversible',
              run: () => {
                emit('close');
                return { message: t('已关闭搜索面板') };
              },
            },
          ],
        }"
        class="new-tab-picker" data-surface-role="dialog" role="dialog" aria-modal="true" :aria-label="t('搜索或打开文档')">
        <div class="new-tab-search">
          <label class="new-tab-field">
          <Search :size="15" :stroke-width="1.8" aria-hidden="true" />
          <input
            ref="input"
            v-model="query"
            data-view-search-input
            :placeholder="showCreateActions ? t('搜索文档、正文或新建…') : t('搜索文件名、路径或正文…')"
            :aria-label="t('搜索文档标题、路径或正文')"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls="new-tab-choices"
            :aria-activedescendant="choices[selected] ? `new-tab-choice-${selected}` : undefined"
            autocomplete="off"
            spellcheck="false"
            @keydown="onSearchKeydown"
          />
          </label>
          <button
            type="button"
            class="new-tab-close"
            :aria-label="t('关闭打开文件面板')"
            :data-tooltip="t('关闭')"
            data-tooltip-shortcut="Escape"
            @click="emit('close')"
          >
            <X :size="15" aria-hidden="true" />
          </button>
        </div>
        <div
          id="new-tab-choices"
          ref="list"
          v-scroll-fade
          class="new-tab-choices"
          role="listbox"
          :aria-label="t('选择要打开的文档')"
          :aria-busy="opening"
        >
          <template v-for="(choice, index) in choices" :key="choice.id">
            <div
              v-if="choice.group && choice.group !== choices[index - 1]?.group"
              class="new-tab-group"
              role="presentation"
            >
              {{ choice.group }}
            </div>
            <button
              :id="`new-tab-choice-${index}`"
              class="new-tab-choice"
              :class="{
                'new-tab-choice-selected': selected === index,
                'new-tab-choice-with-preview': !!choice.preview,
              }"
              type="button"
              role="option"
              :aria-selected="selected === index"
              :disabled="opening || store.busy"
              :data-tooltip="choice.file?.path"
              @pointermove="selected = index"
              @focus="selected = index"
              @click="choose(choice)"
            >
              <span class="new-tab-choice-main">
                <component
                  :is="
                    choice.icon
                      ? choice.icon
                      : choice.id === 'create-table' || (choice.file && isDataTableFilePath(choice.file.path))
                        ? Table2
                        : choice.file
                          ? FileText
                          : FilePlus2
                  "
                  :size="16"
                  :stroke-width="1.7"
                  aria-hidden="true"
                />
                <span class="new-tab-choice-title"
                  ><template v-if="query.trim() && choice.file"
                    ><template v-for="(part, partIndex) in highlightParts(choice.label)" :key="partIndex"
                      ><mark v-if="part.matched">{{ part.text }}</mark
                      ><template v-else>{{ part.text }}</template></template
                    ></template
                  ><template v-else>{{ choice.label }}</template></span
                >
                <span class="new-tab-choice-path"
                  ><template v-if="query.trim() && choice.file"
                    ><template v-for="(part, partIndex) in highlightParts(dirPath(choice.file.path))" :key="partIndex"
                      ><mark v-if="part.matched">{{ part.text }}</mark
                      ><template v-else>{{ part.text }}</template></template
                    ></template
                  ><template v-else>{{ choice.file ? dirPath(choice.file.path) : '' }}</template></span
                >
                <!-- Outside search the 已打开 group heading already says this. -->
                <span v-if="query.trim() && choice.file && openIds.has(choice.file.id)" class="new-tab-open-label"
                  >{{ t('已打开') }}</span
                >
                <CornerDownLeft class="new-tab-enter" :size="13" aria-hidden="true" />
              </span>
              <span v-if="choice.preview" class="new-tab-choice-preview"
                ><template v-for="(part, partIndex) in highlightParts(choice.preview)" :key="partIndex"
                  ><mark v-if="part.matched">{{ part.text }}</mark
                  ><template v-else>{{ part.text }}</template></template
                ></span
              >
            </button>
          </template>
          <div v-if="!matches.length && !contentMatches.length" class="new-tab-empty">
            <LoaderCircle v-if="query.trim() && searching" class="new-tab-spinning" :size="22" :stroke-width="1.6" />
            <Search v-else :size="22" :stroke-width="1.4" />
            <p>
              {{
                query.trim()
                  ? searching
                    ? t('正在搜索正文…')
                    : searchError || t('没有找到匹配的文档')
                  : t('工作区里还没有文档')
              }}
            </p>
            <span v-if="!(query.trim() && (searching || searchError))">{{
              query.trim()
                ? t('试试其他标题、路径或正文关键词')
                : store.workspace?.readOnly
                  ? t('这是一个只读工作区')
                  : t('从新建一篇文档开始')
            }}</span>
          </div>
        </div>
        <p v-if="error" class="new-tab-error" role="alert">{{ error }}</p>
        <footer class="new-tab-footer">
          <span><kbd><ArrowUp :size="11" /></kbd><kbd><ArrowDown :size="11" /></kbd>{{ t('选择') }}</span
          ><span><kbd><CornerDownLeft :size="11" /></kbd>{{ t('打开') }}</span
          ><span><kbd>Esc</kbd>{{ t('关闭') }}</span
          ><span class="new-tab-count">{{
            opening
              ? t('正在打开…')
              : query.trim() && searching
                ? t('正在搜索正文…')
                : query.trim() && contentMatches.length
                  ? t('{0} 篇标题 · {1} 篇正文', [Math.min(matches.length, 60), contentMatches.length])
                  : t('{0} / {1} 篇文档', [Math.min(matches.length, 60), matches.length])
          }}</span>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
@layer components {
.new-tab-backdrop {
  position: fixed;
  inset: 0;
  z-index: 65;
  display: flex;
  justify-content: center;
  align-items: flex-start;
  padding: clamp(68px, 11vh, 108px) 16px 16px;
}
.new-tab-picker {
  display: flex;
  flex-direction: column;
  width: min(600px, 100%);
  height: min(560px, calc(100dvh - 128px));
  max-height: 100%;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: var(--radius-dialog);
}

/* Search: a filled field (surface roles paint the input) with the close button beside it. */
.new-tab-search {
  display: flex;
  flex: none;
  align-items: center;
  gap: 8px;
  padding: 12px 12px 10px;
}
.new-tab-field {
  display: flex;
  flex: 1;
  min-width: 0;
  align-items: center;
  padding-left: 10px;
  border-radius: var(--radius-control);
  background: var(--surface);
  color: var(--muted);
  cursor: text;
}
.new-tab-field:focus-within > svg {
  color: var(--text-secondary);
}
.new-tab-field > svg {
  flex: none;
}
.new-tab-field input {
  flex: 1;
  min-width: 0;
  height: 34px;
  padding-block: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text);
  font-size: 14px;
}
.new-tab-field input::placeholder {
  color: var(--muted);
}
.new-tab-close {
  display: grid;
  flex: none;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  color: var(--muted);
}
.new-tab-close:hover {
  background: var(--hover);
  color: var(--text);
}

/* Results */
.new-tab-choices {
  flex: 1;
  min-height: 0;
  padding: 2px 8px 8px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.new-tab-group {
  padding: 14px 10px 4px;
  color: var(--muted);
  font-size: 11px;
  font-weight: 500;
  line-height: 16px;
}
.new-tab-choice {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
  min-height: 32px;
  padding: 6px 10px;
  border-radius: var(--radius-control);
  text-align: left;
  font-size: 13px;
  line-height: 20px;
  transition: none;
}
.new-tab-choice-main {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-width: 0;
}
.new-tab-choice-with-preview {
  padding-block: 7px;
}
.new-tab-choice-selected {
  background: color-mix(in srgb, var(--accent) 45%, var(--hover));
}
.new-tab-choice-main > svg {
  flex: none;
  color: var(--muted);
}
.new-tab-choice-selected .new-tab-choice-main > svg:first-child {
  color: var(--text-secondary);
}
.new-tab-choice-title {
  flex: none;
  max-width: 60%;
  overflow: hidden;
  color: var(--text);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.new-tab-choice-path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--muted);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.new-tab-choice-preview {
  display: block;
  width: 100%;
  padding-left: 26px;
  overflow: hidden;
  color: var(--muted);
  font-size: 12px;
  line-height: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.new-tab-choice mark {
  padding: 0 2px;
  border-radius: 3px;
  background: color-mix(in srgb, var(--accent) 55%, transparent);
  color: var(--text);
  font-weight: 500;
}
.new-tab-spinning {
  animation: new-tab-spin 0.9s linear infinite;
}
@keyframes new-tab-spin {
  to { transform: rotate(360deg); }
}
.new-tab-open-label {
  flex: none;
  color: var(--muted);
  font-size: 11px;
  white-space: nowrap;
}
/* Keep the slot so rows do not shift as the selection moves. */
.new-tab-enter {
  flex: none;
  color: var(--muted) !important;
  visibility: hidden;
}
.new-tab-choice-selected .new-tab-enter {
  visibility: visible;
}
.new-tab-choice:focus-visible {
  outline-offset: -2px;
}
.new-tab-empty {
  display: grid;
  justify-items: center;
  gap: 4px;
  padding: 56px 12px;
  color: var(--muted);
  text-align: center;
}
.new-tab-empty p {
  margin: 8px 0 0;
  color: var(--text-secondary);
  font-size: 13px;
}
.new-tab-empty span {
  font-size: 12px;
}
.new-tab-error {
  margin: 0;
  padding: 6px 20px;
  color: var(--danger);
  font-size: 12px;
}

/* Footer: keyboard hints as small key caps, count on the right. */
.new-tab-footer {
  display: flex;
  flex: none;
  align-items: center;
  flex-wrap: wrap;
  gap: 14px;
  padding: 8px 14px;
  border-top: 1px solid var(--line);
  color: var(--muted);
  font-size: 11px;
  line-height: 18px;
}
.new-tab-footer > span {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.new-tab-footer kbd {
  display: inline-grid;
  place-items: center;
  min-width: 18px;
  height: 18px;
  padding: 0 4px;
  border-radius: max(0px, calc(var(--radius-control) - 2px));
  background: var(--surface);
  color: var(--muted);
  font-family: inherit;
  font-size: 10px;
}
.new-tab-footer kbd:last-of-type {
  margin-right: 3px;
}
.new-tab-count {
  margin-left: auto;
}
@media (max-width: 480px) {
  .new-tab-backdrop { padding: 16px 12px 12px; }
  .new-tab-picker { height: calc(100dvh - 68px); }
  .new-tab-footer > span:not(.new-tab-count) { display: none; }
}
}
</style>
