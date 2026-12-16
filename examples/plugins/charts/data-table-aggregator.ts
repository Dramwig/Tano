// SPDX-License-Identifier: Apache-2.0
import type { PluginJson, TanoPluginApi, TanoPluginError } from '@tano.page/workbench/plugin-sdk';
import type { ChartDataTableSource, ResolvedChartData } from './schema';

const MAX_TABLE_PAGES = 100;
const MAX_TABLE_ROWS = 20_000;
const PAGE_LIMIT = 200;

export interface DataTableQueryColumn {
  id: string;
  name: string;
  type: string;
}

export interface DataTableQueryRow {
  id: string;
  values: Record<string, unknown>;
  errors?: Record<string, string>;
}

export interface DataTableQueryResponse {
  columns: DataTableQueryColumn[];
  rows: DataTableQueryRow[];
  nextCursor?: string;
}

export interface DataTableListItem {
  id: string;
  path: string;
  name: string;
}

export interface DataTableListResponse {
  tables: DataTableListItem[];
  nextCursor?: string;
}

const AGGREGATE_LABELS: Record<ChartDataTableSource['aggregate'], string> = {
  count: '数量',
  sum: '合计',
  avg: '平均值',
  min: '最小值',
  max: '最大值',
};

function resolveColumn(
  columns: readonly DataTableQueryColumn[],
  ref: string,
): DataTableQueryColumn | undefined {
  return columns.find((col) => col.id === ref) ?? columns.find((col) => col.name === ref);
}

function extractGroupLabels(raw: unknown): string[] {
  if (raw === null || raw === undefined || raw === '') return ['未分组'];
  if (Array.isArray(raw)) {
    const labels = raw
      .map((item) => (item === null || item === undefined ? '' : String(item).trim()))
      .filter(Boolean);
    return labels.length > 0 ? labels : ['未分组'];
  }
  if (typeof raw === 'boolean') return [raw ? '是' : '否'];
  const text = String(raw).trim();
  return [text || '未分组'];
}

