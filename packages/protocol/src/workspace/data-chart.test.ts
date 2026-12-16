import { expect, it } from 'vitest';
import { dataChartSeries, dataViewRows } from './data-table-query';
import { parseDataTable } from './data-tables';
import type { DataTable, DataView } from './data-tables';

const view = (extra: Partial<DataView>): DataView => ({
  id: 'v', name: '图表', type: 'chart', filters: [], sorts: [], groupBy: '', hiddenFields: [], widths: {}, aggregates: {}, wrap: false, freeze: false, ...extra,
});
const table: DataTable = {
  version: 1, id: 'a1b2c3', name: '账户', archived: false,
  fields: [
    { id: 'name', name: '名称', type: 'text' },
    { id: 'kind', name: '类型', type: 'select', options: ['储蓄', '投资', '信用'], optionColors: { 储蓄: 'blue', 投资: 'green' } },
    { id: 'balance', name: '余额', type: 'number' },
    { id: 'double', name: '翻倍', type: 'formula', formula: '[balance] * 2' },
  ],
  rows: [
    { id: 'r1', values: { name: '工资卡', kind: '储蓄', balance: 22585 } },
    { id: 'r2', values: { name: '基金', kind: '投资', balance: 10112.5 } },
    { id: 'r3', values: { name: '零钱', kind: '储蓄', balance: 1000 } },
    { id: 'r4', values: { name: '未分类', balance: 480 } },
  ],
  views: [view({ groupBy: 'kind', chart: { kind: 'donut', value: 'balance', aggregate: 'sum' } })],
};

it('validates chart views and keeps them through parsing', () => {
  expect(parseDataTable(JSON.stringify(table)).views[0]!.chart?.kind).toBe('donut');
  const bad = structuredClone(table);
  bad.views[0]!.chart = { kind: 'pie' as 'donut', value: 'balance', aggregate: 'sum' };
  expect(() => parseDataTable(JSON.stringify(bad))).toThrow('图表设置');
  bad.views[0]!.chart = { kind: 'bar', value: 'missing', aggregate: 'sum' };
  expect(() => parseDataTable(JSON.stringify(bad))).toThrow('图表设置');
});

it('groups by select options in option order with colors, and totals filtered rows', () => {
  const chart = table.views[0]!;
  const series = dataChartSeries(table, chart, dataViewRows(table, chart));
  expect(series.total).toBe(34177.5);
  expect(series.segments).toEqual([
    { label: '储蓄', value: 23585, color: 'blue' },
    { label: '投资', value: 10112.5, color: 'green' },
    { label: '未设置', value: 480 },
  ]);
  const number = view({ chart: { kind: 'number', value: 'double', aggregate: 'sum' }, filters: [{ id: 'f', field: 'kind', operator: 'eq', value: '储蓄' }] });
  expect(dataChartSeries(table, number, dataViewRows(table, number))).toEqual({ segments: [], total: 47170 });
  const count = view({ groupBy: 'kind', chart: { kind: 'bar', value: '', aggregate: 'count' } });
  expect(dataChartSeries(table, count, table.rows).segments.map(item => item.value)).toEqual([2, 1, 1]);
});
