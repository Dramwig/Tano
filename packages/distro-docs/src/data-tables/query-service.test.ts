// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import { createKernel, KERNEL_ABI_VERSION } from '@tano.page/kernel';
import type { DataTable, PluginJson } from '@tano.page/protocol';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CAPABILITY_BRIDGE_MAX_PAYLOAD_BYTES,
  CapabilityBridgeError,
  createCapabilityBridge,
} from '@tano.page/workbench/kernel-host/factory/capability-bridge';
import {
  createFactoryModuleLoader,
  factoryCapabilityNames,
  provideFactoryContributionCapabilities,
} from '@tano.page/workbench/kernel-host/factory/modules';
import { configureWorkbench } from '@tano.page/workbench/runtime';
import { createWorkbenchContributionRegistry, type FactoryContributionContext } from '@tano.page/workbench/shell/contributions';
import { useTrustedAssistantTools } from '@tano.page/workbench/shell/contributions/assistant-tools';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import { dataTablesContribution } from './contribution';
import {
  DATA_TABLES_QUERY_APPROVAL_SUMMARY,
  DATA_TABLE_QUERY_SANDBOX_MAX_BYTES,
  executeDataTableQuery,
  type DataTableListResponse,
  type DataTableQueryResponse,
} from './query-service';

function makeSampleTable(overrides?: Partial<DataTable>): DataTable {
  return {
    version: 1,
    id: 'a1b2c3',
    name: '采购清单',
    archived: false,
    fields: [
      { id: 'name', name: '名称', type: 'text' },
      { id: 'category', name: '类型', type: 'select', options: ['硬件', '软件', '服务'] },
      { id: 'price', name: '单价', type: 'number' },
      { id: 'qty', name: '数量', type: 'number' },
      { id: 'status', name: '状态', type: 'select', options: ['待定', '已购', '取消'] },
      { id: 'subtotal', name: '小计', type: 'formula', formula: '[price] * [qty]' },
      {
        id: 'budget',
        name: '计入预算',
        type: 'formula',
        formula: 'IF([status] = "已购", [subtotal], 0)',
      },
      { id: 'badFormula', name: '错误公式', type: 'formula', formula: '[price] / 0' },
    ],
    rows: [
      { id: 'r1', values: { name: '显卡', category: '硬件', price: 3200, qty: 1, status: '已购' } },
      { id: 'r2', values: { name: '内存', category: '硬件', price: 450, qty: 2, status: '已购' } },
      { id: 'r3', values: { name: 'IDE 订阅', category: '软件', price: 120, qty: 5, status: '待定' } },
      { id: 'r4', values: { name: '云服务器', category: '服务', price: 800, qty: 3, status: '已购' } },
      { id: 'r5', values: { name: '旧主板', category: '硬件', price: 600, qty: 1, status: '取消' } },
    ],
    views: [
      {
        id: 'v_all',
        name: '全部',
        type: 'table',
        filters: [],
        sorts: [],
        groupBy: '',
        hiddenFields: ['badFormula'],
        widths: {},
        aggregates: {},
        wrap: false,
        freeze: true,
      },
      {
        id: 'v_bought',
        name: '已购项',
        type: 'table',
        filters: [{ id: 'f1', field: 'status', operator: 'eq', value: '已购' }],
        sorts: [{ field: 'budget', direction: 'desc' }],
        groupBy: '',
        hiddenFields: ['badFormula', 'status'],
        widths: {},
        aggregates: {},
        wrap: false,
        freeze: true,
      },
    ],
    ...overrides,
  };
}

