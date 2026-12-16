// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  PluginActiveEditorSnapshot,
  PluginEvent,
  PluginJson,
  PluginObjectSnapshot,
  TanoPluginApi,
} from '@tano.page/workbench/plugin-sdk';
import activate from './main';
import {
  aggregateDataTableRows,
  queryAndAggregateDataTable,
  type DataTableQueryColumn,
  type DataTableQueryRow,
} from './data-table-aggregator';
import { aggregateObjects, queryAndAggregateObjects } from './object-aggregator';
import { renderChartArtifact, renderChartPngBase64, renderChartSvg } from './render-service';
import {
  DEFAULT_CHART_EXAMPLE_YAML,
  parseChartYaml,
  patchChartYaml,
  serializeChartSpecToYaml,
  validateChartSpecObject,
} from './schema';
import { extractMarkdownTables, findTableAtOffset, parseTableNumericCell, resolveTableSource } from './table-parser';

afterEach(() => {
  vi.useRealTimers();
});

describe('charts YAML schema validation & line-number error reporting', () => {
  it('parses all 6 chart types, options, and data sources cleanly', () => {
    const inline = parseChartYaml(DEFAULT_CHART_EXAMPLE_YAML);
    expect(inline.ok).toBe(true);
    if (inline.ok) {
      expect(inline.spec.type).toBe('bar');
      expect(inline.spec.title).toBe('季度收支概览');
      expect(inline.spec.labels).toEqual(['一月', '二月', '三月', '四月']);
      expect(inline.spec.series).toHaveLength(2);
      expect(inline.spec.options).toEqual({ stacked: false, legend: 'bottom' });
    }

    const scatter = parseChartYaml(`
type: scatter
title: 投入产出散点
series:
  - name: 项目
    data:
      - [10, 25]
      - { x: 20, y: 42 }
    color: "#2563eb"
`);
    expect(scatter.ok).toBe(true);
    if (scatter.ok) {
      expect(scatter.spec.series?.[0]?.data).toEqual([
        { x: 10, y: 25 },
        { x: 20, y: 42 },
      ]);
    }

    const tableSrc = parseChartYaml(`
type: line
title: 表格趋势
source:
  table: 季度营收
options:
  smooth: true
  legend: top
`);
    expect(tableSrc.ok).toBe(true);
    if (tableSrc.ok) {
      expect(tableSrc.spec.source?.table?.table).toBe('季度营收');
      expect(tableSrc.spec.options?.smooth).toBe(true);
    }

    const objectsSrc = parseChartYaml(`
type: doughnut
source:
  objects:
    type: event
    groupBy: status
    aggregate: count
`);
    expect(objectsSrc.ok).toBe(true);
    if (objectsSrc.ok) {
      expect(objectsSrc.spec.source?.objects).toEqual({
        type: 'event',
        groupBy: 'status',
        aggregate: 'count',
      });
    }
  });

  it('reports Chinese error messages with exact 1-based line numbers for YAML syntax and semantic errors', () => {
    const syntaxErr = parseChartYaml(`type: bar
title: 测试
labels: [一月, 二月
series: []`);
    expect(syntaxErr.ok).toBe(false);
    if (!syntaxErr.ok) {
      expect(syntaxErr.errors[0]!.line).toBeGreaterThanOrEqual(3);
      expect(syntaxErr.errors[0]!.message).toContain('YAML 语法错误');
    }

    const badType = parseChartYaml(`# 注释
title: 测试
type: waterfall
labels: [A, B]
series:
  - name: S1
    data: [1, 2]`);
    expect(badType.ok).toBe(false);
    if (!badType.ok) {
      expect(badType.errors[0]!.line).toBe(3);
      expect(badType.errors[0]!.message).toContain('不支持的图表类型');
    }

    const badNumber = parseChartYaml(`type: bar
labels: [一月, 二月, 三月]
series:
  - name: 收入
    data:
      - 12
      - 非数字文本
      - 30`);
    expect(badNumber.ok).toBe(false);
    if (!badNumber.ok) {
      expect(badNumber.errors[0]!.line).toBe(7);
      expect(badNumber.errors[0]!.message).toContain('不是有效数字');
    }

    const missingValueField = parseChartYaml(`type: bar
source:
  objects:
    type: task
    groupBy: status
    aggregate: sum`);
    expect(missingValueField.ok).toBe(false);
    if (!missingValueField.ok) {
      expect(missingValueField.errors[0]!.message).toContain('valueField');
      expect(missingValueField.errors[0]!.line).toBeGreaterThanOrEqual(3);
    }

    const conflictSources = parseChartYaml(`type: bar
source:
  table: 第一个表格
  objects:
    groupBy: status
    aggregate: count`);
    expect(conflictSources.ok).toBe(false);
    if (!conflictSources.ok) {
      expect(conflictSources.errors[0]!.message).toContain('不能同时指定');
    }
  });
});

