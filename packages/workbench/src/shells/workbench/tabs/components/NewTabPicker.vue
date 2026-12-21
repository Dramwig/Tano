<script setup lang="ts">
import { useWindowContext } from '../../windows/context';
const { window, document } = useWindowContext();

import { vSurfaceMotion } from '../../../../primitives/surface-motion';
import { t } from '../../../../i18n/i18n';
import { vEnterStagger } from '../../layout/enter-stagger';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type Component } from 'vue';
import { getActivePinia } from 'pinia';
import {
  ArrowDown,
  ArrowUp,
  CornerDownLeft,
  FilePlus2,
  FileText,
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

const props = withDefaults(defineProps<{ dataTables?: boolean }>(), { dataTables: true });
const emit = defineEmits<{ close: []; 'new-document': []; 'new-table': [] }>();
const store = useWorkbenchStore<NewTabPickerStorePort>();
const activePinia = getActivePinia();
const contributions = activePinia ? useWorkbenchContributions(activePinia) : undefined;
const query = ref('');
const input = ref<HTMLInputElement>();
const list = ref<HTMLElement>();
const selected = ref(0);
const opening = ref(false);
const error = ref('');
const previousFocus = document.activeElement as HTMLElement | null;
const title = (path: string) => basename(path).replace(/(\.table\.json|\.(md|markdown))$/i, '');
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
type Choice = {
  id: string;
  label: string;
  group: string;
  file?: FileEntry;
  icon?: Component;
  run?: () => void | Promise<void>;
};
const contributedNewTabActions = computed<Choice[]>(() => {
  if (!contributions) return [];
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
const choices = computed<Choice[]>(() => [
  ...(!store.workspace?.readOnly
    ? [
        { id: 'create', get label() { return t('新建文档'); }, group: '' },
        ...(props.dataTables ? [{ id: 'create-table', get label() { return t('新建数据表'); }, group: '' }] : []),
      ]
    : []),
  ...contributedNewTabActions.value,
  ...matches.value.slice(0, 60).map((file) => ({
    id: `file-${file.id}`,
    label: title(file.path),
    file,
    group: query.value.trim() ? t('搜索结果') : openIds.value.has(file.id) ? t('已打开') : t('最近修改'),
  })),
]);

watch([query, choices], () => {
  selected.value = query.value.trim()
    ? Math.max(
        0,
        choices.value.findIndex((choice) => !!choice.file),
      )
    : 0;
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
    )
      emit('close');
    else error.value = store.fatal || t('无法打开此内容，请重试。');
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
        class="new-tab-picker" data-surface-role="dialog" role="dialog" aria-modal="true" :aria-label="t('打开文件')">
        <div class="new-tab-search">
          <label class="new-tab-field">
          <Search :size="15" :stroke-width="1.8" aria-hidden="true" />
          <input
            ref="input"
            v-model="query"
            :placeholder="t('在当前标签页中打开…')"
            :aria-label="t('搜索文档标题或路径')"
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
              :class="{ 'new-tab-choice-selected': selected === index }"
              type="button"
              role="option"
              :aria-selected="selected === index"
              :disabled="opening || store.busy"
              :data-tooltip="choice.file?.path"
              @pointermove="selected = index"
              @focus="selected = index"
              @click="choose(choice)"
            >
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
              <span class="new-tab-choice-title">{{ choice.label }}</span>
              <span class="new-tab-choice-path">{{
                choice.file?.path.includes('/') ? choice.file.path.slice(0, choice.file.path.lastIndexOf('/')) : ''
              }}</span>
              <!-- Outside search the 已打开 group heading already says this. -->
              <span v-if="query.trim() && choice.file && openIds.has(choice.file.id)" class="new-tab-open-label"
                >{{ t('已打开') }}</span
              >
              <CornerDownLeft class="new-tab-enter" :size="13" aria-hidden="true" />
            </button>
          </template>
          <div v-if="!matches.length" class="new-tab-empty">
            <Search :size="22" :stroke-width="1.4" />
            <p>{{ query.trim() ? t('没有找到匹配的文档') : t('工作区里还没有文档') }}</p>
            <span>{{
              query.trim()
                ? t('试试其他标题或文件夹名称')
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
            opening ? t('正在打开…') : t('{0} / {1} 篇文档', [Math.min(matches.length, 60), matches.length])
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
  inset: 36px 0 0;
  z-index: 65;
  display: flex;
  justify-content: center;
  align-items: flex-start;
  padding: clamp(32px, 8vh, 72px) 16px 16px;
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
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 32px;
  padding: 6px 10px;
  border-radius: var(--radius-control);
  text-align: left;
  font-size: 13px;
  line-height: 20px;
  transition: none;
}
.new-tab-choice-selected {
  background: color-mix(in srgb, var(--accent) 45%, var(--hover));
}
.new-tab-choice > svg {
  flex: none;
  color: var(--muted);
}
.new-tab-choice-selected > svg:first-child {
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
