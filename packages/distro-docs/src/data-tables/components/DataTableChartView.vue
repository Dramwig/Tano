<script setup lang="ts">
import { computed } from 'vue';
import type { DataOptionColor, DataRow, DataTable, DataValue, DataView } from '@tano.page/protocol';
import { dataChartSeries } from '@tano.page/protocol';
import { t, uiLocale } from '@tano.page/workbench/i18n/i18n';
import { optionPalette } from '../data-table-properties';

const props = defineProps<{
  table: DataTable;
  view: DataView;
  rows: DataRow[];
  evaluate: (row: DataRow, fieldId: string) => { value: DataValue; error?: string };
  /** Compact layout for page embeds and template previews. */
  compact?: boolean;
}>();

const fallback: DataOptionColor[] = ['blue', 'green', 'orange', 'purple', 'pink', 'yellow', 'brown', 'red', 'gray'];
const colorOf = (color: DataOptionColor | undefined, index: number) =>
  optionPalette.find((item) => item.value === (color && color !== 'default' ? color : fallback[index % fallback.length]))!.color;

const chart = computed(() => props.view.chart ?? { kind: 'number' as const, value: '', aggregate: 'count' as const });
const series = computed(() => dataChartSeries(props.table, props.view, props.rows, props.evaluate));
const segments = computed(() => series.value.segments.map((segment, index) => ({ ...segment, fill: colorOf(segment.color, index) })));
const positiveTotal = computed(() => segments.value.reduce((sum, item) => sum + Math.max(0, item.value), 0));
const format = (value: number) =>
  new Intl.NumberFormat(uiLocale.value, { maximumFractionDigits: 2 }).format(value);
const percent = (value: number) =>
  positiveTotal.value > 0 && value > 0 ? `${Math.round((value / positiveTotal.value) * 1000) / 10}%` : '';
const valueField = computed(() => props.table.fields.find((field) => field.id === chart.value.value));
const caption = computed(() =>
  chart.value.aggregate === 'count' || !valueField.value
    ? t('记录数')
    : chart.value.aggregate === 'average'
      ? t('{0} 平均值', [valueField.value.name])
      : t('{0} 合计', [valueField.value.name]),
);
const grouped = computed(() => chart.value.kind !== 'number' && !!props.view.groupBy);

/** Donut arcs as stroke dash segments; a small gap separates neighbours. */
const radius = 74;
const circumference = 2 * Math.PI * radius;
const arcs = computed(() => {
  let offset = 0;
  const gap = segments.value.filter((item) => item.value > 0).length > 1 ? 2.5 : 0;
  return segments.value.filter((item) => item.value > 0).map((item) => {
    const length = (item.value / positiveTotal.value) * circumference;
    const arc = { ...item, dash: `${Math.max(0.01, length - gap)} ${circumference}`, offset: -offset };
    offset += length;
    return arc;
  });
});
const barMax = computed(() => Math.max(1e-9, ...segments.value.map((item) => Math.abs(item.value))));
</script>