function extractNumericValue(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'string') {
    const cleaned = raw.trim().replace(/,/g, '').replace(/%$/, '');
    if (!cleaned) return null;
    const num = Number(cleaned);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

function roundMetric(value: number): number {
  return Math.round(value * 100) / 100;
}

export function aggregateDataTableRows(
  columns: readonly DataTableQueryColumn[],
  rows: readonly DataTableQueryRow[],
  source: ChartDataTableSource,
):
  | { ok: true; data: ResolvedChartData; warnings: string[] }
  | { ok: false; code: string; error: string } {
  const groupCol = resolveColumn(columns, source.groupBy);
  if (!groupCol) {
    const available = columns.map((col) => `${col.name}(${col.id})`).join('、');
    return {
      ok: false,
      code: 'INVALID_ARGUMENT',
      error: `数据表中未找到分组列「${source.groupBy}」${available ? `，可用列：${available}` : ''}。`,
    };
  }

  let valueCol: DataTableQueryColumn | undefined;
  if (source.aggregate !== 'count') {
    valueCol = source.valueField ? resolveColumn(columns, source.valueField) : undefined;
    if (!valueCol) {
      const available = columns.map((col) => `${col.name}(${col.id})`).join('、');
      return {
        ok: false,
        code: 'INVALID_ARGUMENT',
        error: `数据表中未找到数值列「${source.valueField ?? ''}」${available ? `，可用列：${available}` : ''}。`,
      };
    }
  }

  const warnings: string[] = [];
  const buckets = new Map<string, number[]>();
  let skippedMissingValue = 0;
  let formulaErrors = 0;

  for (const row of rows) {
    const groups = extractGroupLabels(row.values?.[groupCol.id]);
    if (source.aggregate === 'count') {
      for (const group of groups) {
        const list = buckets.get(group);
        if (list) list.push(1);
        else buckets.set(group, [1]);
      }
      continue;
    }

    if (valueCol && row.errors?.[valueCol.id]) {
      formulaErrors++;
      continue;
    }
    const numeric = valueCol ? extractNumericValue(row.values?.[valueCol.id]) : null;
    if (numeric === null) {
      skippedMissingValue++;
      continue;
    }
    for (const group of groups) {
      const list = buckets.get(group);
      if (list) list.push(numeric);
      else buckets.set(group, [numeric]);
    }
  }

  if (formulaErrors > 0 && valueCol) {
    warnings.push(`有 ${formulaErrors} 行公式列「${valueCol.name}」计算出错，已跳过。`);
  }
  if (skippedMissingValue > 0 && valueCol) {
    warnings.push(`有 ${skippedMissingValue} 行缺少有效数值「${valueCol.name}」，已跳过。`);
  }

  const entries: Array<{ label: string; value: number }> = [];
  for (const [label, nums] of buckets.entries()) {
    if (nums.length === 0) continue;
    let value: number;
    switch (source.aggregate) {
      case 'count':
        value = nums.length;
        break;
      case 'sum':
        value = roundMetric(nums.reduce((acc, n) => acc + n, 0));
        break;
      case 'avg':
        value = roundMetric(nums.reduce((acc, n) => acc + n, 0) / nums.length);
        break;
      case 'min':
        value = roundMetric(Math.min(...nums));
        break;
      case 'max':
        value = roundMetric(Math.max(...nums));
        break;
    }
    entries.push({ label, value });
  }

  const sortMode = source.sort ?? 'desc';
  entries.sort((a, b) => {
    if (sortMode === 'asc') return a.value - b.value || a.label.localeCompare(b.label, 'zh-CN');
    if (sortMode === 'desc') return b.value - a.value || a.label.localeCompare(b.label, 'zh-CN');
    return a.label.localeCompare(b.label, 'zh-CN');
  });

  const seriesName =
    source.aggregate === 'count'
      ? `${groupCol.name}${AGGREGATE_LABELS.count}`
      : `${valueCol?.name ?? source.valueField ?? ''}（${AGGREGATE_LABELS[source.aggregate]}）`;

  return {
    ok: true,
    data: {
      labels: entries.map((e) => e.label),
      series: [{ name: seriesName.trim(), data: entries.map((e) => e.value) }],
    },
    warnings,
  };
}

export type DataTableAggregateResult =
  | {
      ok: true;
      data: ResolvedChartData;
      warnings: string[];
      loaded: number;
      truncated: boolean;
      label: string;
    }
  | {
      ok: false;
      code: string;
      error: string;
    };

function readPluginErrorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error && typeof (error as TanoPluginError).code === 'string') {
    return (error as TanoPluginError).code;
  }
  return 'INTERNAL_ERROR';
}

function isShortFileId(value: string): boolean {
  return /^[0-9a-f]{6}$/.test(value);
}

function displayDataTableLabel(raw: string): string {
  const base = raw.split('/').at(-1) ?? raw;
  return base.replace(/\.table\.json$/i, '') || raw;
}

