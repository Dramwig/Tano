// SPDX-License-Identifier: Apache-2.0
import {
  dataEvaluator,
  dataTableName,
  dataViewRows,
  isDataTableFilePath,
  isWorkspaceInternalPath,
  matchesPluginPathScopes,
  parseDataTable,
  pathKey,
  validatePath,
  type DataField,
  type DataFieldType,
  type DataFilter,
  type DataTable,
  type DataValue,
  type DataView,
  type PluginJson,
  type Workspace,
  type WorkspaceAdapter,
} from '@tano.page/protocol';
import {
  CAPABILITY_BRIDGE_MAX_PAYLOAD_BYTES,
  CapabilityBridgeError,
} from '@tano.page/workbench/kernel-host/factory/capability-bridge';
import type { WorkspaceDataTableRecordLike } from '@tano.page/workbench/stores/ports/workspace-data-table-port';

export const DATA_TABLES_QUERY_CAPABILITY = 'data-tables.query';
export const DATA_TABLES_LIST_CAPABILITY = 'data-tables.list';

export const DATA_TABLES_QUERY_APPROVAL_SUMMARY = '只读查询工作区数据表的列结构与行记录';
export const DATA_TABLES_LIST_APPROVAL_SUMMARY = '只读列出工作区中可见的数据表名称与路径';

/** Safe per-page response cap below the 64 KiB capability bridge limit. */
export const DATA_TABLE_QUERY_SANDBOX_MAX_BYTES = 60 * 1024;
/** Safe per-page response cap below the 32 KiB assistant tool limit. */
export const DATA_TABLE_QUERY_ASSISTANT_MAX_BYTES = 28 * 1024;
export const DATA_TABLE_QUERY_DEFAULT_LIMIT = 200;
export const DATA_TABLE_QUERY_MAX_LIMIT = 1000;

export const DATA_TABLE_FILTER_OPERATORS = [
  'eq',
  'ne',
  'contains',
  'empty',
  'notEmpty',
  'gt',
  'lt',
] as const;

export interface DataTableQueryFilter {
  field: string;
  operator: DataFilter['operator'];
  value?: string | number | boolean | null;
}

export interface DataTableQuerySort {
  field: string;
  direction?: 'asc' | 'desc';
}

export interface DataTableQueryRequest {
  fileId?: string;
  path?: string;
  viewId?: string;
  columns?: string[];
  filters?: DataTableQueryFilter[];
  sort?: DataTableQuerySort | DataTableQuerySort[];
  limit?: number;
  cursor?: string;
}

export interface DataTableQueryColumn {
  id: string;
  name: string;
  type: DataFieldType;
}

export interface DataTableQueryRow {
  id: string;
  values: Record<string, DataValue>;
  errors?: Record<string, string>;
}

export interface DataTableQueryResponse {
  columns: DataTableQueryColumn[];
  rows: DataTableQueryRow[];
  nextCursor?: string;
}

export interface DataTableListRequest {
  limit?: number;
  cursor?: string;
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

export interface DataTableQueryExecOptions {
  readonly pathScopes?: readonly string[];
  readonly maxBytes?: number;
}

export interface DataTablesQueryCapability {
  query(
    request: DataTableQueryRequest,
    options?: DataTableQueryExecOptions,
  ): Promise<DataTableQueryResponse>;
}

export interface DataTablesListCapability {
  list(
    request?: DataTableListRequest,
    options?: DataTableQueryExecOptions,
  ): Promise<DataTableListResponse>;
}

export const DATA_TABLE_QUERY_SANDBOX_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    fileId: { type: 'string', description: '数据表工作区文件 ID（与 path 二选一）' },
    path: { type: 'string', description: '数据表工作区相对路径，如 配件选择.table.json（与 fileId 二选一）' },
    viewId: { type: 'string', description: '可选：视图 ID 或视图名称，复用其筛选、排序与可见列' },
    columns: {
      type: 'array',
      items: { type: 'string' },
      description: '可选：要返回的列 ID 或列名数组',
    },
    filters: {
      type: 'array',
      description: '可选：额外筛选条件（与视图筛选取交集）',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['field', 'operator'],
        properties: {
          field: { type: 'string' },
          operator: { type: 'string', enum: [...DATA_TABLE_FILTER_OPERATORS] },
          value: {},
        },
      },
    },
    sort: {
      description: '可选：排序规则，支持单个 { field, direction } 或数组',
    },
    limit: {
      type: 'integer',
      minimum: 1,
      maximum: DATA_TABLE_QUERY_MAX_LIMIT,
      description: '单页最大行数（默认 200，最大 1000；超出 64 KiB 负载上限时自动提前分页）',
    },
    cursor: {
      type: 'string',
      description: '上一页返回的 nextCursor 分页游标',
    },
  },
};

