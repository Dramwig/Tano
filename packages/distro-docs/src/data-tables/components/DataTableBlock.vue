<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { Check, Link2, Plus, Table2, X } from 'lucide-vue-next';
import type { DataRow, DataValue } from '@tano.page/protocol';
import type { ExternalBlockContext } from '@tano.page/editor/external-decorations';
import { t } from '@tano.page/workbench/i18n/i18n';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { localDayKey } from '@tano.page/protocol/assistant-tasks';
import { parseDataTableTarget } from '@tano.page/workspace/documents/host-blocks';
import { dataEvaluator, tableItemId } from '../data-tables';
import { buttonRecordValues } from '../data-table-actions';
import { createAndSelectDataOption } from '../data-table-properties';
import DataTablePage from './DataTablePage.vue';
import DataTableCell from './DataTableCell.vue';

const props = defineProps<{ context: ExternalBlockContext; documentPath: string }>();
const store = useWorkspaceStore();

const target = computed(() => parseDataTableTarget(props.context.url, props.documentPath));
const file = computed(() =>
  target.value ? store.workspace?.files.find((item) => item.kind === 'file' && item.path === target.value!.path) : undefined,
);
const record = computed(() => store.dataTableRecords.find((item) => item.fileId === file.value?.id));
const table = computed(() => record.value?.draft);
const loading = computed(() => !!store.workspaceLoading?.tables);
const writable = computed(
  () => !props.context.readonly && !store.workspace?.readOnly && !file.value?.readOnly && !!record.value
    && !record.value.unavailable && !record.value.error,
);
const label = computed(() => props.context.title || file.value?.name.replace(/\.table\.json$/i, '') || t('数据表'));

function openTable() {
  if (file.value) void store.openDataTable(file.value.id, { newTab: false });
}

/* ------------------------------------------------------------ buttons */
const rowId = ref('');
const error = ref('');
const added = ref(false);
const form = ref<HTMLElement>();
const row = computed<DataRow | undefined>(() => table.value?.rows.find((item) => item.id === rowId.value));
const evaluate = computed(() => (table.value ? dataEvaluator(table.value) : undefined));

async function press() {
  error.value = '';
  if (!file.value || !table.value) return openTable();
  try {
    const values = buttonRecordValues(table.value, target.value?.values ?? {}, localDayKey(new Date()));
    const id = tableItemId();
    store.editDataTable(file.value.id, (draft) => { draft.rows.push({ id, values }); });
    rowId.value = id;
    added.value = false;
    await nextTick();
    form.value?.querySelector<HTMLElement>('textarea, input:not([type=checkbox]), button.data-cell-choice')?.focus();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : String(reason);
  }
}
function setCell(fieldId: string, value: DataValue, expected: DataValue) {
  if (!file.value) return;
  try {
    store.editDataTable(file.value.id, (draft) => {
      const target = draft.rows.find((item) => item.id === rowId.value);
      if (!target) throw new Error(t('记录已移除'));
      const current = target.values[fieldId] ?? null;
      if (JSON.stringify(current) !== JSON.stringify(expected) && JSON.stringify(current) !== JSON.stringify(value))
        throw new Error(t('此单元格已被外部修改，请核对后重新填写。'));
      target.values[fieldId] = value;
    });
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : String(reason);
  }
}
function createOption(fieldId: string, name: string, expected: DataValue) {
  if (!file.value) return t('当前数据表不可编辑');
  try {
    store.editDataTable(file.value.id, (draft) => createAndSelectDataOption(draft, rowId.value, fieldId, name, expected));
    return '';
  } catch (reason) {
    return reason instanceof Error ? reason.message : String(reason);
  }
}
const blockRoot = ref<HTMLElement>();
// The new record is already saved; clicking elsewhere simply closes the form like other popovers.
function outside(event: PointerEvent) {
  const target = event.target as Node | null;
  if (target && !blockRoot.value?.contains(target) && !(target as Element).closest?.('[data-surface], .data-cell-popover')) finish();
}
watch(rowId, (id, _, cleanup) => {
  if (!id) return;
  const doc = blockRoot.value?.ownerDocument ?? document;
  doc.addEventListener('pointerdown', outside, true);
  cleanup(() => doc.removeEventListener('pointerdown', outside, true));
});
onBeforeUnmount(() => (rowId.value = ''));
function finish() {
  rowId.value = '';
  added.value = true;
  setTimeout(() => (added.value = false), 1800);
}
function discard() {
  const id = rowId.value;
  rowId.value = '';
  if (file.value && id) store.editDataTable(file.value.id, (draft) => { draft.rows = draft.rows.filter((item) => item.id !== id); });
}
</script>