export async function queryAndAggregateDataTable(
  tano: Pick<TanoPluginApi, 'services'>,
  source: ChartDataTableSource,
): Promise<DataTableAggregateResult> {
  if (
    !tano.services ||
    typeof tano.services.available !== 'function' ||
    typeof tano.services.call !== 'function'
  ) {
    return {
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      error: '当前运行环境不支持跨模块能力桥，无法查询数据表数据源。',
    };
  }

  let available = false;
  try {
    available = await tano.services.available('data-tables', 'query');
  } catch {
    available = false;
  }
  if (!available) {
    return {
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      error:
        '数据表模块（tano.data-tables）当前未启用，无法加载数据表数据源。请在「设置 → 功能模块」中启用「数据表」后重试。',
    };
  }

  const targetRef = source.dataTable.trim();
  let queryTarget: { fileId?: string; path?: string };
  let label = displayDataTableLabel(targetRef);

  if (isShortFileId(targetRef)) {
    queryTarget = { fileId: targetRef };
  } else if (/\.table\.json$/i.test(targetRef)) {
    queryTarget = { path: targetRef };
  } else {
    // Allow referencing a data table by its display name via optional data-tables.list.
    let matched: DataTableListItem | undefined;
    try {
      if (await tano.services.available('data-tables', 'list')) {
        const listRes = (await tano.services.call(
          'data-tables',
          'list',
          {},
        )) as unknown as DataTableListResponse;
        matched = listRes?.tables?.find(
          (item) =>
            item.name === targetRef ||
            item.path.toLowerCase() === `${targetRef}.table.json`.toLowerCase(),
        );
      }
    } catch {
      matched = undefined;
    }
    if (matched) {
      queryTarget = { fileId: matched.id };
      label = matched.name || displayDataTableLabel(matched.path);
    } else {
      queryTarget = { path: `${targetRef}.table.json` };
    }
  }

  const requestedColumns =
    source.valueField && source.valueField !== source.groupBy
      ? [source.groupBy, source.valueField]
      : [source.groupBy];

  let columns: DataTableQueryColumn[] = [];
  const allRows: DataTableQueryRow[] = [];
  let cursor: string | undefined;
  let pages = 0;
  let truncated = false;

  try {
    do {
      const payload: Record<string, unknown> = {
        ...queryTarget,
        ...(source.view ? { viewId: source.view } : {}),
        columns: requestedColumns,
        ...(source.filters?.length ? { filters: source.filters } : {}),
        limit: PAGE_LIMIT,
        ...(cursor ? { cursor } : {}),
      };
      const page = (await tano.services.call(
        'data-tables',
        'query',
        payload as PluginJson,
      )) as unknown as DataTableQueryResponse;
      pages++;
      if (!columns.length && Array.isArray(page?.columns)) {
        columns = page.columns;
      }
      for (const row of page?.rows ?? []) {
        allRows.push(row);
        if (allRows.length >= MAX_TABLE_ROWS) {
          truncated = true;
          break;
        }
      }
      if (truncated) break;
      cursor = typeof page?.nextCursor === 'string' && page.nextCursor ? page.nextCursor : undefined;
      if (cursor && pages >= MAX_TABLE_PAGES) {
        truncated = true;
        break;
      }
    } while (cursor);
  } catch (error) {
    const code = readPluginErrorCode(error);
    const rawMsg = error instanceof Error ? error.message : String(error);
    if (code === 'UNAVAILABLE' || code === 'PROVIDER_UNAVAILABLE') {
      return {
        ok: false,
        code: 'PROVIDER_UNAVAILABLE',
        error:
          '数据表模块（tano.data-tables）当前未启用，无法加载数据表数据源。请在「设置 → 功能模块」中启用「数据表」后重试。',
      };
    }
    if (code === 'PERMISSION_DENIED') {
      return {
        ok: false,
        code,
        error: `无权读取数据表「${source.dataTable}」：${rawMsg}`,
      };
    }
    if (code === 'NOT_FOUND') {
      return {
        ok: false,
        code,
        error: `未找到数据表「${source.dataTable}」，请检查路径或文件 ID 是否正确。`,
      };
    }
    return {
      ok: false,
      code,
      error: `读取数据表「${source.dataTable}」失败：${rawMsg}`,
    };
  }

  const aggregated = aggregateDataTableRows(columns, allRows, source);
  if (!aggregated.ok) return aggregated;

  const warnings = [...aggregated.warnings];
  if (truncated) {
    warnings.push(`数据表记录超过单次统计上限（${MAX_TABLE_ROWS} 行 / ${MAX_TABLE_PAGES} 页），当前仅统计前 ${allRows.length} 行。`);
  }
  if (aggregated.data.labels.length === 0) {
    warnings.push('数据表中暂无符合条件的记录。');
  }

  return {
    ok: true,
    data: aggregated.data,
    warnings,
    loaded: allRows.length,
    truncated,
    label: source.view ? `${label} · ${source.view}` : label,
  };
}