export const DATA_TABLE_LIST_SANDBOX_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    limit: {
      type: 'integer',
      minimum: 1,
      maximum: DATA_TABLE_QUERY_MAX_LIMIT,
      description: '单页最大条数',
    },
    cursor: {
      type: 'string',
      description: '分页游标',
    },
  },
};

const encoder = new TextEncoder();

function utf8Bytes(text: string): number {
  return encoder.encode(text).length;
}

function clampMaxBytes(maxBytes?: number): number {
  if (maxBytes === undefined || !Number.isFinite(maxBytes) || maxBytes <= 0) {
    return DATA_TABLE_QUERY_SANDBOX_MAX_BYTES;
  }
  return Math.min(Math.floor(maxBytes), CAPABILITY_BRIDGE_MAX_PAYLOAD_BYTES);
}

function parseOffsetCursor(cursor: unknown, capability: string): number {
  if (cursor === undefined || cursor === null || cursor === '') return 0;
  if (typeof cursor !== 'string' || !/^\d+$/.test(cursor.trim())) {
    throw new CapabilityBridgeError('INVALID_PAYLOAD', '分页游标 cursor 格式无效', { capability });
  }
  const offset = Number(cursor.trim());
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new CapabilityBridgeError('INVALID_PAYLOAD', '分页游标 cursor 超出范围', { capability });
  }
  return offset;
}

function parseLimit(limit: unknown, capability: string): number {
  if (limit === undefined || limit === null) return DATA_TABLE_QUERY_DEFAULT_LIMIT;
  if (
    typeof limit !== 'number' ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > DATA_TABLE_QUERY_MAX_LIMIT
  ) {
    throw new CapabilityBridgeError(
      'INVALID_PAYLOAD',
      `limit 必须是 1 到 ${DATA_TABLE_QUERY_MAX_LIMIT} 之间的整数`,
      { capability },
    );
  }
  return limit;
}

function resolveFieldRef(table: DataTable, rawRef: unknown, label: string): DataField {
  const ref = typeof rawRef === 'string' ? rawRef.trim() : '';
  if (!ref) {
    throw new CapabilityBridgeError('INVALID_PAYLOAD', `${label}不能为空`, {
      capability: DATA_TABLES_QUERY_CAPABILITY,
    });
  }
  const found =
    table.fields.find((field) => field.id === ref) ??
    table.fields.find((field) => field.name === ref);
  if (!found) {
    throw new CapabilityBridgeError('INVALID_PAYLOAD', `数据表字段不存在：${ref}`, {
      capability: DATA_TABLES_QUERY_CAPABILITY,
    });
  }
  return found;
}

function normalizeSortList(
  table: DataTable,
  rawSort: DataTableQueryRequest['sort'],
): Array<{ field: string; direction: 'asc' | 'desc' }> | undefined {
  if (rawSort === undefined || rawSort === null) return undefined;
  const items = Array.isArray(rawSort) ? rawSort : [rawSort];
  const result: Array<{ field: string; direction: 'asc' | 'desc' }> = [];
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new CapabilityBridgeError('INVALID_PAYLOAD', 'sort 项必须是包含 field 的对象', {
        capability: DATA_TABLES_QUERY_CAPABILITY,
      });
    }
    const field = resolveFieldRef(table, item.field, '排序字段');
    const dir = item.direction ?? 'asc';
    if (dir !== 'asc' && dir !== 'desc') {
      throw new CapabilityBridgeError('INVALID_PAYLOAD', `不支持的排序方向：${String(dir)}`, {
        capability: DATA_TABLES_QUERY_CAPABILITY,
      });
    }
    result.push({ field: field.id, direction: dir });
  }
  return result;
}

