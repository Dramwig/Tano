// SPDX-License-Identifier: Apache-2.0
import type { AssistantRequest, PluginJson } from '@tano.page/protocol';
import type { TrustedAssistantToolsProvider } from '@tano.page/workbench/shell/contributions/assistant-tools';
import {
  DATA_TABLE_LIST_SANDBOX_SCHEMA,
  DATA_TABLE_QUERY_ASSISTANT_MAX_BYTES,
  DATA_TABLE_QUERY_SANDBOX_SCHEMA,
  parseDataTableListPayload,
  parseDataTableQueryPayload,
  type DataTablesListCapability,
  type DataTablesQueryCapability,
} from './query-service';

export const DATA_TABLES_EXTENSION_NAMESPACE = 'tano.data-tables';

const TOOL_LABELS: Record<string, string> = {
  list_data_tables: '列出工作区数据表',
  query_data_table: '查询数据表结构与行记录',
};

export function buildDataTablesAssistantTools(): NonNullable<AssistantRequest['tools']> {
  return [
    {
      type: 'function',
      function: {
        name: 'list_data_tables',
        description: '只读列出当前工作区中所有可见的 .table.json 数据表（返回 id、path、name）。',
        parameters: DATA_TABLE_LIST_SANDBOX_SCHEMA,
      },
    },
    {
      type: 'function',
      function: {
        name: 'query_data_table',
        description:
          '只读查询工作区数据表的列定义与行记录（自动计算公式列，支持视图、筛选、排序、列投影与分页）。优先用于数据分析与汇总，避免整表读取原始 JSON。',
        parameters: DATA_TABLE_QUERY_SANDBOX_SCHEMA,
      },
    },
  ];
}

/**
 * Registers read-only data-table query tools for the assistant by directly reusing
 * `data-tables.list` and `data-tables.query` capabilities (single implementation, no duplication).
 */
export function createDataTablesAssistantToolsProvider(options: {
  hasWorkspace(): boolean;
  queryCapability: DataTablesQueryCapability;
  listCapability: DataTablesListCapability;
}): TrustedAssistantToolsProvider {
  return {
    id: 'data-tables',
    namespace: DATA_TABLES_EXTENSION_NAMESPACE,
    summary: '数据表查询：列出工作区 .table.json 数据表，并按视图、筛选、排序、公式计算与分页查询记录',
    listTools({ inline, background }) {
      if (inline || background || !options.hasWorkspace()) return [];
      return buildDataTablesAssistantTools();
    },
    toolLabel(name) {
      return TOOL_LABELS[name];
    },
    async executeTool(name, args, context) {
      context.signal.throwIfAborted();
      if (!options.hasWorkspace()) {
        throw new Error('当前未打开工作区');
      }
      if (name === 'list_data_tables') {
        const req = parseDataTableListPayload(args as PluginJson);
        const data = await options.listCapability.list(req, {
          maxBytes: DATA_TABLE_QUERY_ASSISTANT_MAX_BYTES,
        });
        return { kind: 'result', data };
      }
      if (name === 'query_data_table') {
        const req = parseDataTableQueryPayload(args as PluginJson);
        const data = await options.queryCapability.query(req, {
          maxBytes: DATA_TABLE_QUERY_ASSISTANT_MAX_BYTES,
        });
        return { kind: 'result', data };
      }
      throw new Error(`未知数据表助手工具：${name}`);
    },
  };
}
