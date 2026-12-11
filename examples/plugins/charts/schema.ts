// SPDX-License-Identifier: Apache-2.0
import {
  Document,
  LineCounter,
  YAMLMap,
  YAMLSeq,
  isMap,
  isPair,
  isScalar,
  isSeq,
  parseDocument,
} from 'yaml';

export const CHART_TYPES = ['bar', 'line', 'pie', 'doughnut', 'scatter', 'radar'] as const;
export type ChartType = (typeof CHART_TYPES)[number];

export const CHART_TYPE_LABELS: Record<ChartType, string> = {
  bar: '柱状图',
  line: '折线图',
  pie: '饼图',
  doughnut: '环形图',
  scatter: '散点图',
  radar: '雷达图',
};

export const LEGEND_POSITIONS = ['top', 'bottom', 'left', 'right', 'none'] as const;
export type LegendPosition = (typeof LEGEND_POSITIONS)[number];

export const OBJECT_AGGREGATES = ['count', 'sum', 'avg', 'min', 'max'] as const;
export type ObjectAggregate = (typeof OBJECT_AGGREGATES)[number];

export const DATA_TABLE_FILTER_OPERATORS = [
  'eq',
  'ne',
  'contains',
  'empty',
  'notEmpty',
  'gt',
  'lt',
] as const;
export type DataTableFilterOperator = (typeof DATA_TABLE_FILTER_OPERATORS)[number];

export interface ChartDataTableFilter {
  field: string;
  operator: DataTableFilterOperator;
  value?: string | number | boolean | null;
}

export interface ChartDataTableSource {
  dataTable: string;
  view?: string;
  groupBy: string;
  aggregate: ObjectAggregate;
  valueField?: string;
  filters?: ChartDataTableFilter[];
  sort?: 'label' | 'asc' | 'desc';
}

export interface ChartPoint {
  x: number;
  y: number;
}

export interface ChartSeriesSpec {
  name: string;
  data: (number | null)[] | ChartPoint[];
  color?: string;
}

export interface ChartTableSource {
  table: string | number;
  labelColumn?: string | number;
  valueColumns?: (string | number)[];
}

export interface ChartObjectsSource {
  type?: string;
  groupBy: string;
  aggregate: ObjectAggregate;
  valueField?: string;
  includeArchived?: boolean;
  filter?: Record<string, string | number | boolean | null>;
  sort?: 'label' | 'asc' | 'desc';
}

export interface ChartSourceSpec {
  table?: ChartTableSource;
  dataTable?: ChartDataTableSource;
  objects?: ChartObjectsSource;
}

export interface ChartOptionsSpec {
  stacked?: boolean;
  legend?: LegendPosition;
  horizontal?: boolean;
  smooth?: boolean;
  fill?: boolean;
  beginAtZero?: boolean;
  xLabel?: string;
  yLabel?: string;
  height?: number;
}

export interface ChartSpec {
  type: ChartType;
  title?: string;
  labels?: string[];
  series?: ChartSeriesSpec[];
  source?: ChartSourceSpec;
  options?: ChartOptionsSpec;
}

export interface ResolvedChartData {
  labels: string[];
  series: ChartSeriesSpec[];
  unit?: string;
}

export interface ChartValidationError {
  line: number;
  column?: number;
  path?: string;
  message: string;
  snippet?: string;
}

export type ParsedChartResult =
  | { ok: true; spec: ChartSpec; warnings: string[] }
  | { ok: false; errors: ChartValidationError[] };

export interface ChartYamlPatch {
  type?: ChartType;
  title?: string;
  labels?: string[];
  series?: Array<{ name: string; data?: (number | null)[] | ChartPoint[]; color?: string }>;
  options?: Partial<Pick<ChartOptionsSpec, 'stacked' | 'legend' | 'horizontal' | 'smooth' | 'fill'>>;
}

export const DEFAULT_CHART_EXAMPLE_YAML = `# 月度收支示例（支持 bar / line / pie / doughnut / scatter / radar）
type: bar
title: 季度收支概览
labels: [一月, 二月, 三月, 四月]
series:
  - name: 收入
    data: [120, 190, 150, 220]
  - name: 支出
    data: [80, 110, 95, 130]
options:
  stacked: false
  legend: bottom`;

const COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const TOKEN_COLOR_RE = /^[a-z][a-z0-9-]{1,31}$/;