describe('executeDataTableQuery (pure query engine)', () => {
  it('evaluates formula columns and surfaces per-row formula errors without crashing', () => {
    const table = makeSampleTable();
    const res = executeDataTableQuery(table, {
      fileId: 'a1b2c3',
      columns: ['name', 'subtotal', '计入预算', 'badFormula'],
    });
    expect(res.columns).toEqual([
      { id: 'name', name: '名称', type: 'text' },
      { id: 'subtotal', name: '小计', type: 'formula' },
      { id: 'budget', name: '计入预算', type: 'formula' },
      { id: 'badFormula', name: '错误公式', type: 'formula' },
    ]);
    expect(res.rows[0]).toEqual({
      id: 'r1',
      values: { name: '显卡', subtotal: 3200, budget: 3200, badFormula: null },
      errors: { badFormula: '除数为零' },
    });
    expect(res.rows[1]!.values).toEqual({
      name: '内存',
      subtotal: 900,
      budget: 900,
      badFormula: null,
    });
    expect(res.rows[2]!.values).toEqual({
      name: 'IDE 订阅',
      subtotal: 600,
      budget: 0,
      badFormula: null,
    });
  });

  it('applies view filters, sorts, and hiddenFields, and supports combining extra filters/sort override', () => {
    const table = makeSampleTable();
    // View by name: 已购项 (filters status=已购, sorts budget desc, hides badFormula & status)
    const viewRes = executeDataTableQuery(table, {
      fileId: 'a1b2c3',
      viewId: '已购项',
    });
    expect(viewRes.columns.map((c) => c.id)).not.toContain('badFormula');
    expect(viewRes.columns.map((c) => c.id)).not.toContain('status');
    expect(viewRes.rows.map((r) => r.id)).toEqual(['r1', 'r4', 'r2']);
    expect(viewRes.rows.map((r) => r.values.budget)).toEqual([3200, 2400, 900]);

    // Extra filter on formula column + explicit ascending sort override
    const refined = executeDataTableQuery(table, {
      fileId: 'a1b2c3',
      viewId: 'v_bought',
      columns: ['name', 'budget'],
      filters: [{ field: 'budget', operator: 'gt', value: 1000 }],
      sort: { field: 'budget', direction: 'asc' },
    });
    expect(refined.rows.map((r) => [r.id, r.values.budget])).toEqual([
      ['r4', 2400],
      ['r1', 3200],
    ]);
  });

  it('paginates deterministically with limit and cursor', () => {
    const table = makeSampleTable();
    const collected: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = executeDataTableQuery(table, {
        fileId: 'a1b2c3',
        columns: ['name', 'price'],
        sort: [{ field: 'price', direction: 'asc' }],
        limit: 2,
        ...(cursor ? { cursor } : {}),
      });
      pages++;
      collected.push(...page.rows.map((r) => r.id));
      cursor = page.nextCursor;
    } while (cursor);

    expect(pages).toBe(3);
    expect(collected).toEqual(['r3', 'r2', 'r5', 'r4', 'r1']);
  });

  it('auto-paginates strictly below the 64 KiB capability bridge payload limit', () => {
    const bigText = '数据记录内容_'.repeat(60); // ~1.2 KiB UTF-8 per row
    const rows = Array.from({ length: 120 }, (_, i) => ({
      id: `row_${i}`,
      values: { name: `项目 ${i} - ${bigText}`, price: i * 10 },
    }));
    const table = makeSampleTable({
      fields: [
        { id: 'name', name: '名称', type: 'text' },
        { id: 'price', name: '价格', type: 'number' },
      ],
      rows,
      views: [makeSampleTable().views[0]!],
    });

    const encoder = new TextEncoder();
    const collected: string[] = [];
    let cursor: string | undefined;
    let pageCount = 0;
    do {
      const page = executeDataTableQuery(table, {
        fileId: 'a1b2c3',
        limit: 500,
        ...(cursor ? { cursor } : {}),
      });
      pageCount++;
      const bytes = encoder.encode(JSON.stringify(page)).length;
      expect(bytes).toBeLessThanOrEqual(DATA_TABLE_QUERY_SANDBOX_MAX_BYTES);
      expect(bytes).toBeLessThanOrEqual(CAPABILITY_BRIDGE_MAX_PAYLOAD_BYTES);
      expect(page.rows.length).toBeGreaterThan(0);
      collected.push(...page.rows.map((r) => r.id));
      cursor = page.nextCursor;
    } while (cursor);

    expect(pageCount).toBeGreaterThan(1);
    expect(collected).toHaveLength(120);
  });

  it('rejects with PAYLOAD_TOO_LARGE when a single row alone exceeds the byte cap', () => {
    const huge = 'x'.repeat(70 * 1024);
    const table = makeSampleTable({
      fields: [{ id: 'name', name: '名称', type: 'text' }],
      rows: [{ id: 'r_huge', values: { name: huge } }],
      views: [makeSampleTable().views[0]!],
    });
    expect(() =>
      executeDataTableQuery(table, { fileId: 'a1b2c3' }),
    ).toThrow(CapabilityBridgeError);
    try {
      executeDataTableQuery(table, { fileId: 'a1b2c3' });
    } catch (error) {
      expect((error as CapabilityBridgeError).code).toBe('PAYLOAD_TOO_LARGE');
    }
  });
});

