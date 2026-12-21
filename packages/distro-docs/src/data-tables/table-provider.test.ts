// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import type { DataTable } from '@tano.page/protocol';
import { WorkbenchUiTreeHost } from '@tano.page/workbench/protocol-registry';
import { createDataTableUiProvider } from './table-provider';

describe('Data Table AUTP Provider', () => {
  it('drills down into data-table schema and views', async () => {
    const sampleTable = {
      version: 1,
      id: 'tbl1',
      name: '里程碑',
      archived: false,
      fields: [{ id: 'f1', name: '标题', type: 'text' }],
      rows: [{ id: 'r1', values: { f1: 'M1' } }],
      views: [
        { id: 'v1', name: '全部任务', type: 'table', filters: [], sorts: [] },
        { id: 'v2', name: '看板', type: 'board', filters: [], sorts: [] },
      ],
    } as unknown as DataTable;

    const host = new WorkbenchUiTreeHost({
      buildRoot: () => ({
        root: {
          id: 'workbench',
          kind: 'app',
          children: [{ id: 'tab:table:tbl1', kind: 'table_tab', label: '里程碑' }],
        },
      }),
      executeAction: () => {},
    });

    let activeView = 'v1';
    const switchSpy = vi.fn((_tabId: string, viewId: string) => {
      activeView = viewId;
    });

    host.registerProvider(
      createDataTableUiProvider({
        getTableByTabId: (id) => (id === 'table:tbl1' ? sampleTable : undefined),
        getActiveViewId: () => activeView,
        switchView: switchSpy,
      }),
    );

    const drilled = await host.inspect({ nodeId: 'tab:table:tbl1', format: 'compact', depth: 2 });
    expect(drilled.compact).toContain('section#tab:table:tbl1:schema "表结构概览" (fields=1, rows=1, views=2)');
    expect(drilled.compact).toContain('item#tab:table:tbl1:view:v1 "全部任务" (viewId=v1, type=table, active=true, filters=0, sorts=0)');
    expect(drilled.compact).toContain('item#tab:table:tbl1:view:v2 "看板" (viewId=v2, type=board, active=false, filters=0, sorts=0) [switch_view]');

    const switched = await host.act(
      { nodeId: 'tab:table:tbl1:view:v2', action: 'switch_view' },
      { access: 'review' },
    );
    expect(switched.ok).toBe(true);
    expect(switchSpy).toHaveBeenCalledWith('table:tbl1', 'v2');
    expect(activeView).toBe('v2');
  });
});