export function isValidChartColor(value: string): boolean {
  const trimmed = value.trim();
  return COLOR_RE.test(trimmed) || TOKEN_COLOR_RE.test(trimmed);
}

function getLineSnippet(source: string, line: number): string | undefined {
  const lines = source.split(/\r?\n/);
  const raw = lines[line - 1];
  if (raw === undefined) return undefined;
  return raw.trim().slice(0, 120);
}

function locateNodeLine(
  doc: Document,
  lineCounter: LineCounter,
  path: (string | number)[],
): { line: number; column?: number } {
  let current: unknown = doc.contents;
  let lastRange: readonly [number, number, number] | null | undefined =
    current && typeof current === 'object' && 'range' in current
      ? (current as { range?: readonly [number, number, number] | null }).range
      : undefined;

  for (const segment of path) {
    if (isMap(current)) {
      const pair = current.items.find((item) => isScalar(item.key) && String(item.key.value) === String(segment));
      if (!pair) break;
      if (pair.value && typeof pair.value === 'object' && 'range' in pair.value && pair.value.range) {
        lastRange = pair.value.range as readonly [number, number, number];
      } else if (pair.key && typeof pair.key === 'object' && 'range' in pair.key && pair.key.range) {
        lastRange = pair.key.range as readonly [number, number, number];
      }
      current = pair.value;
    } else if (isSeq(current) && typeof segment === 'number') {
      const item = current.items[segment];
      if (!item) break;
      if (typeof item === 'object' && 'range' in item && item.range) {
        lastRange = item.range as readonly [number, number, number];
      }
      current = item;
    } else {
      break;
    }
  }

  if (lastRange && typeof lastRange[0] === 'number') {
    const pos = lineCounter.linePos(lastRange[0]);
    if (pos && pos.line >= 1) return { line: pos.line, column: pos.col };
  }
  return { line: 1 };
}

function parseScalarNumber(value: unknown): number | null | 'invalid' {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 'invalid';
  if (typeof value === 'string') {
    const cleaned = value.trim().replace(/,/g, '').replace(/%$/, '');
    if (!cleaned || cleaned === '-' || cleaned === '—') return null;
    const num = Number(cleaned);
    return Number.isFinite(num) ? num : 'invalid';
  }
  return 'invalid';
}

function parseScatterPoint(item: unknown): ChartPoint | 'invalid' {
  if (Array.isArray(item) && item.length >= 2) {
    const x = parseScalarNumber(item[0]);
    const y = parseScalarNumber(item[1]);
    if (typeof x === 'number' && typeof y === 'number') return { x, y };
    return 'invalid';
  }
  if (item && typeof item === 'object' && !Array.isArray(item)) {
    const rec = item as Record<string, unknown>;
    const x = parseScalarNumber(rec.x);
    const y = parseScalarNumber(rec.y);
    if (typeof x === 'number' && typeof y === 'number') return { x, y };
  }
  return 'invalid';
}

