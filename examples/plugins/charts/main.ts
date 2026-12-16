// SPDX-License-Identifier: Apache-2.0
import type { PluginJson, TanoPluginApi, TanoPluginError } from '@tano.page/workbench/plugin-sdk';
import { queryAndAggregateDataTable } from './data-table-aggregator';
import { queryAndAggregateObjects } from './object-aggregator';
import { renderChartArtifact, type RenderChartRequest } from './render-service';
import {
  CHART_TYPES,
  CHART_TYPE_LABELS,
  DEFAULT_CHART_EXAMPLE_YAML,
  parseChartYaml,
  patchChartYaml,
  serializeChartSpecToYaml,
  validateChartSpecObject,
  type ChartDataTableSource,
  type ChartObjectsSource,
  type ChartSpec,
  type ChartTableSource,
  type ChartType,
  type ResolvedChartData,
} from './schema';
import { extractMarkdownTables, findTableAtOffset, resolveTableSource } from './table-parser';

export interface ResolvedSourceEntry {
  requestKey: string;
  status: 'ok' | 'error';
  data?: ResolvedChartData;
  error?: string;
  code?: string;
  warnings?: string[];
  meta?: {
    kind: 'table' | 'objects' | 'data-table';
    label?: string;
    loaded?: number;
    truncated?: boolean;
  };
  updatedAt: number;
}

interface TrackedSubscription {
  requestKey: string;
  kind: 'table' | 'objects' | 'data-table';
  fileId?: string;
  table?: ChartTableSource;
  dataTable?: ChartDataTableSource;
  objects?: ChartObjectsSource;
}

const MAX_TRACKED_ENTRIES = 24;
const REFRESH_DEBOUNCE_MS = 220;

function readErrorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error && typeof (error as TanoPluginError).code === 'string') {
    return (error as TanoPluginError).code;
  }
  return 'INTERNAL_ERROR';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function buildChartFence(yaml: string): string {
  return `\`\`\`chart\n${yaml.trimEnd()}\n\`\`\``;
}

