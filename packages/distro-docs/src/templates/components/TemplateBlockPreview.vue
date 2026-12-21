<script setup lang="ts">
import { computed } from 'vue';
import { ChartPie, Columns3, LayoutGrid, Plus, Table2 } from 'lucide-vue-next';
import { dataEvaluator, dataValueText, dataViewRows, parseDataTable } from '@tano.page/protocol';
import type { DataField, DataValue } from '@tano.page/protocol';
import type { ExternalBlockContext } from '@tano.page/editor/external-decorations';
import { t } from '@tano.page/workbench/i18n/i18n';
import { parseDataTableTarget } from '@tano.page/workspace/documents/host-blocks';
import { optionStyle } from '@tano.page/workspace/documents/option-style';
import { useOptionalRegion } from '@tano.page/workbench/shell/contributions/registry';
const DataTableChartView = useOptionalRegion('data-table-chart');
import type { TemplateFile } from '../workspace-templates';
import { previewTableContent } from '../template-catalog';

/** Read-only rendering of template data blocks before any file exists in the workspace. */
const props = defineProps<{ context: ExternalBlockContext; files: readonly TemplateFile[]; documentPath: string; values?: Record<string, string> }>();

const target = computed(() => parseDataTableTarget(props.context.url, props.documentPath || 'page.md'));
const source = computed(() => props.files.find((file) => file.path === target.value?.path));
const table = computed(() => {
  try { return source.value ? parseDataTable(previewTableContent(source.value.content, props.values)) : undefined; } catch { return undefined; }
});
const name = computed(() => target.value?.path.split('/').at(-1)!.replace(/\.table\.json$/i, '') ?? '');
const view = computed(() =>
  table.value?.views.find((item) => item.id === target.value?.view || item.name === target.value?.view) ?? table.value?.views[0],
);
const evaluate = computed(() => (table.value ? dataEvaluator(table.value) : undefined));
const rows = computed(() => (table.value && view.value ? dataViewRows(table.value, view.value, '', evaluate.value) : []));
const fields = computed(() => table.value?.fields.filter((field) => !view.value?.hiddenFields.includes(field.id)) ?? []);
const groupField = computed(() => table.value?.fields.find((field) => field.id === view.value?.groupBy));
const columns = computed(() => {
  const field = groupField.value;
  if (!field || !evaluate.value) return [{ label: '', rows: rows.value }];
  const labels = [...(field.options ?? [])];
  for (const row of rows.value) {
    const text = dataValueText(evaluate.value(row, field.id).value);
    if (!labels.includes(text)) labels.push(text);
  }
  return labels.map((label) => ({ label, rows: rows.value.filter((row) => dataValueText(evaluate.value!(row, field.id).value) === label) }));
});
const icon = (type: string) => (type === 'cards' ? LayoutGrid : type === 'board' ? Columns3 : type === 'chart' ? ChartPie : Table2);
function chips(field: DataField, value: DataValue) {
  if (field.type !== 'select' && field.type !== 'multiselect') return null;
  return (Array.isArray(value) ? value : value ? [String(value)] : []).map((option) => ({ text: option, style: optionStyle(field, option) }));
}
</script>