function validateSpecInternal(
  raw: unknown,
  locate: (path: (string | number)[]) => { line: number; column?: number },
  snippetFor: (line: number) => string | undefined,
): ParsedChartResult {
  const errors: ChartValidationError[] = [];
  const warnings: string[] = [];

  const pushError = (path: (string | number)[], message: string) => {
    const loc = locate(path);
    errors.push({
      line: loc.line,
      ...(loc.column !== undefined ? { column: loc.column } : {}),
      path: path.length ? path.join('.') : undefined,
      message,
      snippet: snippetFor(loc.line),
    });
  };

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    pushError([], '图表配置必须是一个 YAML 对象（键值对映射）');
    return { ok: false, errors };
  }

  const record = raw as Record<string, unknown>;

  // 1. type
  const rawType = typeof record.type === 'string' ? record.type.trim().toLowerCase() : '';
  if (!rawType) {
    pushError(['type'], `缺少必填字段 type，可选值：${CHART_TYPES.join(' | ')}`);
  } else if (!(CHART_TYPES as readonly string[]).includes(rawType)) {
    pushError(['type'], `不支持的图表类型「${String(record.type)}」，可选值：${CHART_TYPES.join(' | ')}`);
  }
  const type = ((CHART_TYPES as readonly string[]).includes(rawType) ? rawType : 'bar') as ChartType;

  // 2. title
  let title: string | undefined;
  if (record.title !== undefined && record.title !== null) {
    if (typeof record.title !== 'string' && typeof record.title !== 'number') {
      pushError(['title'], 'title 必须是文本');
    } else {
      const trimmed = String(record.title).trim();
      if (trimmed.length > 160) pushError(['title'], 'title 长度不能超过 160 个字符');
      else if (trimmed) title = trimmed;
    }
  }

  // 3. source
  let source: ChartSourceSpec | undefined;
  if (record.source !== undefined && record.source !== null) {
    if (typeof record.source !== 'object' || Array.isArray(record.source)) {
      pushError(['source'], 'source 必须是对象，可包含 table 或 objects');
    } else {
      const srcRec = record.source as Record<string, unknown>;
      const hasTable = srcRec.table !== undefined && srcRec.table !== null;
      const hasObjects = srcRec.objects !== undefined && srcRec.objects !== null;
      if (!hasTable && !hasObjects) {
        pushError(['source'], 'source 必须指定 table 或 objects 之一');
      } else if (hasTable && hasObjects) {
        pushError(['source'], 'source.table 与 source.objects 不能同时指定，请二选一');
      } else if (hasTable) {
        if (typeof srcRec.table === 'string' || typeof srcRec.table === 'number') {
          const tableSpec: ChartTableSource = { table: srcRec.table };
          if (srcRec.labelColumn !== undefined && srcRec.labelColumn !== null) {
            if (typeof srcRec.labelColumn === 'string' || typeof srcRec.labelColumn === 'number') {
              tableSpec.labelColumn = srcRec.labelColumn;
            } else {
              pushError(['source', 'labelColumn'], 'source.labelColumn 必须是列索引或列名');
            }
          }
          if (srcRec.valueColumns !== undefined && srcRec.valueColumns !== null) {
            if (
              Array.isArray(srcRec.valueColumns) &&
              srcRec.valueColumns.every((item) => typeof item === 'string' || typeof item === 'number')
            ) {
              tableSpec.valueColumns = srcRec.valueColumns as (string | number)[];
            } else {
              pushError(['source', 'valueColumns'], 'source.valueColumns 必须是列索引或列名数组');
            }
          }
          source = { table: tableSpec };
        } else if (typeof srcRec.table === 'object' && !Array.isArray(srcRec.table)) {
          const nested = srcRec.table as Record<string, unknown>;
          if (Object.prototype.hasOwnProperty.call(nested, 'dataTable')) {
            const dtRef = typeof nested.dataTable === 'string' ? nested.dataTable.trim() : '';
            if (!dtRef) {
              pushError(['source', 'table', 'dataTable'], 'source.table.dataTable 必须填写数据表路径或文件 ID');
            }
            const rawView = nested.view ?? nested.viewId;
            let view: string | undefined;
            if (rawView !== undefined && rawView !== null && rawView !== '') {
              if (typeof rawView !== 'string' || !rawView.trim()) {
                pushError(['source', 'table', 'view'], 'source.table.view 必须是非空视图名称或视图 ID');
              } else {
                view = rawView.trim();
              }
            }
            const groupBy = typeof nested.groupBy === 'string' ? nested.groupBy.trim() : '';
            if (!groupBy) {
              pushError(['source', 'table', 'groupBy'], 'source.table.groupBy 为必填字段（分组列名或列 ID）');
            }
            const rawAgg =
              nested.aggregate === undefined || nested.aggregate === null
                ? 'count'
                : typeof nested.aggregate === 'string'
                  ? nested.aggregate.trim().toLowerCase()
                  : '';
            if (!(OBJECT_AGGREGATES as readonly string[]).includes(rawAgg)) {
              pushError(
                ['source', 'table', 'aggregate'],
                `不支持的聚合方式「${String(nested.aggregate)}」，可选值：${OBJECT_AGGREGATES.join(' | ')}`,
              );
            }
            const aggregate = ((OBJECT_AGGREGATES as readonly string[]).includes(rawAgg)
              ? rawAgg
              : 'count') as ObjectAggregate;
            const rawValueField = nested.valueField ?? nested.value;
            const valueField =
              typeof rawValueField === 'string' && rawValueField.trim()
                ? rawValueField.trim()
                : undefined;
            if (aggregate !== 'count' && !valueField) {
              pushError(
                ['source', 'table', 'valueField'],
                `聚合方式为 ${aggregate} 时必须提供 source.table.valueField（数值或公式列名/列 ID）`,
              );
            }
            let filters: ChartDataTableFilter[] | undefined;
            if (nested.filters !== undefined && nested.filters !== null) {
              if (!Array.isArray(nested.filters)) {
                pushError(['source', 'table', 'filters'], 'source.table.filters 必须是筛选条件数组');
              } else {
                filters = [];
                for (let idx = 0; idx < nested.filters.length; idx++) {
                  const item = nested.filters[idx];
                  if (!item || typeof item !== 'object' || Array.isArray(item)) {
                    pushError(['source', 'table', 'filters', idx], '筛选条件必须是对象（包含 field、operator）');
                    continue;
                  }
                  const fRec = item as Record<string, unknown>;
                  const fField = typeof fRec.field === 'string' ? fRec.field.trim() : '';
                  const fOp = typeof fRec.operator === 'string' ? fRec.operator.trim() : '';
                  if (!fField) {
                    pushError(['source', 'table', 'filters', idx, 'field'], '筛选条件缺少 field');
                  }
                  if (!(DATA_TABLE_FILTER_OPERATORS as readonly string[]).includes(fOp)) {
                    pushError(
                      ['source', 'table', 'filters', idx, 'operator'],
                      `不支持的筛选运算符「${String(fRec.operator)}」，可选值：${DATA_TABLE_FILTER_OPERATORS.join(' | ')}`,
                    );
                  }
                  const fVal = fRec.value;
                  if (
                    fVal !== undefined &&
                    fVal !== null &&
                    typeof fVal !== 'string' &&
                    typeof fVal !== 'number' &&
                    typeof fVal !== 'boolean'
                  ) {
                    pushError(['source', 'table', 'filters', idx, 'value'], '筛选值必须是标量值');
                  } else if (fField && (DATA_TABLE_FILTER_OPERATORS as readonly string[]).includes(fOp)) {
                    filters.push({
                      field: fField,
                      operator: fOp as DataTableFilterOperator,
                      ...(fVal !== undefined ? { value: fVal as string | number | boolean | null } : {}),
                    });
                  }
                }
              }
            }
            const sortRaw = typeof nested.sort === 'string' ? nested.sort.trim().toLowerCase() : undefined;
            if (sortRaw && sortRaw !== 'label' && sortRaw !== 'asc' && sortRaw !== 'desc') {
              pushError(['source', 'table', 'sort'], 'source.table.sort 可选值：label | asc | desc');
            }
            source = {
              dataTable: {
                dataTable: dtRef,
                ...(view ? { view } : {}),
                groupBy: groupBy || '',
                aggregate,
                ...(valueField ? { valueField } : {}),
                ...(filters && filters.length > 0 ? { filters } : {}),
                ...(sortRaw === 'label' || sortRaw === 'asc' || sortRaw === 'desc' ? { sort: sortRaw } : {}),
              },
            };
          } else {
            const selector = nested.selector ?? nested.index ?? nested.heading ?? nested.name;
            if (typeof selector !== 'string' && typeof selector !== 'number') {
              pushError(
                ['source', 'table'],
                'source.table 需提供表格序号/上方标题文字，或数据表配置 { dataTable, groupBy, aggregate }',
              );
            } else {
              source = {
                table: {
                  table: selector,
                  ...(typeof nested.labelColumn === 'string' || typeof nested.labelColumn === 'number'
                    ? { labelColumn: nested.labelColumn }
                    : {}),
                  ...(Array.isArray(nested.valueColumns)
                    ? { valueColumns: nested.valueColumns.filter((v) => typeof v === 'string' || typeof v === 'number') }
                    : {}),
                },
              };
            }
          }
        } else {
          pushError(['source', 'table'], 'source.table 必须是表格序号或标题文字');
        }
      } else if (hasObjects) {
        if (typeof srcRec.objects !== 'object' || Array.isArray(srcRec.objects)) {
          pushError(['source', 'objects'], 'source.objects 必须是对象，包含 groupBy 与 aggregate');
        } else {
          const objRec = srcRec.objects as Record<string, unknown>;
          const groupBy = typeof objRec.groupBy === 'string' ? objRec.groupBy.trim() : '';
          if (!groupBy) {
            pushError(['source', 'objects', 'groupBy'], 'source.objects.groupBy 为必填字段（如 status、type）');
          }
          const rawAgg =
            objRec.aggregate === undefined || objRec.aggregate === null
              ? 'count'
              : typeof objRec.aggregate === 'string'
                ? objRec.aggregate.trim().toLowerCase()
                : '';
          if (!(OBJECT_AGGREGATES as readonly string[]).includes(rawAgg)) {
            pushError(
              ['source', 'objects', 'aggregate'],
              `不支持的聚合方式「${String(objRec.aggregate)}」，可选值：${OBJECT_AGGREGATES.join(' | ')}`,
            );
          }
          const aggregate = ((OBJECT_AGGREGATES as readonly string[]).includes(rawAgg)
            ? rawAgg
            : 'count') as ObjectAggregate;
          const valueField = typeof objRec.valueField === 'string' ? objRec.valueField.trim() : undefined;
          if (aggregate !== 'count' && !valueField) {
            pushError(
              ['source', 'objects', 'valueField'],
              `聚合方式为 ${aggregate} 时必须提供 source.objects.valueField（数值属性名）`,
            );
          }
          let filter: Record<string, string | number | boolean | null> | undefined;
          if (objRec.filter !== undefined && objRec.filter !== null) {
            if (typeof objRec.filter !== 'object' || Array.isArray(objRec.filter)) {
              pushError(['source', 'objects', 'filter'], 'source.objects.filter 必须是键值对象');
            } else {
              filter = {};
              for (const [k, v] of Object.entries(objRec.filter as Record<string, unknown>)) {
                if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
                  filter[k] = v;
                } else {
                  pushError(['source', 'objects', 'filter', k], `筛选条件 ${k} 必须是标量值`);
                }
              }
            }
          }
          const sortRaw = typeof objRec.sort === 'string' ? objRec.sort.trim().toLowerCase() : undefined;
          if (sortRaw && sortRaw !== 'label' && sortRaw !== 'asc' && sortRaw !== 'desc') {
            pushError(['source', 'objects', 'sort'], 'source.objects.sort 可选值：label | asc | desc');
          }
          source = {
            objects: {
              ...(typeof objRec.type === 'string' && objRec.type.trim() ? { type: objRec.type.trim() } : {}),
              groupBy: groupBy || 'status',
              aggregate,
              ...(valueField ? { valueField } : {}),
              ...(typeof objRec.includeArchived === 'boolean' ? { includeArchived: objRec.includeArchived } : {}),
              ...(filter ? { filter } : {}),
              ...(sortRaw === 'label' || sortRaw === 'asc' || sortRaw === 'desc' ? { sort: sortRaw } : {}),
            },
          };
        }
      }
    }
  }

  // 4. labels
  let labels: string[] | undefined;
  if (record.labels !== undefined && record.labels !== null) {
    if (!Array.isArray(record.labels)) {
      pushError(['labels'], 'labels 必须是数组，例如：[一月, 二月, 三月]');
    } else {
      labels = record.labels.map((item) => (item === null || item === undefined ? '' : String(item)));
    }
  }

  // 5. series
  let series: ChartSeriesSpec[] | undefined;
  if (record.series !== undefined && record.series !== null) {
    if (!Array.isArray(record.series)) {
      pushError(['series'], 'series 必须是数组，每项包含 name 与 data');
    } else {
      series = [];
      for (let i = 0; i < record.series.length; i++) {
        const entry = record.series[i];
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          pushError(['series', i], `第 ${i + 1} 个系列必须是对象（包含 name、data）`);
          continue;
        }
        const sRec = entry as Record<string, unknown>;
        const name =
          sRec.name === undefined || sRec.name === null || String(sRec.name).trim() === ''
            ? `系列 ${i + 1}`
            : String(sRec.name).trim();
        let color: string | undefined;
        if (sRec.color !== undefined && sRec.color !== null && String(sRec.color).trim() !== '') {
          const c = String(sRec.color).trim();
          if (!isValidChartColor(c)) {
            pushError(['series', i, 'color'], `系列「${name}」的颜色「${c}」格式无效，请使用 #RRGGBB 或主题变量名`);
          } else {
            color = c;
          }
        }
        if (sRec.data === undefined && source) {
          // Allow color/name overrides when source is used
          series.push({ name, data: [], ...(color ? { color } : {}) });
          continue;
        }
        if (!Array.isArray(sRec.data)) {
          pushError(['series', i, 'data'], `系列「${name}」缺少有效的 data 数组`);
          continue;
        }
        if (type === 'scatter') {
          const points: ChartPoint[] = [];
          for (let j = 0; j < sRec.data.length; j++) {
            const pt = parseScatterPoint(sRec.data[j]);
            if (pt === 'invalid') {
              // Fallback: if numeric and labels are numeric/indexed, allow [y] -> {x: j+1, y}
              const num = parseScalarNumber(sRec.data[j]);
              if (typeof num === 'number') {
                points.push({ x: j + 1, y: num });
              } else {
                pushError(
                  ['series', i, 'data', j],
                  `散点图系列「${name}」第 ${j + 1} 项必须是 [x, y] 或 { x, y } 数值坐标`,
                );
              }
            } else {
              points.push(pt);
            }
          }
          series.push({ name, data: points, ...(color ? { color } : {}) });
        } else {
          const values: (number | null)[] = [];
          for (let j = 0; j < sRec.data.length; j++) {
            const num = parseScalarNumber(sRec.data[j]);
            if (num === 'invalid') {
              pushError(['series', i, 'data', j], `系列「${name}」第 ${j + 1} 项「${String(sRec.data[j])}」不是有效数字`);
            } else {
              values.push(num);
            }
          }
          series.push({ name, data: values, ...(color ? { color } : {}) });
        }
      }
    }
  }

  // Validate data completeness when no external source
  if (!source) {
    if (!series || series.length === 0) {
      pushError(['series'], '未指定 source 数据源时，必须提供至少一个 series 系列');
    } else if (type !== 'scatter' && (!labels || labels.length === 0)) {
      const maxLen = Math.max(0, ...series.map((s) => s.data.length));
      if (maxLen === 0) {
        pushError(['labels'], '缺少 labels 标签数组，且系列数据为空');
      } else {
        labels = Array.from({ length: maxLen }, (_, idx) => `项 ${idx + 1}`);
        warnings.push('未提供 labels，已自动按序号生成标签。');
      }
    }
  } else if (labels?.length || (series && series.some((s) => s.data.length > 0))) {
    warnings.push('已配置 source 数据源，内联 labels/series 数据将被数据源覆盖。');
  }

  // 6. options
  let options: ChartOptionsSpec | undefined;
  if (record.options !== undefined && record.options !== null) {
    if (typeof record.options !== 'object' || Array.isArray(record.options)) {
      pushError(['options'], 'options 必须是键值对对象');
    } else {
      const optRec = record.options as Record<string, unknown>;
      options = {};
      if (optRec.stacked !== undefined) {
        if (typeof optRec.stacked !== 'boolean') pushError(['options', 'stacked'], 'options.stacked 必须是 true 或 false');
        else options.stacked = optRec.stacked;
      }
      if (optRec.horizontal !== undefined) {
        if (typeof optRec.horizontal !== 'boolean') {
          pushError(['options', 'horizontal'], 'options.horizontal 必须是 true 或 false');
        } else {
          options.horizontal = optRec.horizontal;
        }
      }
      if (optRec.smooth !== undefined) {
        if (typeof optRec.smooth !== 'boolean') pushError(['options', 'smooth'], 'options.smooth 必须是 true 或 false');
        else options.smooth = optRec.smooth;
      }
      if (optRec.fill !== undefined) {
        if (typeof optRec.fill !== 'boolean') pushError(['options', 'fill'], 'options.fill 必须是 true 或 false');
        else options.fill = optRec.fill;
      }
      if (optRec.beginAtZero !== undefined) {
        if (typeof optRec.beginAtZero !== 'boolean') {
          pushError(['options', 'beginAtZero'], 'options.beginAtZero 必须是 true 或 false');
        } else {
          options.beginAtZero = optRec.beginAtZero;
        }
      }
      if (optRec.legend !== undefined && optRec.legend !== null) {
        if (optRec.legend === false) {
          options.legend = 'none';
        } else if (optRec.legend === true) {
          options.legend = 'bottom';
        } else if (typeof optRec.legend === 'string') {
          const pos = optRec.legend.trim().toLowerCase();
          if ((LEGEND_POSITIONS as readonly string[]).includes(pos)) {
            options.legend = pos as LegendPosition;
          } else {
            pushError(
              ['options', 'legend'],
              `options.legend 无效「${optRec.legend}」，可选值：${LEGEND_POSITIONS.join(' | ')}`,
            );
          }
        } else {
          pushError(['options', 'legend'], `options.legend 可选值：${LEGEND_POSITIONS.join(' | ')}`);
        }
      }
      if (optRec.xLabel !== undefined && optRec.xLabel !== null) {
        options.xLabel = String(optRec.xLabel).trim().slice(0, 80);
      }
      if (optRec.yLabel !== undefined && optRec.yLabel !== null) {
        options.yLabel = String(optRec.yLabel).trim().slice(0, 80);
      }
      if (optRec.height !== undefined && optRec.height !== null) {
        const h = Number(optRec.height);
        if (!Number.isFinite(h) || h < 160 || h > 640) {
          pushError(['options', 'height'], 'options.height 必须是 160 到 640 之间的数字');
        } else {
          options.height = Math.round(h);
        }
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  return {
    ok: true,
    spec: {
      type,
      ...(title !== undefined ? { title } : {}),
      ...(labels !== undefined ? { labels } : {}),
      ...(series !== undefined ? { series } : {}),
      ...(source !== undefined ? { source } : {}),
      ...(options !== undefined ? { options } : {}),
    },
    warnings,
  };
}

export function parseChartYaml(yamlText: string): ParsedChartResult {
  const trimmed = yamlText.trim();
  if (!trimmed) {
    return {
      ok: false,
      errors: [{ line: 1, message: '图表配置为空，请填写 type 与数据（例如 type: bar）' }],
    };
  }

  const lineCounter = new LineCounter();
  const doc = parseDocument(yamlText, { lineCounter, prettyErrors: false });

  if (doc.errors.length > 0) {
    const errors: ChartValidationError[] = doc.errors.map((err) => {
      const pos =
        err.linePos?.[0] ??
        (Array.isArray(err.pos) && typeof err.pos[0] === 'number'
          ? lineCounter.linePos(err.pos[0])
          : undefined);
      const line = pos?.line ?? 1;
      const column = pos?.col;
      return {
        line,
        ...(column !== undefined ? { column } : {}),
        message: `YAML 语法错误：${err.message.replace(/\s+at line \d+.*$/i, '')}`,
        snippet: getLineSnippet(yamlText, line),
      };
    });
    return { ok: false, errors };
  }

  let jsValue: unknown;
  try {
    jsValue = doc.toJS();
  } catch (err) {
    return {
      ok: false,
      errors: [{ line: 1, message: `YAML 解析失败：${err instanceof Error ? err.message : String(err)}` }],
    };
  }

  return validateSpecInternal(
    jsValue,
    (path) => locateNodeLine(doc, lineCounter, path),
    (line) => getLineSnippet(yamlText, line),
  );
}

export function validateChartSpecObject(input: unknown): ParsedChartResult {
  return validateSpecInternal(input, () => ({ line: 1 }), () => undefined);
}

/**
 * Updates a YAML chart block while preserving comments, formatting style, and key ordering.
 */
export function patchChartYaml(originalYaml: string, patch: ChartYamlPatch): string {
  const doc = parseDocument(originalYaml);
  if (doc.errors.length > 0 || !isMap(doc.contents)) {
    const fresh = new Document({});
    if (patch.type) fresh.set('type', patch.type);
    if (patch.title) fresh.set('title', patch.title);
    if (patch.labels) fresh.set('labels', patch.labels);
    if (patch.series) fresh.set('series', patch.series);
    if (patch.options) fresh.set('options', patch.options);
    return fresh.toString().trimEnd();
  }

  const root = doc.contents;

  const setOrInsertKey = (map: YAMLMap, key: string, value: unknown) => {
    const existing = map.items.find((pair) => isPair(pair) && isScalar(pair.key) && String(pair.key.value) === key);
    if (existing) {
      if (isScalar(existing.value) && (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')) {
        existing.value.value = value;
      } else {
        existing.value = doc.createNode(value);
      }
    } else {
      map.set(key, doc.createNode(value));
    }
  };

  if (patch.type !== undefined) {
    setOrInsertKey(root, 'type', patch.type);
  }

  if (patch.title !== undefined) {
    const trimmed = patch.title.trim();
    if (!trimmed) {
      root.delete('title');
    } else {
      setOrInsertKey(root, 'title', trimmed);
    }
  }

  if (patch.labels !== undefined) {
    const existingLabels = root.get('labels', true);
    if (isSeq(existingLabels)) {
      const wasFlow = existingLabels.flow;
      const nextNode = doc.createNode(patch.labels);
      if (isSeq(nextNode)) nextNode.flow = wasFlow;
      setOrInsertKey(root, 'labels', nextNode);
    } else {
      const nextNode = doc.createNode(patch.labels);
      if (isSeq(nextNode)) nextNode.flow = true;
      setOrInsertKey(root, 'labels', nextNode);
    }
  }

  if (patch.series !== undefined) {
    const existingSeries = root.get('series', true);
    if (isSeq(existingSeries)) {
      const nextItems: unknown[] = [];
      for (let i = 0; i < patch.series.length; i++) {
        const nextEntry = patch.series[i]!;
        const oldItem = existingSeries.items[i];
        if (isMap(oldItem)) {
          setOrInsertKey(oldItem, 'name', nextEntry.name);
          if (nextEntry.data !== undefined) {
            const oldData = oldItem.get('data', true);
            const nextData = doc.createNode(nextEntry.data);
            if (isSeq(nextData)) nextData.flow = isSeq(oldData) ? oldData.flow : true;
            setOrInsertKey(oldItem, 'data', nextData);
          }
          if (nextEntry.color && nextEntry.color.trim()) {
            setOrInsertKey(oldItem, 'color', nextEntry.color.trim());
          } else {
            oldItem.delete('color');
          }
          nextItems.push(oldItem);
        } else {
          const obj: Record<string, unknown> = { name: nextEntry.name };
          if (nextEntry.data !== undefined) obj.data = nextEntry.data;
          if (nextEntry.color && nextEntry.color.trim()) obj.color = nextEntry.color.trim();
          const mapNode = doc.createNode(obj);
          if (isMap(mapNode)) {
            const dataNode = mapNode.get('data', true);
            if (isSeq(dataNode)) dataNode.flow = true;
          }
          nextItems.push(mapNode);
        }
      }
      existingSeries.items = nextItems;
    } else if (patch.series.length > 0) {
      const seqNode = doc.createNode(
        patch.series.map((item) => ({
          name: item.name,
          ...(item.data !== undefined ? { data: item.data } : {}),
          ...(item.color?.trim() ? { color: item.color.trim() } : {}),
        })),
      );
      if (isSeq(seqNode)) {
        for (const item of seqNode.items) {
          if (isMap(item)) {
            const dataNode = item.get('data', true);
            if (isSeq(dataNode)) dataNode.flow = true;
          }
        }
      }
      root.set('series' as never, seqNode as never);
    }
  }

  if (patch.options !== undefined) {
    let optionsMap: unknown = root.get('options', true);
    if (!isMap(optionsMap)) {
      optionsMap = doc.createNode({});
      root.set('options' as never, optionsMap as never);
    }
    if (isMap(optionsMap)) {
      for (const [k, v] of Object.entries(patch.options)) {
        if (v !== undefined) {
          setOrInsertKey(optionsMap, k, v);
        }
      }
    }
  }

  return doc.toString({ lineWidth: 120 }).trimEnd();
}

export function serializeChartSpecToYaml(spec: ChartSpec, headerComment?: string): string {
  const plain: Record<string, unknown> = { type: spec.type };
  if (spec.title) plain.title = spec.title;
  if (spec.labels) plain.labels = spec.labels;
  if (spec.series) plain.series = spec.series;
  if (spec.source) {
    if (spec.source.table) {
      plain.source = {
        table: spec.source.table.table,
        ...(spec.source.table.labelColumn !== undefined ? { labelColumn: spec.source.table.labelColumn } : {}),
        ...(spec.source.table.valueColumns ? { valueColumns: spec.source.table.valueColumns } : {}),
      };
    } else if (spec.source.dataTable) {
      plain.source = { table: spec.source.dataTable };
    } else if (spec.source.objects) {
      plain.source = { objects: spec.source.objects };
    }
  }
  if (spec.options && Object.keys(spec.options).length > 0) plain.options = spec.options;

  const doc = new Document(plain);
  if (headerComment) doc.commentBefore = ` ${headerComment.trim()}`;
  if (isMap(doc.contents)) {
    const labelsNode = doc.contents.get('labels', true);
    if (isSeq(labelsNode)) labelsNode.flow = true;
    const seriesNode = doc.contents.get('series', true);
    if (isSeq(seriesNode)) {
      for (const item of seriesNode.items) {
        if (isMap(item)) {
          const dataNode = item.get('data', true);
          if (isSeq(dataNode)) dataNode.flow = true;
        }
      }
    }
  }
  return doc.toString({ lineWidth: 120 }).trimEnd();
}