export async function activate(tano: TanoPluginApi) {
  const tracked = new Map<string, TrackedSubscription>();
  const resolved = new Map<string, ResolvedSourceEntry>();
  let stateRevision = 0;
  let docTimer: ReturnType<typeof setTimeout> | undefined;
  let objTimer: ReturnType<typeof setTimeout> | undefined;
  let dataTableTimer: ReturnType<typeof setTimeout> | undefined;
  const dirtyFileIds = new Set<string>();
  let allDocsDirty = false;
  let disposed = false;

  const publishDatasets = async () => {
    if (disposed) return;
    // Keep bounded snapshot size
    while (resolved.size > MAX_TRACKED_ENTRIES) {
      const oldest = resolved.keys().next().value;
      if (!oldest) break;
      resolved.delete(oldest);
      tracked.delete(oldest);
    }
    const datasets: Record<string, PluginJson> = {};
    for (const [key, entry] of resolved.entries()) {
      datasets[key] = entry as unknown as PluginJson;
    }
    await tano.views.renderCustom('chart-block', {
      revision: ++stateRevision,
      datasets,
    });
  };

  const resolveSingle = async (sub: TrackedSubscription): Promise<ResolvedSourceEntry> => {
    const now = Date.now();
    if (sub.kind === 'table' && sub.table) {
      if (!sub.fileId) {
        return {
          requestKey: sub.requestKey,
          status: 'error',
          code: 'INVALID_ARGUMENT',
          error: '缺少当前文档标识（fileId），无法读取文档内表格。',
          updatedAt: now,
        };
      }
      try {
        const doc = await tano.documents.read(sub.fileId);
        const result = resolveTableSource(doc.content, sub.table);
        if (!result.ok) {
          return {
            requestKey: sub.requestKey,
            status: 'error',
            code: 'NOT_FOUND',
            error: result.error,
            updatedAt: now,
          };
        }
        return {
          requestKey: sub.requestKey,
          status: 'ok',
          data: result.data,
          warnings: result.warnings,
          meta: {
            kind: 'table',
            label: result.table.heading || `第 ${result.table.index} 个表格`,
          },
          updatedAt: now,
        };
      } catch (error) {
        const code = readErrorCode(error);
        const message =
          code === 'PERMISSION_DENIED'
            ? '缺少文档读取权限（documents.read），无法解析 source.table。'
            : `读取文档表格失败：${error instanceof Error ? error.message : String(error)}`;
        return {
          requestKey: sub.requestKey,
          status: 'error',
          code,
          error: message,
          updatedAt: now,
        };
      }
    }

    if (sub.kind === 'data-table' && sub.dataTable) {
      const result = await queryAndAggregateDataTable(tano, sub.dataTable);
      if (!result.ok) {
        return {
          requestKey: sub.requestKey,
          status: 'error',
          code: result.code,
          error: result.error,
          updatedAt: now,
        };
      }
      return {
        requestKey: sub.requestKey,
        status: 'ok',
        data: result.data,
        warnings: result.warnings,
        meta: {
          kind: 'data-table',
          label: result.label,
          loaded: result.loaded,
          truncated: result.truncated,
        },
        updatedAt: now,
      };
    }

    if (sub.kind === 'objects' && sub.objects) {
      const result = await queryAndAggregateObjects(tano, sub.objects);
      if (!result.ok) {
        return {
          requestKey: sub.requestKey,
          status: 'error',
          code: result.code,
          error: result.error,
          updatedAt: now,
        };
      }
      return {
        requestKey: sub.requestKey,
        status: 'ok',
        data: result.data,
        warnings: result.warnings,
        meta: {
          kind: 'objects',
          loaded: result.loaded,
          truncated: result.truncated,
        },
        updatedAt: now,
      };
    }

    return {
      requestKey: sub.requestKey,
      status: 'error',
      code: 'INVALID_ARGUMENT',
      error: '未知的数据源请求',
      updatedAt: now,
    };
  };

  const handleResolveRequest = async (fileId: string | undefined, rawPayload: Record<string, unknown>) => {
    const requestKey = typeof rawPayload.requestKey === 'string' ? rawPayload.requestKey.trim() : '';
    const source = isRecord(rawPayload.source) ? rawPayload.source : null;
    if (!requestKey || !source) return;

    let sub: TrackedSubscription | null = null;
    if (isRecord(source.table) && (typeof source.table.table === 'string' || typeof source.table.table === 'number')) {
      sub = {
        requestKey,
        kind: 'table',
        fileId: typeof rawPayload.fileId === 'string' ? rawPayload.fileId : fileId,
        table: source.table as unknown as ChartTableSource,
      };
    } else if (isRecord(source.dataTable) && typeof source.dataTable.dataTable === 'string') {
      sub = {
        requestKey,
        kind: 'data-table',
        dataTable: source.dataTable as unknown as ChartDataTableSource,
      };
    } else if (isRecord(source.objects) && typeof source.objects.groupBy === 'string') {
      sub = {
        requestKey,
        kind: 'objects',
        objects: source.objects as unknown as ChartObjectsSource,
      };
    }
    if (!sub) return;

    tracked.set(requestKey, sub);
    const entry = await resolveSingle(sub);
    resolved.set(requestKey, entry);
    await publishDatasets();
  };

  // Messages sent from chart codeBlock iframes
  const offMessage = tano.views.onMessage('chart-block', async (message) => {
    if (!isRecord(message)) return;
    // Code block adapter wraps messages as { fileId, language, payload }
    const outerFileId = typeof message.fileId === 'string' ? message.fileId : undefined;
    const inner = isRecord(message.payload) ? message.payload : message;
    if (inner.type === 'chart.resolve') {
      await handleResolveRequest(outerFileId, inner);
    } else if (inner.type === 'chart.notify' && typeof inner.message === 'string') {
      const tone =
        inner.tone === 'success' || inner.tone === 'warning' || inner.tone === 'error' ? inner.tone : 'info';
      await tano.ui.toast(inner.message.slice(0, 200), tone);
    }
  });

  // Subscribe to documents.changed & objects.changed with debounce coalescing
  const offEvents = tano.events.subscribe(
    (event) => {
      if (disposed) return;
      if (event.type === 'documents.changed') {
        if (event.reset) {
          allDocsDirty = true;
        } else {
          for (const change of event.changes) dirtyFileIds.add(change.id);
        }
        const hasMatchingTable = [...tracked.values()].some(
          (sub) => sub.kind === 'table' && (allDocsDirty || (sub.fileId && dirtyFileIds.has(sub.fileId))),
        );
        if (!hasMatchingTable) return;
        clearTimeout(docTimer);
        docTimer = setTimeout(() => {
          const targets = [...tracked.values()].filter(
            (sub) => sub.kind === 'table' && (allDocsDirty || (sub.fileId && dirtyFileIds.has(sub.fileId))),
          );
          dirtyFileIds.clear();
          allDocsDirty = false;
          if (targets.length === 0) return;
          void (async () => {
            for (const sub of targets) {
              resolved.set(sub.requestKey, await resolveSingle(sub));
            }
            await publishDatasets();
          })().catch(() => {});
        }, REFRESH_DEBOUNCE_MS);
      } else if (event.type === 'objects.changed') {
        const hasObjectSub = [...tracked.values()].some((sub) => sub.kind === 'objects');
        if (!hasObjectSub) return;
        clearTimeout(objTimer);
        objTimer = setTimeout(() => {
          const targets = [...tracked.values()].filter((sub) => sub.kind === 'objects');
          if (targets.length === 0) return;
          void (async () => {
            for (const sub of targets) {
              resolved.set(sub.requestKey, await resolveSingle(sub));
            }
            await publishDatasets();
          })().catch(() => {});
        }, REFRESH_DEBOUNCE_MS);
      } else if (event.type === 'workspace.changed') {
        const hasDataTableSub = [...tracked.values()].some((sub) => sub.kind === 'data-table');
        if (!hasDataTableSub) return;
        clearTimeout(dataTableTimer);
        dataTableTimer = setTimeout(() => {
          const targets = [...tracked.values()].filter((sub) => sub.kind === 'data-table');
          if (targets.length === 0) return;
          void (async () => {
            let changed = false;
            for (const sub of targets) {
              const prev = resolved.get(sub.requestKey);
              const next = await resolveSingle(sub);
              const prevKey = prev
                ? JSON.stringify({
                    status: prev.status,
                    code: prev.code,
                    error: prev.error,
                    data: prev.data,
                    warnings: prev.warnings,
                    meta: prev.meta,
                  })
                : '';
              const nextKey = JSON.stringify({
                status: next.status,
                code: next.code,
                error: next.error,
                data: next.data,
                warnings: next.warnings,
                meta: next.meta,
              });
              resolved.set(sub.requestKey, next);
              if (prevKey !== nextKey) changed = true;
            }
            if (changed) await publishDatasets();
          })().catch(() => {});
        }, REFRESH_DEBOUNCE_MS);
      }
    },
    { types: ['documents.changed', 'objects.changed', 'workspace.changed'] },
  );

  // Command 1: Slash command /图表 -> insert example chart block
  await tano.commands.register('insert-chart', async () => {
    const active = await tano.editor.active();
    if (!active) {
      await tano.ui.toast('请先打开一篇可编辑的 Markdown 文档', 'warning');
      return;
    }
    if (active.readOnly) {
      await tano.ui.toast('当前文档为只读，无法插入图表', 'warning');
      return;
    }
    await tano.editor.insert(`${buildChartFence(DEFAULT_CHART_EXAMPLE_YAML)}\n`);
    await tano.ui.toast('已插入示例图表代码块', 'success');
  });

  // Command 2: Generate chart from table at cursor
  await tano.commands.register('chart-from-table', async () => {
    const active = await tano.editor.active();
    if (!active) {
      await tano.ui.toast('请先打开一篇 Markdown 文档', 'warning');
      return;
    }
    if (active.readOnly) {
      await tano.ui.toast('当前文档为只读，无法插入图表', 'warning');
      return;
    }
    const doc = await tano.documents.read(active.fileId);
    const table = findTableAtOffset(doc.content, active.selection.from, active.selection.to);
    if (!table) {
      await tano.ui.toast('未在光标处检测到 Markdown 表格，请将光标放在表格内后重试', 'warning');
      return;
    }

    const picked = await tano.ui.pick({
      title: '从当前表格生成图表',
      placeholder: '选择图表类型',
      items: CHART_TYPES.map((type) => ({
        id: type,
        label: CHART_TYPE_LABELS[type],
        description: type,
      })),
    });
    if (!picked || !(CHART_TYPES as readonly string[]).includes(picked)) return;

    const allTables = extractMarkdownTables(doc.content);
    const headingUnique =
      Boolean(table.heading) && allTables.filter((t) => t.heading === table.heading).length === 1;
    const selector: string | number = headingUnique ? table.heading! : `第${table.index}个表格`;

    const spec: ChartSpec = {
      type: picked as ChartType,
      ...(table.heading ? { title: table.heading } : {}),
      source: { table: { table: selector } },
      options: { stacked: false, legend: 'bottom' },
    };
    const yaml = serializeChartSpecToYaml(spec, '由光标处表格自动生成，修改表格数据后图表将自动更新');
    const insertion = `\n\n${buildChartFence(yaml)}\n`;
    await tano.documents.edit(
      doc.id,
      [{ from: table.endOffset, to: table.endOffset, insert: insertion }],
      doc.hash,
    );
    await tano.ui.toast(`已根据表格生成${CHART_TYPE_LABELS[picked as ChartType]}`, 'success');
  });

  // Cross-plugin service: charts.render (kernel capability: tano.service.charts.render)
  await tano.services.register('render', async (payload) => {
    if (!isRecord(payload)) {
      throw new Error('charts.render 参数必须是对象，需包含 spec 或 yaml');
    }
    const result = await renderChartArtifact({
      spec: payload.spec,
      yaml: typeof payload.yaml === 'string' ? payload.yaml : undefined,
      data: isRecord(payload.data)
        ? (payload.data as RenderChartRequest['data'])
        : undefined,
      format: payload.format === 'png' ? 'png' : 'svg',
      width: typeof payload.width === 'number' ? payload.width : undefined,
      height: typeof payload.height === 'number' ? payload.height : undefined,
      theme: payload.theme === 'dark' ? 'dark' : 'light',
      maxBytes: 44_000,
    });
    return result as unknown as PluginJson;
  });

  // Assistant Tool 1: render_chart (read)
  await tano.assistant.registerTool('render_chart', async (args, context) => {
    const rawYaml = typeof args.yaml === 'string' ? args.yaml : undefined;
    const parsed = rawYaml
      ? parseChartYaml(rawYaml)
      : validateChartSpecObject({
          type: args.type,
          title: args.title,
          labels: args.labels,
          series: args.series,
          source: args.source,
          options: args.options,
        });

    if (!parsed.ok) {
      const first = parsed.errors[0]!;
      throw new Error(`图表配置无效（第 ${first.line} 行）：${first.message}`);
    }

    const spec = parsed.spec;
    let resolvedData: ResolvedChartData | undefined;
    const extraWarnings = [...parsed.warnings];

    if (spec.source?.table) {
      const targetFileId = (typeof args.fileId === 'string' && args.fileId.trim()) || context.activeFileId;
      if (!targetFileId) {
        throw new Error('使用 source.table 时需提供 fileId 或打开活动文档');
      }
      const doc = await tano.documents.read(targetFileId);
      const tableRes = resolveTableSource(doc.content, spec.source.table);
      if (!tableRes.ok) throw new Error(tableRes.error);
      resolvedData = tableRes.data;
      extraWarnings.push(...tableRes.warnings);
    } else if (spec.source?.dataTable) {
      const dtRes = await queryAndAggregateDataTable(tano, spec.source.dataTable);
      if (!dtRes.ok) throw new Error(dtRes.error);
      resolvedData = dtRes.data;
      extraWarnings.push(...dtRes.warnings);
    } else if (spec.source?.objects) {
      const objRes = await queryAndAggregateObjects(tano, spec.source.objects);
      if (!objRes.ok) throw new Error(objRes.error);
      resolvedData = objRes.data;
      extraWarnings.push(...objRes.warnings);
    }

    const rendered = await renderChartArtifact({
      spec,
      data: resolvedData,
      format: args.format === 'png' ? 'png' : 'svg',
      width: typeof args.width === 'number' ? args.width : 560,
      height: typeof args.height === 'number' ? args.height : 320,
      theme: args.theme === 'dark' ? 'dark' : 'light',
      // Keep below 32 KiB assistantTools result limit
      maxBytes: 22_000,
    });

    const summary = `${spec.title || CHART_TYPE_LABELS[spec.type]}（${rendered.format.toUpperCase()} ${rendered.width}×${rendered.height}）`;
    return {
      format: rendered.format,
      mimeType: rendered.mimeType,
      width: rendered.width,
      height: rendered.height,
      base64: rendered.base64,
      dataUrl: rendered.dataUrl,
      summary,
      warnings: [...extraWarnings, ...rendered.warnings],
    } as unknown as PluginJson;
  });

  // Assistant Tool 2: insert_chart (write -> gated by user proposal confirmation)
  await tano.assistant.registerTool('insert_chart', async (args, context) => {
    let yamlText: string;
    let chartType: ChartType;
    let title: string | undefined;

    if (typeof args.yaml === 'string' && args.yaml.trim()) {
      const parsed = parseChartYaml(args.yaml);
      if (!parsed.ok) {
        const first = parsed.errors[0]!;
        throw new Error(`图表 YAML 配置无效（第 ${first.line} 行）：${first.message}`);
      }
      yamlText = args.yaml.trim();
      chartType = parsed.spec.type;
      title = parsed.spec.title;
    } else {
      const parsed = validateChartSpecObject({
        type: args.type,
        title: args.title,
        labels: args.labels,
        series: args.series,
        source: args.source,
        options: args.options,
      });
      if (!parsed.ok) {
        const first = parsed.errors[0]!;
        throw new Error(`图表配置无效（第 ${first.line} 行）：${first.message}`);
      }
      yamlText = serializeChartSpecToYaml(parsed.spec);
      chartType = parsed.spec.type;
      title = parsed.spec.title;
    }

    const fence = buildChartFence(yamlText);
    const requestedFileId = typeof args.fileId === 'string' && args.fileId.trim() ? args.fileId.trim() : undefined;
    const position = args.position === 'end' ? 'end' : 'cursor';

    if (!requestedFileId && position === 'cursor') {
      const active = await tano.editor.active();
      if (active && !active.readOnly) {
        const res = await tano.editor.insert(`\n${fence}\n`);
        return {
          fileId: res.fileId,
          status: res.status,
          chartType,
          ...(title ? { title } : {}),
          yaml: yamlText,
        };
      }
    }

    const targetFileId = requestedFileId || context.activeFileId;
    if (!targetFileId) {
      throw new Error('未指定目标文档 fileId，且当前没有可编辑的活动文档');
    }
    const doc = await tano.documents.read(targetFileId);
    const prefix = doc.content.endsWith('\n') || doc.content.length === 0 ? '\n' : '\n\n';
    const res = await tano.documents.edit(
      doc.id,
      [{ from: doc.content.length, to: doc.content.length, insert: `${prefix}${fence}\n` }],
      doc.hash,
    );
    return {
      fileId: res.id,
      status: res.status,
      chartType,
      ...(title ? { title } : {}),
      yaml: yamlText,
    };
  });

  // AUTP v0.1 subtree provider for plugin view inspection (per code block instance via context)
  const offUiTree = tano.views.registerUiTreeProvider?.('chart-block', {
    provideChildren(context) {
      if (context?.location === 'codeBlock' && typeof context.source === 'string') {
        const parsed = parseChartYaml(context.source);
        if (!parsed.ok) {
          const first = parsed.errors[0];
          return [
            {
              id: 'chart-error',
              kind: 'plugin:status',
              label: `图表语法错误（第 ${first?.line ?? 1} 行）：${first?.message ?? '解析失败'}`,
              state: {
                valid: false,
                line: first?.line ?? 1,
                ...(context.blockIndex !== undefined ? { blockIndex: context.blockIndex } : {}),
              },
            },
          ];
        }
        const spec = parsed.spec;
        const chartTitle = spec.title || CHART_TYPE_LABELS[spec.type];
        const children = [
          ...(!context.readonly
            ? [
                {
                  id: 'chart-edit-btn',
                  kind: 'plugin:button',
                  label: `编辑图表「${chartTitle}」`,
                  actions: [
                    {
                      name: 'update_chart',
                      description: `修改图表「${chartTitle}」的类型或标题`,
                      risk: 'confirm' as const,
                      paramsSchema: {
                        type: 'object',
                        additionalProperties: false,
                        properties: {
                          type: { type: 'string', enum: [...CHART_TYPES] },
                          title: { type: 'string' },
                        },
                      },
                    },
                  ],
                },
              ]
            : []),
          {
            id: 'chart-export-png-btn',
            kind: 'plugin:button',
            label: `导出图表「${chartTitle}」`,
            actions: [
              {
                name: 'render_preview',
                description: `渲染图表「${chartTitle}」预览摘要`,
                risk: 'read' as const,
              },
            ],
          },
        ];
        return [
          {
            id: 'chart-block',
            kind: 'plugin:panel',
            label: chartTitle,
            state: {
              chartType: spec.type,
              ...(context.blockIndex !== undefined ? { blockIndex: context.blockIndex } : {}),
              readonly: Boolean(context.readonly),
            },
            children,
          },
        ];
      }

      const entries = [...resolved.values()];
      return [
        {
          id: 'charts-root',
          kind: 'plugin:panel',
          label: '图表代码块渲染器',
          state: {
            trackedSources: tracked.size,
            resolvedDatasets: entries.length,
          },
          children: [
            {
              id: 'insert-chart',
              kind: 'plugin:button',
              label: '插入示例图表',
              actions: [{ name: 'insert_chart', description: '在当前文档插入示例图表代码块', risk: 'confirm' }],
            },
            {
              id: 'chart-from-table',
              kind: 'plugin:button',
              label: '从光标处表格生成图表',
              actions: [{ name: 'chart_from_table', description: '读取光标处表格并插入图表代码块', risk: 'confirm' }],
            },
          ],
        },
      ];
    },
    async executeAction(_nodeId, action, args, context) {
      if (action === 'update_chart') {
        if (
          !context ||
          context.location !== 'codeBlock' ||
          context.readonly ||
          !context.fileId ||
          typeof context.contentFrom !== 'number' ||
          typeof context.contentTo !== 'number'
        ) {
          throw new Error('当前图表代码块不可编辑或缺少位置上下文');
        }
        const doc = await tano.documents.read(context.fileId);
        const currentYaml = doc.content.slice(context.contentFrom, context.contentTo);
        const patch: { type?: ChartType; title?: string } = {};
        if (typeof args.type === 'string' && (CHART_TYPES as readonly string[]).includes(args.type)) {
          patch.type = args.type as ChartType;
        }
        if (typeof args.title === 'string') {
          patch.title = args.title.trim();
        }
        if (patch.type === undefined && patch.title === undefined) {
          throw new Error('update_chart 需要提供 type 或 title');
        }
        const nextYaml = patchChartYaml(currentYaml, patch);
        await tano.documents.edit(
          doc.id,
          [{ from: context.contentFrom, to: context.contentTo, insert: nextYaml }],
          doc.hash,
        );
        return { message: `已更新图表代码块${patch.title ? `「${patch.title}」` : ''}` };
      }
      if (action === 'render_preview') {
        const source = context?.source ?? DEFAULT_CHART_EXAMPLE_YAML;
        const parsed = parseChartYaml(source);
        if (!parsed.ok) {
          const first = parsed.errors[0];
          throw new Error(`图表配置无效（第 ${first?.line ?? 1} 行）：${first?.message ?? '解析失败'}`);
        }
        const rendered = await renderChartArtifact({
          spec: parsed.spec,
          format: 'svg',
          width: 480,
          height: 280,
          theme: 'light',
          maxBytes: 20_000,
        });
        return {
          message: `已渲染图表「${parsed.spec.title || CHART_TYPE_LABELS[parsed.spec.type]}」（${rendered.width}×${rendered.height}）`,
        };
      }
      if (action === 'insert_chart') {
        const active = await tano.editor.active();
        if (!active || active.readOnly) throw new Error('当前没有可编辑的活动文档');
        await tano.editor.insert(`${buildChartFence(DEFAULT_CHART_EXAMPLE_YAML)}\n`);
        return { message: '已插入示例图表代码块' };
      }
      throw new Error(`不支持的图表动作：${action}`);
    },
  });

  tano.lifecycle.onDeactivate(() => {
    disposed = true;
    clearTimeout(docTimer);
    clearTimeout(objTimer);
    clearTimeout(dataTableTimer);
    offMessage();
    offEvents();
    offUiTree?.();
    tracked.clear();
    resolved.clear();
  });
}

export default activate;