<template>
  <div class="template-block" :class="`is-${context.kind}`">
    <p v-if="!table || !view" class="template-block-missing">{{ t('找不到数据表：{0}', [target?.path ?? context.url]) }}</p>
    <button v-else-if="context.kind === 'button'" type="button" class="template-block-button" tabindex="-1">
      <Plus :size="15" />{{ context.title || name }}
    </button>
    <template v-else>
      <header><Table2 :size="16" /><strong>{{ context.title || name }}</strong></header>
      <nav v-if="!target?.view" class="template-block-views" aria-hidden="true">
        <span v-for="item in table.views" :key="item.id" :class="{ active: item.id === view.id }"><component :is="icon(item.type)" :size="13" />{{ item.name }}</span>
      </nav>
      <component :is="DataTableChartView" v-if="DataTableChartView && view.type === 'chart'" :table="table" :view="view" :rows="rows" :evaluate="evaluate!" compact />
      <span v-else-if="view.type === 'chart'">{{ t('启用数据表后可预览图表') }}</span>
      <div v-else-if="view.type === 'board' || view.type === 'cards'" class="template-block-board" :class="{ 'is-cards': view.type === 'cards' }">
        <section v-for="column in columns" :key="column.label">
          <h4 v-if="view.type === 'board'">{{ column.label || t('未设置') }}<span>{{ column.rows.length }}</span></h4>
          <article v-for="row in column.rows" :key="row.id">
            <strong>{{ dataValueText(evaluate!(row, table.fields[0]!.id).value) || t('未命名') }}</strong>
            <template v-for="field in fields.slice(1, 4)" :key="field.id">
              <span v-if="chips(field, evaluate!(row, field.id).value)?.length" class="template-block-chips">
                <i v-for="chip in chips(field, evaluate!(row, field.id).value)" :key="chip.text" :style="chip.style">{{ chip.text }}</i>
              </span>
              <small v-else-if="dataValueText(evaluate!(row, field.id).value)">{{ dataValueText(evaluate!(row, field.id).value) }}</small>
            </template>
          </article>
        </section>
      </div>
      <div v-else class="template-block-table">
        <table>
          <thead><tr><th v-for="field in fields" :key="field.id">{{ field.name }}</th></tr></thead>
          <tbody>
            <tr v-for="row in rows" :key="row.id">
              <td v-for="field in fields" :key="field.id">
                <template v-if="chips(field, evaluate!(row, field.id).value)"><i v-for="chip in chips(field, evaluate!(row, field.id).value)" :key="chip.text" class="template-block-chip" :style="chip.style">{{ chip.text }}</i></template>
                <template v-else-if="field.type === 'checkbox'">{{ evaluate!(row, field.id).value ? '☑' : '☐' }}</template>
                <template v-else>{{ dataValueText(evaluate!(row, field.id).value) }}</template>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </div>
</template>

<style scoped>
.template-block { font-size: 12.5px; line-height: 1.5; color: var(--text); }
.template-block-missing { margin: 0; padding: 12px 14px; border-radius: 8px; background: var(--surface); color: var(--muted); }
.template-block header { display: flex; align-items: center; gap: 7px; min-height: 30px; font-size: 14.5px; }
.template-block header svg { color: var(--muted); }
.template-block-views { display: flex; gap: 2px; padding-bottom: 4px; border-bottom: 1px solid var(--line); }
.template-block-views span { display: inline-flex; align-items: center; gap: 5px; padding: 4px 9px; border-radius: 999px; color: var(--muted); font-size: 12px; }
.template-block-views span.active { background: var(--sidebar, var(--surface)); color: var(--text); }
.template-block-table { overflow-x: auto; }
.template-block-table table { width: 100%; border-collapse: collapse; margin: 0 !important; font-size: 12px; }
.template-block-table th, .template-block-table td { height: 32px; padding: 0 8px; border: 0 !important; border-bottom: 1px solid var(--line) !important; text-align: left; white-space: nowrap; background: transparent !important; }
.template-block-table th { color: var(--muted); font-weight: 500; }
.template-block-chip, .template-block-chips i { display: inline-block; margin-right: 4px; padding: 0 6px; border-radius: 4px; font-size: 11.5px; font-style: normal; line-height: 20px; }
.template-block-board { display: flex; gap: 10px; padding-top: 10px; overflow-x: auto; }
.template-block-board section { display: grid; align-content: start; gap: 6px; flex: 0 0 180px; }
.template-block-board.is-cards { flex-wrap: wrap; }
.template-block-board.is-cards section { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); flex: 1 1 100%; }
.template-block-board h4 { display: flex; gap: 6px; margin: 0 0 2px; color: var(--text-secondary); font-size: 12px; font-weight: 500; }
.template-block-board h4 span { color: var(--muted); font-weight: 400; }
.template-block-board article { display: grid; gap: 4px; padding: 9px 11px; border: 1px solid var(--line); border-radius: 8px; background: var(--paper); box-shadow: 0 1px 2px rgb(0 0 0 / 4%); }
.template-block-board small { color: var(--muted); }
.template-block-button { display: inline-flex; align-items: center; gap: 6px; padding: 5px 12px 5px 9px; border: 1px solid var(--line); border-radius: 6px; background: var(--paper); color: var(--text); font: inherit; font-weight: 500; pointer-events: none; }
.template-block-button svg { color: var(--muted); }
</style>