function normalizeFilterList(
  table: DataTable,
  rawFilters: DataTableQueryRequest['filters'],
): DataFilter[] {
  if (rawFilters === undefined || rawFilters === null) return [];
  if (!Array.isArray(rawFilters)) {
    throw new CapabilityBridgeError('INVALID_PAYLOAD', 'filters 必须是数组', {
      capability: DATA_TABLES_QUERY_CAPABILITY,
    });
  }
  return rawFilters.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new CapabilityBridgeError('INVALID_PAYLOAD', 'filters 项必须是对象', {
        capability: DATA_TABLES_QUERY_CAPABILITY,
      });
    }
    const field = resolveFieldRef(table, item.field, '筛选字段');
    if (
      typeof item.operator !== 'string' ||
      !(DATA_TABLE_FILTER_OPERATORS as readonly string[]).includes(item.operator)
    ) {
      throw new CapabilityBridgeError(
        'INVALID_PAYLOAD',
        `不支持的筛选运算符：${String(item.operator)}`,
        { capability: DATA_TABLES_QUERY_CAPABILITY },
      );
    }
    const rawVal = item.value;
    const value =
      rawVal === undefined || rawVal === null
        ? ''
        : typeof rawVal === 'string' || typeof rawVal === 'number' || typeof rawVal === 'boolean'
          ? String(rawVal)
          : (() => {
              throw new CapabilityBridgeError('INVALID_PAYLOAD', '筛选值必须是标量值', {
                capability: DATA_TABLES_QUERY_CAPABILITY,
              });
            })();
    return {
      id: `q_${index}`,
      field: field.id,
      operator: item.operator,
      value,
    };
  });
}

/**
 * Pure query engine over a parsed `DataTable`.
 * Evaluates formula columns, applies view + explicit filters/sorts, projects requested columns,
 * and paginates strictly within the response byte budget (<= 64 KiB for sandbox bridge).
 */
