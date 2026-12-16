import { isPlanCompleted } from '@tano.page/protocol';
import type { TanoPluginApi } from '@tano.page/workbench/plugin-sdk';

export const statuses = ['待办', '进行中', '已完成'] as const;
export type Filters = { query: string; includeArchived: boolean };
export type Summary = {
  loaded: number; total: number | null; truncated: boolean; skipped: number;
  counts: number[]; rows: { id: string; title: string; status: number }[];
};
export type DashboardState = Summary & Filters & { chart?: string; loading: boolean; error: string };
export const emptySummary = (): Summary => ({ loaded: 0, total: null, truncated: false, skipped: 0, counts: [0, 0, 0], rows: [] });

/** Keep the full count in the Worker and send only a bounded preview to the UI. */
export async function summarize(tano: Pick<TanoPluginApi, 'objects'>, filters: Filters): Promise<Summary> {
  const result = emptySummary(), seen = new Set<string>(), cursors = new Set<string>(), previews = [0, 0, 0];
  let cursor: string | undefined;
  for (let pageNumber = 0; pageNumber < 40; pageNumber++) {
    const page = await tano.objects.query({ type: 'event', properties: { checkable: true }, sort: 'name',
      query: filters.query, ...(filters.includeArchived ? {} : { archived: false }), limit: 50, ...(cursor ? { cursor } : {}) });
    if (page.total !== undefined) {
      if (result.total !== null && result.total !== page.total) throw new Error('任务在查询期间发生变化，请刷新重试。');
      result.total = page.total;
    }
    result.skipped += page.skipped?.length ?? 0;
    for (const { object } of page.items) {
      if (seen.has(object.id)) throw new Error('分页结果包含重复任务，请刷新重试。');
      seen.add(object.id); result.loaded++;
      const statusName = String(object.properties.status ?? '').trim().toLowerCase();
      const doing = statusName ? ['doing', 'in-progress', 'in_progress', '进行中'].includes(statusName)
        : object.properties.kanbanLane === 'doing';
      const status = isPlanCompleted(object) ? 2 : doing ? 1 : 0;
      result.counts[status]++;
      if (previews[status]++ < 20) result.rows.push({ id: object.id, title: object.name, status });
    }
    cursor = page.nextCursor;
    if (!cursor) return result;
    if (cursors.has(cursor)) throw new Error('分页没有继续前进，请刷新重试。');
    cursors.add(cursor);
    if (result.loaded >= 1000) break;
  }
  result.truncated = true;
  return result;
}

export function distribution(counts: unknown) {
  if (!Array.isArray(counts) || counts.length !== 3 || !counts.every(n => Number.isSafeInteger(n) && n >= 0)) {
    throw new Error('请提供三个非负整数');
  }
  return { type: 'bar', labels: [...statuses], series: [{ name: '任务数', data: counts as number[] }] };
}

export async function renderDistribution(tano: TanoPluginApi, counts: number[], theme: 'dark' | 'light') {
  try {
    if (!await tano.services.available('charts', 'render')) return '';
    const { dataUrl } = await tano.services.call<{ dataUrl: string }>('charts', 'render', {
      spec: distribution(counts), format: 'svg', width: 720, height: 260, theme,
    });
    // Treat the provider result as an image only. Never insert SVG markup into the view.
    return typeof dataUrl === 'string' && /^data:image\/svg\+xml;base64,[A-Za-z0-9+/]+=*$/.test(dataUrl) ? dataUrl : '';
  } catch {
    return ''; // The provider may have stopped after the availability check.
  }
}
