// SPDX-License-Identifier: Apache-2.0
import type { PluginObjectSnapshot, TanoPluginApi, TanoPluginError } from '@tano.page/workbench/plugin-sdk';
import type { ChartObjectsSource, ResolvedChartData } from './schema';

const MAX_OBJECT_PAGES = 40;
const MAX_OBJECTS = 4000;
const PAGE_LIMIT = 100;

const AGGREGATE_LABELS: Record<ChartObjectsSource['aggregate'], string> = {
  count: '数量',
  sum: '合计',
  avg: '平均值',
  min: '最小值',
  max: '最大值',
};

function extractGroupLabels(snapshot: PluginObjectSnapshot, groupBy: string): string[] {
  const obj = snapshot.object;
  let raw: unknown;
  if (groupBy === 'type') raw = obj.type;
  else if (groupBy === 'name') raw = obj.name;
  else if (groupBy === 'archived') raw = obj.archived ? '已归档' : '未归档';
  else if (groupBy === 'id') raw = obj.id;
  else raw = obj.properties?.[groupBy];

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

function extractNumericValue(snapshot: PluginObjectSnapshot, valueField: string): number | null {
  const raw = snapshot.object.properties?.[valueField];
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

export function aggregateObjects(
  snapshots: readonly PluginObjectSnapshot[],
  source: ChartObjectsSource,
): { data: ResolvedChartData; warnings: string[] } {
  const warnings: string[] = [];
  const buckets = new Map<string, number[]>();
  let skippedMissingValue = 0;

  for (const snapshot of snapshots) {
    const groups = extractGroupLabels(snapshot, source.groupBy);
    if (source.aggregate === 'count') {
      for (const group of groups) {
        const list = buckets.get(group);
        if (list) list.push(1);
        else buckets.set(group, [1]);
      }
      continue;
    }

    const numeric = source.valueField ? extractNumericValue(snapshot, source.valueField) : null;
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

  if (skippedMissingValue > 0 && source.valueField) {
    warnings.push(`有 ${skippedMissingValue} 个对象缺少有效数值字段「${source.valueField}」，已跳过。`);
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
      ? `${source.type ? `${source.type} ` : ''}${AGGREGATE_LABELS.count}`
      : `${source.valueField ?? ''}（${AGGREGATE_LABELS[source.aggregate]}）`;

  return {
    data: {
      labels: entries.map((e) => e.label),
      series: [{ name: seriesName.trim(), data: entries.map((e) => e.value) }],
    },
    warnings,
  };
}

export type ObjectQueryResult =
  | {
      ok: true;
      data: ResolvedChartData;
      warnings: string[];
      loaded: number;
      truncated: boolean;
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

export async function queryAndAggregateObjects(
  tano: Pick<TanoPluginApi, 'objects'>,
  source: ChartObjectsSource,
): Promise<ObjectQueryResult> {
  if (!tano.objects || typeof tano.objects.query !== 'function') {
    return {
      ok: false,
      code: 'UNAVAILABLE',
      error: '当前工作台未提供对象查询能力（objects.read），无法加载 source.objects 数据源。',
    };
  }

  const snapshots: PluginObjectSnapshot[] = [];
  let cursor: string | undefined;
  let pages = 0;
  let truncated = false;
  let skippedCount = 0;

  try {
    do {
      const page = await tano.objects.query({
        ...(source.type ? { type: source.type } : {}),
        ...(source.includeArchived ? {} : { archived: false }),
        ...(source.filter ? { properties: source.filter } : {}),
        limit: PAGE_LIMIT,
        ...(cursor ? { cursor } : {}),
      });
      pages++;
      if (page.skipped?.length) skippedCount += page.skipped.length;
      for (const item of page.items) {
        snapshots.push(item);
        if (snapshots.length >= MAX_OBJECTS) {
          truncated = true;
          break;
        }
      }
      if (truncated) break;
      cursor = page.nextCursor;
      if (cursor && pages >= MAX_OBJECT_PAGES) {
        truncated = true;
        break;
      }
    } while (cursor);
  } catch (error) {
    const code = readPluginErrorCode(error);
    if (code === 'PERMISSION_DENIED') {
      return {
        ok: false,
        code,
        error: '缺少对象读取权限（objects.read），无法加载 source.objects 数据源。请在插件授权中开启对象读取权限。',
      };
    }
    if (code === 'UNAVAILABLE') {
      return {
        ok: false,
        code,
        error: '对象模块当前不可用，无法加载 source.objects 数据源。请确认「对象与关系」模块已启用。',
      };
    }
    return {
      ok: false,
      code,
      error: `读取工作区对象失败（${code}）：${error instanceof Error ? error.message : String(error)}`,
    };
  }

  const { data, warnings } = aggregateObjects(snapshots, source);
  if (truncated) {
    warnings.push(`对象数量超过单次上限（${MAX_OBJECTS} 条 / ${MAX_OBJECT_PAGES} 页），当前仅统计前 ${snapshots.length} 条。`);
  }
  if (skippedCount > 0) {
    warnings.push(`有 ${skippedCount} 个对象未能读取，未计入统计。`);
  }
  if (data.labels.length === 0) {
    warnings.push('未查询到符合条件的对象记录。');
  }

  return {
    ok: true,
    data,
    warnings,
    loaded: snapshots.length,
    truncated,
  };
}