export function executeDataTableQuery(
  table: DataTable,
  request: DataTableQueryRequest,
  options?: { readonly maxBytes?: number },
): DataTableQueryResponse {
  const maxBytes = clampMaxBytes(options?.maxBytes);
  const limit = parseLimit(request.limit, DATA_TABLES_QUERY_CAPABILITY);
  const offset = parseOffsetCursor(request.cursor, DATA_TABLES_QUERY_CAPABILITY);

  let matchedView: DataView | undefined;
  if (request.viewId !== undefined && request.viewId !== null && request.viewId !== '') {
    const viewKey = typeof request.viewId === 'string' ? request.viewId.trim() : '';
    if (!viewKey) {
      throw new CapabilityBridgeError('INVALID_PAYLOAD', 'viewId 必须是非空字符串', {
        capability: DATA_TABLES_QUERY_CAPABILITY,
      });
    }
    matchedView =
      table.views.find((view) => view.id === viewKey) ??
      table.views.find((view) => view.name === viewKey);
    if (!matchedView) {
      throw new CapabilityBridgeError('INVALID_PAYLOAD', `数据表视图不存在：${viewKey}`, {
        capability: DATA_TABLES_QUERY_CAPABILITY,
      });
    }
  }

  let selectedFields: DataField[];
  if (request.columns !== undefined && request.columns !== null) {
    if (!Array.isArray(request.columns) || request.columns.length === 0) {
      throw new CapabilityBridgeError('INVALID_PAYLOAD', 'columns 必须是非空列名或列 ID 数组', {
        capability: DATA_TABLES_QUERY_CAPABILITY,
      });
    }
    const seen = new Set<string>();
    selectedFields = [];
    for (const colRef of request.columns) {
      const field = resolveFieldRef(table, colRef, '返回列');
      if (!seen.has(field.id)) {
        seen.add(field.id);
        selectedFields.push(field);
      }
    }
  } else if (matchedView) {
    const visible = table.fields.filter((field) => !matchedView!.hiddenFields.includes(field.id));
    selectedFields = visible.length > 0 ? visible : [...table.fields];
  } else {
    selectedFields = [...table.fields];
  }

  const extraFilters = normalizeFilterList(table, request.filters);
  const explicitSorts = normalizeSortList(table, request.sort);
  const effectiveView: DataView = {
    id: matchedView?.id ?? '__query__',
    name: matchedView?.name ?? '__query__',
    type: matchedView?.type ?? 'table',
    filters: [...(matchedView?.filters ?? []), ...extraFilters],
    sorts: explicitSorts ?? matchedView?.sorts ?? [],
    groupBy: matchedView?.groupBy ?? '',
    hiddenFields: matchedView?.hiddenFields ?? [],
    widths: matchedView?.widths ?? {},
    aggregates: matchedView?.aggregates ?? {},
    wrap: matchedView?.wrap ?? false,
    freeze: matchedView?.freeze ?? true,
  };

  const evaluate = dataEvaluator(table);
  const matchedRows = dataViewRows(table, effectiveView, '', evaluate);
  const columns: DataTableQueryColumn[] = selectedFields.map((field) => ({
    id: field.id,
    name: field.name,
    type: field.type,
  }));

  const reserveEnvelopeBytes = utf8Bytes(
    JSON.stringify({ columns, rows: [], nextCursor: String(matchedRows.length) }),
  );
  if (reserveEnvelopeBytes > maxBytes) {
    throw new CapabilityBridgeError(
      'PAYLOAD_TOO_LARGE',
      `数据表列结构超过单次返回上限（${maxBytes} 字节），请通过 columns 参数减少返回列`,
      { capability: DATA_TABLES_QUERY_CAPABILITY },
    );
  }

  const pageRows: DataTableQueryRow[] = [];
  let estimatedBytes = reserveEnvelopeBytes;
  const end = Math.min(matchedRows.length, offset + limit);

  for (let index = offset; index < end; index++) {
    const row = matchedRows[index]!;
    const values: Record<string, DataValue> = {};
    let rowErrors: Record<string, string> | undefined;
    for (const field of selectedFields) {
      if (field.type === 'formula') {
        const result = evaluate(row, field.id);
        values[field.id] = result.value;
        if (result.error) {
          rowErrors ??= {};
          rowErrors[field.id] = result.error;
        }
      } else {
        values[field.id] = row.values[field.id] ?? null;
      }
    }
    const projected: DataTableQueryRow = rowErrors
      ? { id: row.id, values, errors: rowErrors }
      : { id: row.id, values };
    const rowBytes = utf8Bytes(JSON.stringify(projected)) + (pageRows.length > 0 ? 1 : 0);

    if (estimatedBytes + rowBytes > maxBytes) {
      if (pageRows.length === 0) {
        throw new CapabilityBridgeError(
          'PAYLOAD_TOO_LARGE',
          `单行记录超过负载上限（${maxBytes} 字节），请通过 columns 参数减少返回列`,
          { capability: DATA_TABLES_QUERY_CAPABILITY },
        );
      }
      break;
    }

    pageRows.push(projected);
    estimatedBytes += rowBytes;
  }

  const buildResponse = (): DataTableQueryResponse => {
    const nextOffset = offset + pageRows.length;
    return nextOffset < matchedRows.length
      ? { columns, rows: pageRows, nextCursor: String(nextOffset) }
      : { columns, rows: pageRows };
  };

  let response = buildResponse();
  while (utf8Bytes(JSON.stringify(response)) > maxBytes && pageRows.length > 1) {
    pageRows.pop();
    response = buildResponse();
  }
  if (utf8Bytes(JSON.stringify(response)) > maxBytes) {
    throw new CapabilityBridgeError(
      'PAYLOAD_TOO_LARGE',
      `查询结果超过负载上限（${maxBytes} 字节），请通过 columns 参数减少返回列`,
      { capability: DATA_TABLES_QUERY_CAPABILITY },
    );
  }
  return response;
}