describe('tano.data-tables capabilities via CapabilityBridge and assistant tools', () => {
  beforeEach(() => {
    localStorage.clear();
    Object.defineProperty(globalThis.crypto, 'subtle', {
      value: webcrypto.subtle,
      configurable: true,
    });
    const queues = new Map<string, Promise<unknown>>();
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: (name: string, action: () => unknown) => {
          const next = (queues.get(name) ?? Promise.resolve()).then(action);
          queues.set(name, next.catch(() => {}));
          return next;
        },
      },
    });
  });

  async function bootDataTablesEnv() {
    const adapter = new DemoAdapter();
    const pinia = configureWorkbench(createPinia(), { adapter, native: false, mobile: false });
    setActivePinia(pinia);
    const store = useWorkspaceStore(pinia);
    await store.initialize();

    // Seed two data tables in different folders to test pathScopes & live edits.
    const tableA = makeSampleTable({ id: 'aa1122', name: '研发采购' });
    const tableB = makeSampleTable({
      id: 'bb3344',
      name: '财务机密',
      rows: [{ id: 's1', values: { name: '机密条目', category: '服务', price: 9999, qty: 1, status: '已购' } }],
    });
    await adapter.createFolder('研发');
    await adapter.createFolder('财务');
    await adapter.create('研发/研发采购.table.json', JSON.stringify(tableA, null, 2) + '\n');
    await adapter.create('财务/财务机密.table.json', JSON.stringify(tableB, null, 2) + '\n');
    await store.refresh();

    const kernel = createKernel();
    const registry = createWorkbenchContributionRegistry();
    const bridge = createCapabilityBridge();
    await kernel.load({
      manifest: {
        id: 'tano.workbench',
        version: '1',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        provides: factoryCapabilityNames,
      },
      activate(ctx) {
        provideFactoryContributionCapabilities(ctx, registry);
      },
    });

    const context = { pinia, store, native: false, mobile: false } as FactoryContributionContext;
    const loader = createFactoryModuleLoader(kernel, registry, context, {
      onError: vi.fn(),
      capabilityBridge: bridge,
      definitions: [dataTablesContribution],
    });
    await loader.start();
    await vi.waitFor(() =>
      expect(store.dataTableRecords.some((r) => r.path === '研发/研发采购.table.json')).toBe(true),
    );
    return { adapter, pinia, store, bridge, loader };
  }

  it('exposes data-tables.query and data-tables.list to sandbox with approval summary and enforces pathScopes', async () => {
    const { store, bridge, loader } = await bootDataTablesEnv();

    const approval = bridge.describeForApproval('data-tables', 'query');
    expect(approval).toEqual({
      capabilityName: 'data-tables.query',
      providerModuleId: 'tano.data-tables',
      approvalSummary: DATA_TABLES_QUERY_APPROVAL_SUMMARY,
      exposed: true,
    });

    // Unscoped caller sees both tables.
    const allTables = await bridge.callTrustedCapabilityFromSandbox<DataTableListResponse>(
      { moduleId: 'charts', origin: 'user' },
      'data-tables',
      'list',
      {},
    );
    expect(allTables.tables.map((t) => t.path)).toContain('研发/研发采购.table.json');
    expect(allTables.tables.map((t) => t.path)).toContain('财务/财务机密.table.json');

    // Scoped caller limited to 研发/ only sees 研发/ tables.
    const scopedList = await bridge.callTrustedCapabilityFromSandbox<DataTableListResponse>(
      { moduleId: 'scoped-plugin', origin: 'workspace', pathScopes: ['研发/'] },
      'data-tables',
      'list',
      {},
    );
    expect(scopedList.tables.map((t) => t.path)).toEqual(['研发/研发采购.table.json']);

    // Scoped caller can query inside 研发/.
    const allowed = await bridge.callTrustedCapabilityFromSandbox<DataTableQueryResponse>(
      { moduleId: 'scoped-plugin', origin: 'workspace', pathScopes: ['研发/'] },
      'data-tables',
      'query',
      { path: '研发/研发采购.table.json', viewId: '已购项', columns: ['name', 'budget'] } as PluginJson,
    );
    expect(allowed.rows.map((r) => r.values.name)).toEqual(['显卡', '云服务器', '内存']);

    // Scoped caller querying outside 研发/ by path is rejected with PERMISSION_DENIED.
    await expect(
      bridge.callTrustedCapabilityFromSandbox(
        { moduleId: 'scoped-plugin', origin: 'workspace', pathScopes: ['研发/'] },
        'data-tables',
        'query',
        { path: '财务/财务机密.table.json' } as PluginJson,
      ),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });

    // Scoped caller querying outside 研发/ by fileId is ALSO rejected with PERMISSION_DENIED.
    const secretFile = store.workspace!.files.find((f) => f.path === '财务/财务机密.table.json')!;
    await expect(
      bridge.callTrustedCapabilityFromSandbox(
        { moduleId: 'scoped-plugin', origin: 'workspace', pathScopes: ['研发/'] },
        'data-tables',
        'query',
        { fileId: secretFile.id } as PluginJson,
      ),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });

    // Live in-memory draft edit is immediately visible to data-tables.query.
    const devRecord = store.dataTableRecords.find((r) => r.path === '研发/研发采购.table.json')!;
    store.editDataTable(devRecord.fileId, (draft) => {
      draft.rows.push({
        id: 'r6',
        values: { name: '新服务器', category: '硬件', price: 5000, qty: 2, status: '已购' },
      });
    });
    const afterEdit = await bridge.callTrustedCapabilityFromSandbox<DataTableQueryResponse>(
      { moduleId: 'charts', origin: 'user' },
      'data-tables',
      'query',
      { fileId: devRecord.fileId, viewId: '已购项', columns: ['name', 'budget'] } as PluginJson,
    );
    expect(afterEdit.rows[0]!.values).toEqual({ name: '新服务器', budget: 10000 });

    await loader.stop();
  });

  it('withdraws capabilities and assistant tools on unload and restores them on reload', async () => {
    const { pinia, bridge, loader } = await bootDataTablesEnv();

    const toolsRegistry = useTrustedAssistantTools(pinia);
    const provider = toolsRegistry.findByNamespace('tano.data-tables');
    expect(provider).toBeDefined();
    expect(provider!.listTools({ workspaceReadOnly: false, inline: false, background: false }).map((t) => t.function.name)).toEqual([
      'list_data_tables',
      'query_data_table',
    ]);

    const toolRes = await provider!.executeTool(
      'query_data_table',
      { path: '研发/研发采购.table.json', columns: ['name', 'subtotal'], limit: 2 },
      { workspaceId: 'ws', runId: 'run1', readOnly: true, signal: new AbortController().signal },
    );
    expect(toolRes.kind).toBe('result');
    expect((toolRes as { kind: 'result'; data: DataTableQueryResponse }).data.rows).toHaveLength(2);
    expect((toolRes as { kind: 'result'; data: DataTableQueryResponse }).data.nextCursor).toBe('2');

    // Unload withdraws capabilities & fires bridge change notification.
    const onChanged = vi.fn();
    const off = bridge.onTrustedCapabilitiesChanged(onChanged);
    await loader.unload('tano.data-tables');
    expect(onChanged).toHaveBeenCalled();
    expect(bridge.isTrustedCapabilityAvailableForSandbox('data-tables', 'query')).toBe(false);
    expect(bridge.isTrustedCapabilityAvailableForSandbox('data-tables', 'list')).toBe(false);
    expect(toolsRegistry.findByNamespace('tano.data-tables')).toBeUndefined();

    await expect(
      bridge.callTrustedCapabilityFromSandbox(
        { moduleId: 'charts', origin: 'user' },
        'data-tables',
        'query',
        { path: '研发/研发采购.table.json' } as PluginJson,
      ),
    ).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });

    // Reload restores both capabilities and assistant tools.
    await loader.load('tano.data-tables');
    expect(bridge.isTrustedCapabilityAvailableForSandbox('data-tables', 'query')).toBe(true);
    expect(toolsRegistry.findByNamespace('tano.data-tables')).toBeDefined();

    off();
    await loader.stop();
  });
});
