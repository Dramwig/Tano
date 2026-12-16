import type { DataTable, DataValue } from '@tano.page/protocol';
import { parseCellInput } from './data-tables';

/**
 * Values for a record created by a page button. Keys may be field names or ids; empty date
 * fields default to today so a "new expense" lands on the right day without typing.
 */
export function buttonRecordValues(table: DataTable, prefill: Record<string, string>, today: string) {
  const values: Record<string, DataValue> = {};
  for (const [key, text] of Object.entries(prefill)) {
    const field = table.fields.find((item) => item.id === key) ?? table.fields.find((item) => item.name === key);
    if (!field) throw new Error(`按钮预填的字段「${key}」不存在`);
    if (field.type === 'formula') throw new Error(`公式字段「${field.name}」不能预填`);
    values[field.id] = parseCellInput(field, text);
  }
  for (const field of table.fields)
    if (field.type === 'date' && values[field.id] === undefined) values[field.id] = today;
  return values;
}