export function packDataTableList(
  allItems: readonly DataTableListItem[],
  request?: DataTableListRequest,
  options?: { readonly maxBytes?: number },
): DataTableListResponse {
  const maxBytes = clampMaxBytes(options?.maxBytes);
  const limit = parseLimit(request?.limit, DATA_TABLES_LIST_CAPABILITY);
  const offset = parseOffsetCursor(request?.cursor, DATA_TABLES_LIST_CAPABILITY);

  const reserveEnvelopeBytes = utf8Bytes(
    JSON.stringify({ tables: [], nextCursor: String(allItems.length) }),
  );
  const tables: DataTableListItem[] = [];
  let estimatedBytes = reserveEnvelopeBytes;
  const end = Math.min(allItems.length, offset + limit);

  for (let index = offset; index < end; index++) {
    const item = allItems[index]!;
    const itemBytes = utf8Bytes(JSON.stringify(item)) + (tables.length > 0 ? 1 : 0);
    if (estimatedBytes + itemBytes > maxBytes) {
      if (tables.length === 0) {
        throw new CapabilityBridgeError(
          'PAYLOAD_TOO_LARGE',
          `数据表条目超过负载上限（${maxBytes} 字节）`,
          { capability: DATA_TABLES_LIST_CAPABILITY },
        );
      }
      break;
    }
    tables.push(item);
    estimatedBytes += itemBytes;
  }

  const nextOffset = offset + tables.length;
  return nextOffset < allItems.length
    ? { tables, nextCursor: String(nextOffset) }
    : { tables };
}

export function parseDataTableQueryPayload(payload: PluginJson): DataTableQueryRequest {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new CapabilityBridgeError('INVALID_PAYLOAD', 'data-tables.query 参数必须是对象', {
      capability: DATA_TABLES_QUERY_CAPABILITY,
    });
  }
  const rec = payload as Record<string, unknown>;
  const fileId = typeof rec.fileId === 'string' && rec.fileId.trim() ? rec.fileId.trim() : undefined;
  const path = typeof rec.path === 'string' && rec.path.trim() ? rec.path.trim() : undefined;
  if (!fileId && !path) {
    throw new CapabilityBridgeError(
      'INVALID_PAYLOAD',
      'data-tables.query 必须提供 fileId 或 path 之一',
      { capability: DATA_TABLES_QUERY_CAPABILITY },
    );
  }
  return {
    ...(fileId ? { fileId } : {}),
    ...(path ? { path } : {}),
    ...(rec.viewId !== undefined ? { viewId: rec.viewId as string } : {}),
    ...(rec.columns !== undefined ? { columns: rec.columns as string[] } : {}),
    ...(rec.filters !== undefined ? { filters: rec.filters as DataTableQueryFilter[] } : {}),
    ...(rec.sort !== undefined ? { sort: rec.sort as DataTableQuerySort | DataTableQuerySort[] } : {}),
    ...(rec.limit !== undefined ? { limit: rec.limit as number } : {}),
    ...(rec.cursor !== undefined ? { cursor: rec.cursor as string } : {}),
  };
}

export function parseDataTableListPayload(payload: PluginJson): DataTableListRequest {
  if (payload === null || payload === undefined) return {};
  if (typeof payload !== 'object' || Array.isArray(payload)) {
    throw new CapabilityBridgeError('INVALID_PAYLOAD', 'data-tables.list 参数必须是对象或空', {
      capability: DATA_TABLES_LIST_CAPABILITY,
    });
  }
  const rec = payload as Record<string, unknown>;
  return {
    ...(rec.limit !== undefined ? { limit: rec.limit as number } : {}),
    ...(rec.cursor !== undefined ? { cursor: rec.cursor as string } : {}),
  };
}

export interface DataTableCapabilitiesHost {
  getWorkspace(): Workspace | null;
  getRecords(): readonly WorkspaceDataTableRecordLike[];
  readFile(path: string): Promise<{ content: string }>;
}