<template>
  <div ref="blockRoot" class="data-block" :class="`is-${context.kind}`">
    <div v-if="!target || (!file && !loading)" class="data-block-missing" role="status">
      <Table2 :size="16" />
      <span>{{ t('找不到数据表：{0}', [target?.path ?? context.url]) }}</span>
      <button v-if="!context.readonly" type="button" @click="context.editLink()"><Link2 :size="14" />{{ t('更换') }}</button>
    </div>
    <div v-else-if="!table" class="data-block-loading" aria-busy="true">{{ t('正在载入数据表…') }}</div>

    <DataTablePage
      v-else-if="context.kind === 'embed'"
      :key="file!.id"
      :table-id="file!.id"
      :initial-view="target.view || undefined"
      :label="context.title || undefined"
      embedded
      @open="openTable"
      @edit-link="context.editLink()"
    />

    <template v-else>
      <div class="data-block-button-row">
        <button type="button" class="data-block-button" :disabled="!writable" @click="press">
          <Check v-if="added" :size="15" /><Plus v-else :size="15" />{{ label }}
        </button>
        <span v-if="added" class="data-block-note" role="status">{{ t('已添加到「{0}」', [file!.name.replace(/\.table\.json$/i, '')]) }}</span>
        <button v-if="!context.readonly" type="button" class="data-block-edit" :aria-label="t('编辑按钮')" @click="context.editLink()"><Link2 :size="13" /></button>
      </div>
      <form v-if="row && evaluate" ref="form" class="data-block-form" :aria-label="t('新记录')" @submit.prevent="finish" @keydown.esc.prevent="finish">
        <div v-for="field in table.fields" :key="field.id" class="data-block-field">
          <label>{{ field.name }}</label>
          <DataTableCell
            :field="field"
            :value="evaluate(row, field.id).value"
            :error="evaluate(row, field.id).error"
            :readonly="!writable"
            :files="store.workspace?.files ?? []"
            :can-upload="false"
            :create-option="(name, expected) => createOption(field.id, name, expected)"
            wrap
            @change="(value, expected) => setCell(field.id, value, expected)"
            @error="error = $event"
          />
        </div>
        <footer>
          <button type="button" @click="discard"><X :size="14" />{{ t('撤销') }}</button>
          <button type="submit" class="data-block-done"><Check :size="14" />{{ t('完成') }}</button>
        </footer>
      </form>
    </template>
    <p v-if="error" class="data-block-error" role="alert">{{ error }}</p>
  </div>
</template>

<style scoped>
.data-block {
  position: relative;
  font-size: 13px;
  line-height: 1.5;
  color: var(--text);
}
.data-block button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.data-block button:disabled {
  opacity: 0.5;
  cursor: default;
}
.data-block-missing,
.data-block-loading {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 52px;
  padding: 10px 14px;
  border-radius: 8px;
  background: var(--surface);
  color: var(--muted);
}
.data-block-missing > span {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.data-block-missing button {
  padding: 4px 8px;
}
.data-block-missing button:hover {
  background: var(--hover);
}
.data-block-button-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.data-block .data-block-button {
  padding: 5px 12px 5px 9px;
  border: 1px solid var(--line);
  background: var(--paper);
  font-weight: 500;
  box-shadow: 0 1px 1px rgb(0 0 0 / 3%);
  transition: background var(--motion-quick, 0.12s) var(--ease-standard, ease), border-color var(--motion-quick, 0.12s) var(--ease-standard, ease);
}
.data-block .data-block-button:hover:not(:disabled) {
  background: var(--surface);
  border-color: var(--control-border);
}
.data-block-button svg {
  color: var(--muted);
}
.data-block-note {
  color: var(--muted);
  font-size: 12px;
}
.data-block .data-block-edit {
  margin-left: auto;
  padding: 5px;
  color: var(--muted);
  opacity: 0;
}
.data-block:hover .data-block-edit,
.data-block .data-block-edit:focus-visible {
  opacity: 1;
}
/* Floats over the page so a narrow dashboard column does not squeeze the form. */
.data-block-form {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 30;
  display: grid;
  gap: 2px;
  width: min(380px, calc(100vw - 48px));
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--paper);
  box-shadow: 0 8px 24px -12px rgb(0 0 0 / 18%);
}
.data-block-field {
  display: grid;
  grid-template-columns: 96px minmax(0, 1fr);
  align-items: start;
  gap: 10px;
  min-height: 32px;
}
.data-block-field > label {
  padding-top: 7px;
  color: var(--muted);
  font-size: 12px;
}
.data-block-form footer {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
  margin-top: 8px;
}
.data-block-form footer button {
  padding: 5px 10px;
  white-space: nowrap;
}
.data-block-form footer button:hover {
  background: var(--hover);
}
.data-block .data-block-done {
  background: var(--text);
  color: var(--paper);
}
.data-block .data-block-done:hover {
  background: var(--text-secondary);
}
.data-block-error {
  margin: 6px 0 0;
  color: var(--danger);
  font-size: 12px;
}
@media (prefers-reduced-motion: reduce) {
  .data-block .data-block-button {
    transition: none;
  }
}
</style>
