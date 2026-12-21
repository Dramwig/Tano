import { expect, it } from 'vitest';
import type { DataTable } from '@tano.page/protocol';
import { buttonRecordValues } from './data-table-actions';
import { parseDataTableTarget } from '@tano.page/workspace/documents/host-blocks';

const table: DataTable = {
  version: 1, id: 'abc123', name: '收支', archived: false, rows: [], views: [],
  fields: [
    { id: 'name', name: '摘要', type: 'text' },
    { id: 'date', name: '日期', type: 'date' },
    { id: 'type', name: '类型', type: 'select', options: ['支出', '收入'] },
    { id: 'paid', name: '已支付', type: 'checkbox' },
    { id: 'total', name: '合计', type: 'formula', formula: '1' },
  ],
};

it('prefills button records by field name or id and dates them today', () => {
  expect(buttonRecordValues(table, { 类型: '支出', paid: '是' }, '2026-12-11')).toEqual({ type: '支出', paid: true, date: '2026-12-11' });
  expect(() => buttonRecordValues(table, { 类型: '转账' }, '2026-12-11')).toThrow();
  expect(() => buttonRecordValues(table, { 不存在: 'x' }, '2026-12-11')).toThrow('不存在');
  expect(() => buttonRecordValues(table, { 合计: '1' }, '2026-12-11')).toThrow('公式');
});

it('resolves embed and button targets relative to the page', () => {
  expect(parseDataTableTarget('收支记录.table.json?类型=支出&已支付=是#全部', '理财/README.md')).toEqual({
    path: '理财/收支记录.table.json', view: '全部', values: { 类型: '支出', 已支付: '是' },
  });
  expect(parseDataTableTarget('../a%20b.table.json#%E7%9C%8B%E6%9D%BF', '理财/子页/页.md')).toEqual({ path: '理财/a b.table.json', view: '看板', values: {} });
  expect(parseDataTableTarget('../../x.table.json', 'a.md')).toBeNull();
});