describe('Markdown table parsing & cursor table detection', () => {
  const sampleMarkdown = `---
title: 年度汇总
---

# 销售总览

\`\`\`markdown
| 伪表格 | 数值 |
| --- | --- |
| 跳过 | 999 |
\`\`\`

## 季度营收

| 季度 | 收入（万元） | 增长率 | 备注 |
| :--- | ---: | :---: | --- |
| Q1 | 1,234.5 | 12.5% | 正常 |
| Q2 | **2,345** | -3.2% | 促销 |
| Q3 | — | | 缺数 |
| Q4 | ¥3,400 | 25% | 年末 |

## 用户留存

| 渠道 | 次日留存 | 七日留存 |
| --- | ---: | ---: |
| 自然搜索 | 48.5% | 21.0% |
| 社交分享 | 52% | 24.5% |
`;

  it('parses numbers with thousands separators, percentages, currencies, inline styles, and empty cells', () => {
    expect(parseTableNumericCell('1,234.56')).toEqual({ value: 1234.56, isEmpty: false, isPercent: false });
    expect(parseTableNumericCell('-1,000')).toEqual({ value: -1000, isEmpty: false, isPercent: false });
    expect(parseTableNumericCell('45.2%')).toEqual({ value: 45.2, isEmpty: false, isPercent: true });
    expect(parseTableNumericCell('**2,345**')).toEqual({ value: 2345, isEmpty: false, isPercent: false });
    expect(parseTableNumericCell('¥3,400')).toEqual({ value: 3400, isEmpty: false, isPercent: false, currency: '¥' });
    expect(parseTableNumericCell('')).toEqual({ value: null, isEmpty: true, isPercent: false });
    expect(parseTableNumericCell('—')).toEqual({ value: null, isEmpty: true, isPercent: false });
    expect(parseTableNumericCell('N/A')).toEqual({ value: null, isEmpty: true, isPercent: false });
    expect(parseTableNumericCell('普通文本')).toBeNull();
    expect(parseTableNumericCell('1,23,45')).toBeNull();
  });

  it('extracts tables skipping frontmatter & fenced code blocks and resolves by ordinal or heading', () => {
    const tables = extractMarkdownTables(sampleMarkdown);
    expect(tables).toHaveLength(2);
    expect(tables[0]!.heading).toBe('季度营收');
    expect(tables[0]!.alignments).toEqual(['left', 'right', 'center', 'none']);
    expect(tables[1]!.heading).toBe('用户留存');

    const byFirst = resolveTableSource(sampleMarkdown, { table: '第一个表格' });
    expect(byFirst.ok).toBe(true);
    if (byFirst.ok) {
      expect(byFirst.data.labels).toEqual(['Q1', 'Q2', 'Q3', 'Q4']);
      expect(byFirst.data.series).toEqual([
        { name: '收入（万元）', data: [1234.5, 2345, null, 3400] },
        { name: '增长率', data: [12.5, -3.2, null, 25] },
      ]);
      expect(byFirst.data.unit).toBeUndefined();
    }

    const byHeading = resolveTableSource(sampleMarkdown, { table: '用户留存' });
    expect(byHeading.ok).toBe(true);
    if (byHeading.ok) {
      expect(byHeading.data.labels).toEqual(['自然搜索', '社交分享']);
      expect(byHeading.data.series).toEqual([
        { name: '次日留存', data: [48.5, 52] },
        { name: '七日留存', data: [21, 24.5] },
      ]);
      expect(byHeading.data.unit).toBe('%');
    }

    const byIndex2 = resolveTableSource(sampleMarkdown, { table: '第2个表格' });
    expect(byIndex2.ok).toBe(true);
    if (byIndex2.ok) {
      expect(byIndex2.table.heading).toBe('用户留存');
    }
  });

  it('locates table at cursor accurately with UTF-16 offsets including emoji surrogate pairs', () => {
    const doc = `前置段落 🚀✨ 中文测试\n\n| 指标 | 数值 |\n| --- | ---: |\n| A | 10 |\n| B | 20 |\n\n后续段落`;
    const cellOffset = doc.indexOf('| A | 10 |') + 2;
    const found = findTableAtOffset(doc, cellOffset, cellOffset);
    expect(found).not.toBeNull();
    expect(found!.headers).toEqual(['指标', '数值']);
    expect(doc.slice(found!.startOffset, found!.endOffset)).toContain('| B | 20 |');

    const outside = findTableAtOffset(doc, doc.indexOf('后续段落') + 2);
    expect(outside).toBeNull();
  });
});