export function createDataTablesCapabilities(host: DataTableCapabilitiesHost): {
  queryCapability: DataTablesQueryCapability;
  listCapability: DataTablesListCapability;
} {
  const listVisibleItems = (pathScopes?: readonly string[]): DataTableListItem[] => {
    const workspace = host.getWorkspace();
    if (!workspace) return [];
    const records = host.getRecords();
    const scopeArg = pathScopes ? [...pathScopes] : undefined;
    return workspace.files
      .filter(
        (file) =>
          file.kind === 'file' &&
          isDataTableFilePath(file.path) &&
          !isWorkspaceInternalPath(file.path) &&
          matchesPluginPathScopes(file.path, scopeArg),
      )
      .map((file) => {
        const record = records.find((item) => item.fileId === file.id && !item.unavailable);
        return {
          id: file.id,
          path: file.path,
          name: record?.draft.name || dataTableName(file.path),
        };
      })
      .sort((a, b) => a.path.localeCompare(b.path, 'zh-CN'));
  };

  const queryCapability: DataTablesQueryCapability = {
    async query(request, options) {
      const workspace = host.getWorkspace();
      if (!workspace) {
        throw new CapabilityBridgeError('INVOCATION_FAILED', '当前未打开工作区', {
          capability: DATA_TABLES_QUERY_CAPABILITY,
        });
      }

      const fileId = request.fileId?.trim() || undefined;
      const rawPath = request.path?.trim() || undefined;
      if (!fileId && !rawPath) {
        throw new CapabilityBridgeError(
          'INVALID_PAYLOAD',
          'data-tables.query 必须提供 fileId 或 path 之一',
          { capability: DATA_TABLES_QUERY_CAPABILITY },
        );
      }

      const scopeArg = options?.pathScopes ? [...options.pathScopes] : undefined;

      if (rawPath) {
        if (validatePath(rawPath) || isWorkspaceInternalPath(rawPath) || !isDataTableFilePath(rawPath)) {
          throw new CapabilityBridgeError(
            'INVALID_PAYLOAD',
            `无效的数据表路径：${rawPath}`,
            { capability: DATA_TABLES_QUERY_CAPABILITY },
          );
        }
        if (!matchesPluginPathScopes(rawPath, scopeArg)) {
          throw new CapabilityBridgeError(
            'PERMISSION_DENIED',
            '未经授权：数据表路径不在插件授权目录范围内',
            { capability: DATA_TABLES_QUERY_CAPABILITY },
          );
        }
      }

      const candidateFiles = workspace.files.filter(
        (file) =>
          file.kind === 'file' &&
          isDataTableFilePath(file.path) &&
          !isWorkspaceInternalPath(file.path),
      );
      const records = host.getRecords();

      let targetFile = fileId
        ? candidateFiles.find((file) => file.id === fileId) ??
          (() => {
            const byTableId = records.find((rec) => rec.draft.id === fileId && !rec.unavailable);
            return byTableId
              ? candidateFiles.find((file) => file.id === byTableId.fileId)
              : undefined;
          })()
        : undefined;

      const byPathFile = rawPath
        ? candidateFiles.find((file) => pathKey(file.path) === pathKey(rawPath))
        : undefined;

      if (fileId && rawPath) {
        if (targetFile && byPathFile && targetFile.id !== byPathFile.id) {
          throw new CapabilityBridgeError('INVALID_PAYLOAD', 'fileId 与 path 指向不同的数据表', {
            capability: DATA_TABLES_QUERY_CAPABILITY,
          });
        }
        targetFile = targetFile ?? byPathFile;
      } else if (!fileId) {
        targetFile = byPathFile;
      }

      if (!targetFile) {
        throw new CapabilityBridgeError('INVOCATION_FAILED', '数据表不存在或不可访问', {
          capability: DATA_TABLES_QUERY_CAPABILITY,
        });
      }

      if (!matchesPluginPathScopes(targetFile.path, scopeArg)) {
        throw new CapabilityBridgeError(
          'PERMISSION_DENIED',
          '未经授权：数据表路径不在插件授权目录范围内',
          { capability: DATA_TABLES_QUERY_CAPABILITY },
        );
      }

      const liveRecord = records.find(
        (record) => record.fileId === targetFile!.id && !record.unavailable,
      );
      let table: DataTable;
      if (liveRecord) {
        table = liveRecord.draft;
      } else {
        const snapshot = await host.readFile(targetFile.path);
        table = parseDataTable(snapshot.content);
      }

      return executeDataTableQuery(table, request, { maxBytes: options?.maxBytes });
    },
  };

  const listCapability: DataTablesListCapability = {
    async list(request, options) {
      const items = listVisibleItems(options?.pathScopes);
      return packDataTableList(items, request, { maxBytes: options?.maxBytes });
    },
  };

  return { queryCapability, listCapability };
}

export function createStoreDataTableCapabilitiesHost(
  getWorkspace: () => Workspace | null,
  getRecords: () => readonly WorkspaceDataTableRecordLike[],
  adapter: Pick<WorkspaceAdapter, 'read'>,
): DataTableCapabilitiesHost {
  return {
    getWorkspace,
    getRecords,
    readFile: (path) => adapter.read(path),
  };
}