<template>
  <figure class="data-chart" :class="[`is-${chart.kind}`, { 'is-compact': compact }]" :aria-label="view.name">
    <p v-if="series.error" class="data-chart-empty" role="alert">{{ series.error }}</p>
    <template v-else-if="chart.kind === 'number' || !grouped">
      <div class="data-chart-number">
        <span>{{ caption }}</span>
        <strong>{{ format(series.total) }}</strong>
        <small>{{ t('{0} 条记录', [rows.length]) }}</small>
      </div>
    </template>
    <p v-else-if="!segments.length" class="data-chart-empty">{{ t('没有可统计的记录') }}</p>
    <template v-else-if="chart.kind === 'donut'">
      <div class="data-chart-donut">
        <svg viewBox="0 0 200 200" role="img" :aria-label="`${caption} ${format(series.total)}`">
          <circle cx="100" cy="100" :r="radius" class="data-chart-track" />
          <circle
            v-for="arc in arcs"
            :key="arc.label"
            cx="100"
            cy="100"
            :r="radius"
            class="data-chart-arc"
            :stroke="arc.fill"
            :stroke-dasharray="arc.dash"
            :stroke-dashoffset="arc.offset"
          ><title>{{ arc.label }} · {{ format(arc.value) }}</title></circle>
        </svg>
        <div class="data-chart-center">
          <strong>{{ format(series.total) }}</strong>
          <span>{{ caption }}</span>
        </div>
      </div>
      <ul class="data-chart-legend">
        <li v-for="item in segments" :key="item.label">
          <i :style="{ background: item.fill }" /><span>{{ item.label }}</span>
          <b>{{ format(item.value) }}</b><small>{{ percent(item.value) }}</small>
        </li>
      </ul>
    </template>
    <ul v-else class="data-chart-bars">
      <li v-for="item in segments" :key="item.label">
        <span class="data-chart-bar-label">{{ item.label }}</span>
        <span class="data-chart-bar-track">
          <span
            class="data-chart-bar"
            :style="{ width: `${(Math.abs(item.value) / barMax) * 100}%`, background: item.fill, opacity: item.value < 0 ? 0.45 : 1 }"
          />
        </span>
        <b>{{ format(item.value) }}</b>
      </li>
    </ul>
  </figure>
</template>

<style scoped>
.data-chart {
  container-type: inline-size;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 28px 40px;
  margin: 0;
  padding: 20px 4px 8px;
  color: var(--text);
}
.data-chart-empty {
  margin: 0;
  padding: 28px 0;
  color: var(--muted);
}
.data-chart-number {
  display: grid;
  gap: 4px;
}
.data-chart-number span,
.data-chart-number small {
  color: var(--muted);
  font-size: 12px;
}
.data-chart-number strong {
  font-size: 34px;
  line-height: 1.2;
  font-weight: 600;
  letter-spacing: -0.5px;
  font-variant-numeric: tabular-nums;
}
.data-chart-donut {
  position: relative;
  flex: none;
  width: 200px;
  height: 200px;
}
.is-compact .data-chart-donut {
  width: 168px;
  height: 168px;
}
.data-chart-donut svg {
  width: 100%;
  height: 100%;
  transform: rotate(-90deg);
}
.data-chart-track {
  fill: none;
  stroke: var(--surface);
  stroke-width: 18;
}
.data-chart-arc {
  fill: none;
  stroke-width: 18;
  transition: stroke-dasharray var(--motion-base, 0.2s) var(--ease-standard, ease);
}
.data-chart-center {
  position: absolute;
  inset: 0;
  display: grid;
  place-content: center;
  text-align: center;
  gap: 2px;
}
.data-chart-center strong {
  font-size: 24px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.is-compact .data-chart-center strong {
  font-size: 20px;
}
.data-chart-center span {
  color: var(--muted);
  font-size: 11px;
}
.data-chart-legend,
.data-chart-bars {
  display: grid;
  flex: 1 1 220px;
  gap: 8px;
  min-width: 0;
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: 12.5px;
}
.data-chart-legend li {
  display: grid;
  grid-template-columns: 10px minmax(0, 1fr) auto 48px;
  align-items: center;
  gap: 8px;
}
.data-chart-legend i {
  width: 10px;
  height: 10px;
  border-radius: 3px;
}
.data-chart-legend span,
.data-chart-bar-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-secondary);
}
.data-chart-legend b,
.data-chart-bars b {
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  text-align: right;
}
.data-chart-legend small {
  color: var(--muted);
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.data-chart-bars {
  flex-basis: 100%;
  gap: 10px;
}
.data-chart-bars li {
  display: grid;
  grid-template-columns: minmax(64px, 22%) minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
}
.data-chart-bar-track {
  height: 10px;
  border-radius: 999px;
  background: var(--surface);
  overflow: hidden;
}
.data-chart-bar {
  display: block;
  height: 100%;
  border-radius: inherit;
  transition: width var(--motion-base, 0.2s) var(--ease-standard, ease);
}
@container (max-width: 360px) {
  .data-chart-legend {
    flex-basis: 100%;
  }
}
@media (prefers-reduced-motion: reduce) {
  .data-chart-arc,
  .data-chart-bar {
    transition: none;
  }
}
</style>