describe('workspace objects aggregation & pagination', () => {
  function makeObject(id: string, type: string, properties: Record<string, unknown>, archived = false): PluginObjectSnapshot {
    return {
      id,
      hash: `hash-${id}`,
      object: {
        id,
        type,
        name: `对象 ${id}`,
        description: '',
        properties: properties as Record<string, never>,
        archived,
      },
    };
  }

  it('aggregates count, sum, avg, min, max and handles missing groups and arrays', () => {
    const items: PluginObjectSnapshot[] = [
      makeObject('1', 'event', { status: '进行中', hours: 4, tags: ['研发', '核心'] }),
      makeObject('2', 'event', { status: '已完成', hours: 8, tags: ['研发'] }),
      makeObject('3', 'event', { status: '进行中', hours: 6, tags: ['设计'] }),
      makeObject('4', 'event', { hours: 2 }),
    ];

    const countRes = aggregateObjects(items, { type: 'event', groupBy: 'status', aggregate: 'count', sort: 'desc' });
    expect(countRes.data.labels).toEqual(['进行中', '未分组', '已完成']);
    expect(countRes.data.series[0]?.data).toEqual([2, 1, 1]);

    const sumRes = aggregateObjects(items, { groupBy: 'status', aggregate: 'sum', valueField: 'hours', sort: 'desc' });
    expect(sumRes.data.labels).toEqual(['进行中', '已完成', '未分组']);
    expect(sumRes.data.series[0]?.data).toEqual([10, 8, 2]);

    const avgRes = aggregateObjects(items, { groupBy: 'status', aggregate: 'avg', valueField: 'hours', sort: 'label' });
    const idxRunning = avgRes.data.labels.indexOf('进行中');
    expect(avgRes.data.series[0]?.data[idxRunning]).toBe(5);

    const tagCount = aggregateObjects(items, { groupBy: 'tags', aggregate: 'count', sort: 'desc' });
    expect(tagCount.data.labels[0]).toBe('研发');
    expect(tagCount.data.series[0]?.data[0]).toBe(2);
  });

  it('paginates objects.query until cursor exhausts and handles PERMISSION_DENIED gracefully', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({
        items: [makeObject('1', 'event', { status: '待办' })],
        nextCursor: 'page-2',
      })
      .mockResolvedValueOnce({
        items: [makeObject('2', 'event', { status: '待办' }), makeObject('3', 'event', { status: '已完成' })],
      });

    const okRes = await queryAndAggregateObjects(
      { objects: { query, list: vi.fn(), read: vi.fn(), create: vi.fn(), update: vi.fn() } },
      { type: 'event', groupBy: 'status', aggregate: 'count' },
    );
    expect(query).toHaveBeenCalledTimes(2);
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.loaded).toBe(3);
      expect(okRes.data.labels).toEqual(['待办', '已完成']);
      expect(okRes.data.series[0]?.data).toEqual([2, 1]);
    }

    const deniedErr = Object.assign(new Error('Denied'), { code: 'PERMISSION_DENIED', retryable: false });
    const deniedRes = await queryAndAggregateObjects(
      {
        objects: {
          query: vi.fn().mockRejectedValue(deniedErr),
          list: vi.fn(),
          read: vi.fn(),
          create: vi.fn(),
          update: vi.fn(),
        },
      },
      { type: 'event', groupBy: 'status', aggregate: 'count' },
    );
    expect(deniedRes.ok).toBe(false);
    if (!deniedRes.ok) {
      expect(deniedRes.code).toBe('PERMISSION_DENIED');
      expect(deniedRes.error).toContain('objects.read');
    }
  });
});

describe('comment- & order-preserving YAML patcher', () => {
  it('preserves leading comments, inline comments, key order, and untouched fields on visual edit', () => {
    const original = `# 年度收支主图
type: bar # 支持切换为折线图
title: 旧标题
# 分类标签
labels: [一月, 二月, 三月]
series:
  # 主营收系列
  - name: 收入
    data: [12, 19, 3]
    color: "#2563eb" # 品牌蓝
options:
  stacked: false
  legend: bottom # 图例在底部`;

    const patched = patchChartYaml(original, {
      type: 'line',
      title: '2026 Q1 趋势',
      series: [
        { name: '总收入', data: [15, 22, 18], color: '#0d9488' },
        { name: '净利', data: [5, 8, 7], color: '#ea580c' },
      ],
      options: { stacked: true, legend: 'top' },
    });

    expect(patched).toContain('# 年度收支主图');
    expect(patched).toContain('# 支持切换为折线图');
    expect(patched).toContain('# 分类标签');
    expect(patched).toContain('# 主营收系列');
    expect(patched).toContain('# 图例在底部');
    // Key order preserved: type < title < labels < series < options
    expect(patched.indexOf('type:')).toBeLessThan(patched.indexOf('title:'));
    expect(patched.indexOf('title:')).toBeLessThan(patched.indexOf('labels:'));
    expect(patched.indexOf('labels:')).toBeLessThan(patched.indexOf('series:'));
    expect(patched.indexOf('series:')).toBeLessThan(patched.indexOf('options:'));

    const reparsed = parseChartYaml(patched);
    expect(reparsed.ok).toBe(true);
    if (reparsed.ok) {
      expect(reparsed.spec.type).toBe('line');
      expect(reparsed.spec.title).toBe('2026 Q1 趋势');
      expect(reparsed.spec.series).toHaveLength(2);
      expect(reparsed.spec.series?.[0]?.color).toBe('#0d9488');
      expect(reparsed.spec.options).toEqual({ stacked: true, legend: 'top' });
    }
  });
});

describe('charts.render headless SVG & PNG engine', () => {
  it('renders valid SVG for all 6 chart types in light and dark themes', async () => {
    const types = ['bar', 'line', 'pie', 'doughnut', 'scatter', 'radar'] as const;
    for (const type of types) {
      const spec =
        type === 'scatter'
          ? { type, title: `测试 ${type}`, series: [{ name: '点集', data: [{ x: 1, y: 2 }, { x: 4, y: 7 }] }] }
          : {
              type,
              title: `测试 ${type}`,
              labels: ['甲', '乙', '丙'],
              series: [
                { name: '系列A', data: [10, 24, 16] },
                { name: '系列B', data: [8, 15, 20] },
              ],
              options: { stacked: type === 'bar', legend: 'bottom' as const },
            };
      const res = await renderChartArtifact({ spec, format: 'svg', theme: type === 'radar' ? 'dark' : 'light' });
      expect(res.format).toBe('svg');
      expect(res.mimeType).toBe('image/svg+xml');
      expect(res.svg).toContain('<svg');
      expect(res.svg).toContain(`测试 ${type}`);
      expect(res.dataUrl.startsWith('data:image/svg+xml;base64,')).toBe(true);
    }
  });

  it('renders valid PNG binary with PNG signature, IHDR, IDAT, and IEND chunks', async () => {
    const res = await renderChartArtifact({
      spec: {
        type: 'bar',
        title: '月度指标',
        labels: ['一月', '二月', '三月'],
        series: [{ name: '销量', data: [30, 55, 42] }],
      },
      format: 'png',
      width: 400,
      height: 240,
    });
    expect(res.format).toBe('png');
    expect(res.mimeType).toBe('image/png');
    expect(res.dataUrl.startsWith('data:image/png;base64,')).toBe(true);

    const bytes = Buffer.from(res.base64, 'base64');
    // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
    expect(Array.from(bytes.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(bytes.includes(Buffer.from('IHDR'))).toBe(true);
    expect(bytes.includes(Buffer.from('IDAT'))).toBe(true);
    expect(bytes.includes(Buffer.from('IEND'))).toBe(true);
    expect(res.base64.length).toBeLessThan(48_000);
  });

  it('accepts external data override separately from spec', async () => {
    const res = await renderChartArtifact({
      spec: { type: 'pie', title: '任务占比' },
      data: {
        labels: ['待办', '进行中', '已完成'],
        series: [{ name: '任务数', data: [5, 3, 12] }],
      },
      format: 'svg',
    });
    expect(res.svg).toContain('任务占比');
    expect(res.svg).toContain('已完成');
    expect(validateChartSpecObject({ type: 'bar', labels: ['A'], series: [{ name: 'S', data: [1] }] }).ok).toBe(true);
    expect(renderChartSvg({ type: 'bar', labels: ['A'], series: [{ name: 'S', data: [1] }] }, { labels: ['A'], series: [{ name: 'S', data: [1] }] })).toContain('<svg');
    expect(await renderChartPngBase64({ type: 'pie', labels: ['A'], series: [{ name: 'S', data: [1] }] }, { labels: ['A'], series: [{ name: 'S', data: [1] }] }, { width: 240, height: 160 })).toBeTruthy();
    expect(serializeChartSpecToYaml({ type: 'bar', labels: ['A'], series: [{ name: 'S', data: [1] }] })).toContain('type: bar');
  });
});

describe('charts Worker lifecycle, commands, event refresh, and assistant tools', () => {
  function createMockTano() {
    const commands = new Map<string, (ctx?: unknown) => Promise<void> | void>();
    const messageHandlers = new Map<string, (msg: PluginJson) => Promise<void> | void>();
    const services = new Map<string, (payload: PluginJson, caller: { pluginId: string }) => Promise<PluginJson> | PluginJson>();
    const tools = new Map<string, (args: Record<string, unknown>, ctx: { workspaceId: string; activeFileId?: string }) => Promise<PluginJson> | PluginJson>();
    const eventListeners: Array<(event: PluginEvent) => void> = [];
    const deactivateHandlers: Array<() => void> = [];

    let docContent = `# 销售报告\n\n| 月份 | 收入 |\n| --- | ---: |\n| 一月 | 100 |\n| 二月 | 200 |\n`;
    let docHash = 'hash-1';
    let activeSelection: PluginActiveEditorSnapshot = {
      fileId: 'doc-1',
      path: 'report.md',
      mode: 'rich',
      readOnly: false,
      selection: { from: docContent.indexOf('| 一月 |') + 2, to: docContent.indexOf('| 一月 |') + 2, empty: true },
      selectedText: '',
      hash: docHash,
    };

    const renderCustom = vi.fn(async () => {});
    const editorInsert = vi.fn(async (text: string) => {
      docContent += text;
      docHash = 'hash-inserted';
      return { fileId: 'doc-1', hash: docHash, status: 'applied' as const };
    });
    const documentsEdit = vi.fn(async (_id: string, edits: Array<{ from: number; to: number; insert: string }>) => {
      for (const e of [...edits].sort((a, b) => b.from - a.from)) {
        docContent = docContent.slice(0, e.from) + e.insert + docContent.slice(e.to);
      }
      docHash = 'hash-edited';
      return { id: 'doc-1', hash: docHash, status: 'applied' as const };
    });
    const toast = vi.fn(async () => {});
    const pick = vi.fn(async () => 'bar');

    const tano = {
      commands: {
        register: vi.fn(async (id: string, handler: (ctx?: unknown) => Promise<void> | void) => {
          commands.set(id, handler);
        }),
      },
      views: {
        renderCustom,
        onMessage: vi.fn((id: string, handler: (msg: PluginJson) => Promise<void> | void) => {
          messageHandlers.set(id, handler);
          return () => messageHandlers.delete(id);
        }),
        registerUiTreeProvider: vi.fn(() => () => {}),
      },
      documents: {
        read: vi.fn(async (id: string) => ({ id, path: 'report.md', content: docContent, hash: docHash })),
        edit: documentsEdit,
      },
      editor: {
        active: vi.fn(async () => activeSelection),
        insert: editorInsert,
      },
      objects: {
        query: vi.fn(async () => ({
          items: [
            { id: 'o1', hash: 'h1', object: { id: 'o1', type: 'event', name: 'A', description: '', properties: { status: '已完成' }, archived: false } },
            { id: 'o2', hash: 'h2', object: { id: 'o2', type: 'event', name: 'B', description: '', properties: { status: '待办' }, archived: false } },
          ],
        })),
      },
      ui: { toast, pick },
      services: {
        register: vi.fn(async (name: string, handler: (payload: PluginJson, caller: { pluginId: string }) => Promise<PluginJson> | PluginJson) => {
          services.set(name, handler);
        }),
      },
      assistant: {
        registerTool: vi.fn(async (name: string, handler: (args: Record<string, unknown>, ctx: { workspaceId: string; activeFileId?: string }) => Promise<PluginJson> | PluginJson) => {
          tools.set(name, handler);
        }),
      },
      events: {
        subscribe: vi.fn((handler: (event: PluginEvent) => void) => {
          eventListeners.push(handler);
          return () => {
            const idx = eventListeners.indexOf(handler);
            if (idx >= 0) eventListeners.splice(idx, 1);
          };
        }),
      },
      lifecycle: {
        onDeactivate: vi.fn((handler: () => void) => {
          deactivateHandlers.push(handler);
          return () => {};
        }),
      },
    } as unknown as TanoPluginApi;

    return {
      tano,
      commands,
      messageHandlers,
      services,
      tools,
      eventListeners,
      deactivateHandlers,
      renderCustom,
      editorInsert,
      documentsEdit,
      toast,
      pick,
      getDoc: () => docContent,
      setDoc: (next: string) => {
        docContent = next;
      },
      setReadOnly: (ro: boolean) => {
        activeSelection = { ...activeSelection, readOnly: ro };
      },
    };
  }

  it('handles slash insert, chart-from-table, table/object live refresh, services, assistantTools, and deactivation', async () => {
    vi.useFakeTimers();
    const env = createMockTano();
    await activate(env.tano);

    // 1. Slash command /图表
    await env.commands.get('insert-chart')!();
    expect(env.editorInsert).toHaveBeenCalledTimes(1);
    expect(env.getDoc()).toContain('```chart');

    // 2. Command: 从光标处表格生成图表
    await env.commands.get('chart-from-table')!();
    expect(env.pick).toHaveBeenCalledTimes(1);
    expect(env.documentsEdit).toHaveBeenCalledTimes(1);
    expect(env.getDoc()).toContain('table: 销售报告');

    // 3. Message resolve for source.table + debounced documents.changed refresh
    const onMsg = env.messageHandlers.get('chart-block')!;
    await onMsg({
      fileId: 'doc-1',
      language: 'chart',
      payload: { type: 'chart.resolve', requestKey: 'k-table', fileId: 'doc-1', source: { table: { table: '第一个表格' } } },
    });
    expect(env.renderCustom).toHaveBeenCalledTimes(1);
    const firstState = (env.renderCustom.mock.calls[0] as unknown as [string, { datasets: Record<string, { data: { series: { data: number[] }[] } }> }])[1];
    expect(firstState.datasets['k-table']!.data.series[0]!.data).toEqual([100, 200]);

    // Edit document and emit two rapid documents.changed events -> coalesced into one refresh
    env.setDoc(`# 销售报告\n\n| 月份 | 收入 |\n| --- | ---: |\n| 一月 | 150 |\n| 二月 | 260 |\n`);
    env.eventListeners.forEach((fn) => fn({ type: 'documents.changed', changes: [{ id: 'doc-1', kind: 'updated' }] }));
    env.eventListeners.forEach((fn) => fn({ type: 'documents.changed', changes: [{ id: 'doc-1', kind: 'updated' }] }));
    await vi.advanceTimersByTimeAsync(250);
    expect(env.renderCustom).toHaveBeenCalledTimes(2);
    const secondState = (env.renderCustom.mock.calls[1] as unknown as [string, { datasets: Record<string, { data: { series: { data: number[] }[] } }> }])[1];
    expect(secondState.datasets['k-table']!.data.series[0]!.data).toEqual([150, 260]);

    // 4. Service charts.render
    const rendered = (await env.services.get('render')!(
      { spec: { type: 'bar', title: '服务测试', labels: ['A', 'B'], series: [{ name: '值', data: [3, 9] }] }, format: 'svg' },
      { pluginId: 'task-insights' },
    )) as { format: string; svg: string };
    expect(rendered.format).toBe('svg');
    expect(rendered.svg).toContain('服务测试');

    // 5. Assistant tool render_chart (read) with source.objects
    const toolRender = (await env.tools.get('render_chart')!(
      { type: 'pie', title: '任务分布', source: { objects: { type: 'event', groupBy: 'status', aggregate: 'count' } }, format: 'svg' },
      { workspaceId: 'ws-1', activeFileId: 'doc-1' },
    )) as { format: string; dataUrl: string };
    expect(toolRender.format).toBe('svg');
    expect(toolRender.dataUrl.startsWith('data:image/svg+xml;base64,')).toBe(true);

    // 6. Assistant tool insert_chart (write)
    const toolInsert = (await env.tools.get('insert_chart')!(
      { fileId: 'doc-1', type: 'line', title: '助手插入', labels: ['W1', 'W2'], series: [{ name: '活跃', data: [10, 25] }] },
      { workspaceId: 'ws-1', activeFileId: 'doc-1' },
    )) as { fileId: string; status: string };
    expect(toolInsert.fileId).toBe('doc-1');
    expect(toolInsert.status).toBe('applied');
    expect(env.getDoc()).toContain('title: 助手插入');

    // 7. Deactivate cleans up subscriptions
    env.deactivateHandlers.forEach((fn) => fn());
    expect(env.eventListeners).toHaveLength(0);
    expect(env.messageHandlers.size).toBe(0);
  });
});

describe('source.table.dataTable schema, aggregation, and capability bridge integration', () => {
  it('parses and validates source.table { dataTable, view, groupBy, aggregate, valueField, filters, sort }', () => {
    const yaml = `# 数据表来源注释
type: bar
title: 采购预算统计
source:
  table:
    dataTable: 研发/采购.table.json
    view: 已购项
    groupBy: category
    aggregate: sum
    valueField: budget
    filters:
      - field: price
        operator: gt
        value: 100
    sort: desc
options:
  legend: bottom`;

    const parsed = parseChartYaml(yaml);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.spec.source?.dataTable).toEqual({
        dataTable: '研发/采购.table.json',
        view: '已购项',
        groupBy: 'category',
        aggregate: 'sum',
        valueField: 'budget',
        filters: [{ field: 'price', operator: 'gt', value: 100 }],
        sort: 'desc',
      });
      // Visual edit preserves comments and source.table.dataTable verbatim.
      const patched = patchChartYaml(yaml, { title: '新预算标题' });
      expect(patched).toContain('# 数据表来源注释');
      expect(patched).toContain('dataTable: 研发/采购.table.json');
      expect(patched).toContain('title: 新预算标题');

      const serialized = serializeChartSpecToYaml(parsed.spec);
      expect(parseChartYaml(serialized).ok).toBe(true);
    }

    // Missing valueField for sum fails with accurate path.
    const invalid = parseChartYaml(`type: bar\nsource:\n  table:\n    dataTable: test.table.json\n    groupBy: status\n    aggregate: sum`);
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.errors.some((e) => e.path === 'source.table.valueField')).toBe(true);
    }
  });

  it('aggregates data-table rows with formula values, column names, multiselect tags, and formula error warnings', () => {
    const columns: DataTableQueryColumn[] = [
      { id: 'category', name: '类型', type: 'multiselect' },
      { id: 'budget', name: '计入预算', type: 'formula' },
    ];
    const rows: DataTableQueryRow[] = [
      { id: 'r1', values: { category: ['硬件', '核心'], budget: 3200 } },
      { id: 'r2', values: { category: ['硬件'], budget: 900 } },
      { id: 'r3', values: { category: ['服务'], budget: 2400 } },
      { id: 'r4', values: { category: ['软件'], budget: null }, errors: { budget: '除数为零' } },
    ];

    const sumRes = aggregateDataTableRows(columns, rows, {
      dataTable: 'budget.table.json',
      groupBy: '类型',
      aggregate: 'sum',
      valueField: '计入预算',
      sort: 'desc',
    });
    expect(sumRes.ok).toBe(true);
    if (sumRes.ok) {
      expect(sumRes.data.labels).toEqual(['硬件', '核心', '服务']);
      expect(sumRes.data.series[0]?.data).toEqual([4100, 3200, 2400]);
      expect(sumRes.warnings.some((w) => w.includes('公式列'))).toBe(true);
    }

    const countRes = aggregateDataTableRows(columns, rows, {
      dataTable: 'budget.table.json',
      groupBy: 'category',
      aggregate: 'count',
      sort: 'desc',
    });
    expect(countRes.ok).toBe(true);
    if (countRes.ok) {
      expect(countRes.data.labels[0]).toBe('硬件');
      expect(countRes.data.series[0]?.data[0]).toBe(2);
    }
  });

  it('paginates data-tables.query via nextCursor and returns a clear prompt when provider is absent', async () => {
    // 1. Provider unavailable
    const absentRes = await queryAndAggregateDataTable(
      {
        services: {
          register: vi.fn(),
          available: vi.fn(async () => false),
          call: vi.fn(),
        },
      },
      { dataTable: 'budget.table.json', groupBy: 'status', aggregate: 'count' },
    );
    expect(absentRes.ok).toBe(false);
    if (!absentRes.ok) {
      expect(absentRes.code).toBe('PROVIDER_UNAVAILABLE');
      expect(absentRes.error).toContain('tano.data-tables');
    }

    // 2. Multi-page query via data-tables.query
    const call = vi
      .fn()
      .mockResolvedValueOnce({
        columns: [
          { id: 'status', name: '状态', type: 'select' },
          { id: 'cost', name: '金额', type: 'formula' },
        ],
        rows: [
          { id: 'r1', values: { status: '已购', cost: 100 } },
          { id: 'r2', values: { status: '待定', cost: 50 } },
        ],
        nextCursor: '2',
      })
      .mockResolvedValueOnce({
        columns: [
          { id: 'status', name: '状态', type: 'select' },
          { id: 'cost', name: '金额', type: 'formula' },
        ],
        rows: [{ id: 'r3', values: { status: '已购', cost: 250 } }],
      });

    const okRes = await queryAndAggregateDataTable(
      {
        services: {
          register: vi.fn(),
          available: vi.fn(async () => true),
          call,
        },
      },
      { dataTable: 'budget.table.json', view: '已购项', groupBy: 'status', aggregate: 'sum', valueField: 'cost' },
    );
    expect(call).toHaveBeenCalledTimes(2);
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.loaded).toBe(3);
      expect(okRes.data.labels).toEqual(['已购', '待定']);
      expect(okRes.data.series[0]?.data).toEqual([350, 50]);
    }
  });

  it('refreshes data-table chart on workspace.changed and degrades cleanly when tano.data-tables turns off', async () => {
    vi.useFakeTimers();
    let providerAvailable = true;
    let currentRows: DataTableQueryRow[] = [
      { id: 'r1', values: { category: '硬件', cost: 1000 } },
      { id: 'r2', values: { category: '软件', cost: 400 } },
    ];
    const messageHandlers = new Map<string, (msg: PluginJson) => void | Promise<void>>();
    const eventListeners: Array<(event: { type: string }) => void> = [];
    const renderCustom = vi.fn(async () => {});

    const tano = {
      views: {
        render: vi.fn(async () => {}),
        renderCustom,
        setHeader: vi.fn(async () => {}),
        open: vi.fn(async () => {}),
        onMessage: (viewId: string, handler: (msg: PluginJson) => void | Promise<void>) => {
          messageHandlers.set(viewId, handler);
          return () => messageHandlers.delete(viewId);
        },
        registerUiTreeProvider: vi.fn(() => () => {}),
      },
      commands: { register: vi.fn(async () => () => {}) },
      services: {
        register: vi.fn(async () => () => {}),
        available: vi.fn(async (pluginId: string, service: string) =>
          pluginId === 'data-tables' && service === 'query' ? providerAvailable : false,
        ),
        call: vi.fn(async () => ({
          columns: [
            { id: 'category', name: '分类', type: 'select' },
            { id: 'cost', name: '费用', type: 'formula' },
          ],
          rows: currentRows,
        })),
      },
      assistant: { registerTool: vi.fn(async () => () => {}) },
      events: {
        subscribe: (fn: (event: { type: string }) => void) => {
          eventListeners.push(fn);
          return () => {
            const idx = eventListeners.indexOf(fn);
            if (idx >= 0) eventListeners.splice(idx, 1);
          };
        },
      },
      ui: { toast: vi.fn(async () => {}), pick: vi.fn(async () => null) },
      editor: { active: vi.fn(async () => null), insert: vi.fn(async () => ({ fileId: 'd', status: 'applied' })) },
      documents: { read: vi.fn(), edit: vi.fn() },
      objects: { query: vi.fn() },
      lifecycle: { onDeactivate: vi.fn() },
    } as unknown as TanoPluginApi;

    await activate(tano);
    const onMsg = messageHandlers.get('chart-block')!;
    await onMsg({
      fileId: 'doc-1',
      language: 'chart',
      payload: {
        type: 'chart.resolve',
        requestKey: 'k-dt',
        fileId: 'doc-1',
        source: {
          dataTable: {
            dataTable: 'budget.table.json',
            groupBy: 'category',
            aggregate: 'sum',
            valueField: 'cost',
          },
        },
      },
    });
    expect(renderCustom).toHaveBeenCalledTimes(1);
    const snap1 = (renderCustom.mock.calls[0] as unknown as [string, { datasets: Record<string, { status: string; data?: { series: { data: number[] }[] } }> }])[1];
    expect(snap1.datasets['k-dt']?.status).toBe('ok');
    expect(snap1.datasets['k-dt']?.data?.series[0]?.data).toEqual([1000, 400]);

    // Data table modified -> workspace.changed triggers debounced refresh
    currentRows = [
      { id: 'r1', values: { category: '硬件', cost: 1800 } },
      { id: 'r2', values: { category: '软件', cost: 400 } },
    ];
    eventListeners.forEach((fn) => fn({ type: 'workspace.changed' }));
    await vi.advanceTimersByTimeAsync(250);
    expect(renderCustom).toHaveBeenCalledTimes(2);
    const snap2 = (renderCustom.mock.calls[1] as unknown as [string, { datasets: Record<string, { status: string; data?: { series: { data: number[] }[] } }> }])[1];
    expect(snap2.datasets['k-dt']?.data?.series[0]?.data).toEqual([1800, 400]);

    // Disable tano.data-tables -> workspace.changed transitions to PROVIDER_UNAVAILABLE prompt
    providerAvailable = false;
    eventListeners.forEach((fn) => fn({ type: 'workspace.changed' }));
    await vi.advanceTimersByTimeAsync(250);
    expect(renderCustom).toHaveBeenCalledTimes(3);
    const snap3 = (renderCustom.mock.calls[2] as unknown as [string, { datasets: Record<string, { status: string; code?: string; error?: string }> }])[1];
    expect(snap3.datasets['k-dt']?.status).toBe('error');
    expect(snap3.datasets['k-dt']?.code).toBe('PROVIDER_UNAVAILABLE');
    expect(snap3.datasets['k-dt']?.error).toContain('tano.data-tables');
  });
});
