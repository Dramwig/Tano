// SPDX-License-Identifier: Apache-2.0
import type { ChartSeriesSpec, ChartTableSource, ResolvedChartData } from './schema';

export type TableAlignment = 'left' | 'center' | 'right' | 'none';

export interface ParsedMarkdownTable {
  /** 1-based index among all tables in the document. */
  index: number;
  /** Nearest preceding Markdown heading text, if any. */
  heading?: string;
  headers: string[];
  alignments: TableAlignment[];
  rows: string[][];
  /** UTF-16 start offset in the original Markdown document. */
  startOffset: number;
  /** UTF-16 end offset (exclusive) in the original Markdown document. */
  endOffset: number;
}

const FENCE_RE = /^[ \t]{0,3}(`{3,}|~{3,})/;
const HEADING_RE = /^[ \t]{0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/;
const ALIGN_CELL_RE = /^:?-{1,}:?$/;

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);

  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (ch === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i++;
    } else if (ch === '|') {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function parseSeparatorRow(line: string): TableAlignment[] | null {
  if (!line.includes('-')) return null;
  const cells = splitTableRow(line);
  if (cells.length === 0) return null;
  const alignments: TableAlignment[] = [];
  for (const rawCell of cells) {
    const cell = rawCell.replace(/\s+/g, '');
    if (!ALIGN_CELL_RE.test(cell)) return null;
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    alignments.push(left && right ? 'center' : right ? 'right' : left ? 'left' : 'none');
  }
  return alignments;
}

function looksLikeTableRow(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  return trimmed.includes('|');
}

export function extractMarkdownTables(markdown: string): ParsedMarkdownTable[] {
  const tables: ParsedMarkdownTable[] = [];
  const lineEntries: Array<{ text: string; start: number; end: number }> = [];

  let offset = 0;
  const rawLines = markdown.split('\n');
  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i]!;
    const text = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    const start = offset;
    const end = start + raw.length;
    lineEntries.push({ text, start, end });
    offset = end + 1;
  }

  let idx = 0;
  // Skip YAML frontmatter if present at start of file
  if (lineEntries.length > 1 && lineEntries[0]!.text.trim() === '---') {
    for (let j = 1; j < lineEntries.length; j++) {
      const marker = lineEntries[j]!.text.trim();
      if (marker === '---' || marker === '...') {
        idx = j + 1;
        break;
      }
    }
  }

  let activeFence: { char: string; length: number } | null = null;
  let lastHeading: string | undefined;

  while (idx < lineEntries.length) {
    const line = lineEntries[idx]!.text;
    const fenceMatch = FENCE_RE.exec(line);
    if (fenceMatch) {
      const seq = fenceMatch[1]!;
      const char = seq[0]!;
      if (!activeFence) {
        activeFence = { char, length: seq.length };
      } else if (activeFence.char === char && seq.length >= activeFence.length && line.trim() === char.repeat(seq.length)) {
        activeFence = null;
      }
      idx++;
      continue;
    }

    if (activeFence) {
      idx++;
      continue;
    }

    const headingMatch = HEADING_RE.exec(line);
    if (headingMatch) {
      lastHeading = headingMatch[2]!.trim();
      idx++;
      continue;
    }

    if (idx + 1 < lineEntries.length && looksLikeTableRow(line)) {
      const alignments = parseSeparatorRow(lineEntries[idx + 1]!.text);
      if (alignments) {
        const headers = splitTableRow(line);
        if (headers.length === alignments.length && headers.length >= 2) {
          const startOffset = lineEntries[idx]!.start;
          let endOffset = lineEntries[idx + 1]!.end;
          const rows: string[][] = [];
          let rowIdx = idx + 2;
          while (rowIdx < lineEntries.length) {
            const rowLine = lineEntries[rowIdx]!.text;
            if (!looksLikeTableRow(rowLine) || FENCE_RE.test(rowLine) || HEADING_RE.test(rowLine)) break;
            const cells = splitTableRow(rowLine);
            const normalized = Array.from({ length: headers.length }, (_, col) => cells[col] ?? '');
            rows.push(normalized);
            endOffset = lineEntries[rowIdx]!.end;
            rowIdx++;
          }
          tables.push({
            index: tables.length + 1,
            ...(lastHeading ? { heading: lastHeading } : {}),
            headers,
            alignments,
            rows,
            startOffset,
            endOffset,
          });
          idx = rowIdx;
          continue;
        }
      }
    }

    idx++;
  }

  return tables;
}

export interface ParsedCellValue {
  value: number | null;
  isEmpty: boolean;
  isPercent: boolean;
  currency?: string;
}

const EMPTY_CELL_VALUES = new Set(['', '-', '--', '—', '–', 'n/a', 'na', 'null', '无', '暂无']);

function stripInlineMarkdown(text: string): string {
  return text
    .trim()
    .replace(/^[*_~`]+|[*_~`]+$/g, '')
    .trim();
}

export function parseTableNumericCell(raw: string): ParsedCellValue | null {
  const cleaned = stripInlineMarkdown(raw);
  if (EMPTY_CELL_VALUES.has(cleaned.toLowerCase())) {
    return { value: null, isEmpty: true, isPercent: false };
  }

  let str = cleaned;
  let currency: string | undefined;
  const currencyMatch = /^([¥￥$€£])\s*/.exec(str);
  if (currencyMatch) {
    currency = currencyMatch[1];
    str = str.slice(currencyMatch[0].length);
  }

  let isPercent = false;
  if (str.endsWith('%')) {
    isPercent = true;
    str = str.slice(0, -1).trim();
  }

  // Validate thousands separators if commas are present (e.g. 1,234 or 12,345.67)
  if (str.includes(',')) {
    if (!/^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(str)) {
      return null;
    }
    str = str.replace(/,/g, '');
  }

  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(str)) {
    return null;
  }

  const num = Number(str);
  if (!Number.isFinite(num)) return null;
  return { value: num, isEmpty: false, isPercent, ...(currency ? { currency } : {}) };
}

const CN_DIGIT_MAP: Record<string, number> = {
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
};

function parseChineseOrdinal(text: string): number | null {
  const normalized = text.trim();
  if (/^\d+$/.test(normalized)) return Number(normalized);
  if (normalized in CN_DIGIT_MAP) return CN_DIGIT_MAP[normalized]!;
  if (normalized.startsWith('十') && normalized.length === 2 && normalized[1]! in CN_DIGIT_MAP) {
    return 10 + CN_DIGIT_MAP[normalized[1]!]!;
  }
  return null;
}

export function selectMarkdownTable(
  tables: readonly ParsedMarkdownTable[],
  selector: string | number,
): ParsedMarkdownTable | null {
  if (tables.length === 0) return null;

  if (typeof selector === 'number') {
    if (!Number.isInteger(selector) || selector < 1 || selector > tables.length) return null;
    return tables[selector - 1] ?? null;
  }

  const trimmed = selector.trim();
  if (!trimmed) return tables[0] ?? null;

  const lower = trimmed.toLowerCase();
  if (lower === 'first' || trimmed === '第一个表格' || trimmed === '首个表格') {
    return tables[0] ?? null;
  }
  if (lower === 'last' || trimmed === '最后一个表格') {
    return tables[tables.length - 1] ?? null;
  }

  if (/^\d+$/.test(trimmed)) {
    const idx = Number(trimmed);
    return idx >= 1 && idx <= tables.length ? tables[idx - 1]! : null;
  }

  const cnMatch = /^第\s*([一二两三四五六七八九十\d]+)\s*个?表格?$/.exec(trimmed);
  if (cnMatch) {
    const idx = parseChineseOrdinal(cnMatch[1]!);
    if (idx && idx >= 1 && idx <= tables.length) return tables[idx - 1]!;
    return null;
  }

  // Exact heading match
  const exact = tables.find((t) => t.heading?.trim() === trimmed);
  if (exact) return exact;

  // Case-insensitive exact heading match
  const ciExact = tables.find((t) => t.heading?.trim().toLowerCase() === lower);
  if (ciExact) return ciExact;

  // Partial heading match
  const partial = tables.find((t) => t.heading?.toLowerCase().includes(lower));
  if (partial) return partial;

  return null;
}

function resolveColumnIndex(headers: readonly string[], selector: string | number): number {
  if (typeof selector === 'number') {
    return Number.isInteger(selector) && selector >= 0 && selector < headers.length ? selector : -1;
  }
  const trimmed = selector.trim();
  const exactIdx = headers.findIndex((h) => h.trim() === trimmed);
  if (exactIdx >= 0) return exactIdx;
  const ciIdx = headers.findIndex((h) => h.trim().toLowerCase() === trimmed.toLowerCase());
  if (ciIdx >= 0) return ciIdx;
  if (/^\d+$/.test(trimmed)) {
    const idx = Number(trimmed);
    return idx >= 0 && idx < headers.length ? idx : -1;
  }
  return -1;
}

export function resolveTableSource(
  markdown: string,
  tableSource: ChartTableSource,
):
  | { ok: true; data: ResolvedChartData; table: ParsedMarkdownTable; warnings: string[] }
  | { ok: false; error: string } {
  const tables = extractMarkdownTables(markdown);
  if (tables.length === 0) {
    return { ok: false, error: '当前文档中未找到可用的 Markdown 表格' };
  }

  const table = selectMarkdownTable(tables, tableSource.table);
  if (!table) {
    return {
      ok: false,
      error: `未找到匹配的表格「${String(tableSource.table)}」（当前文档共有 ${tables.length} 个表格）`,
    };
  }

  if (table.rows.length === 0) {
    return { ok: false, error: `表格「${table.heading || `第 ${table.index} 个表格`}」没有数据行` };
  }

  const warnings: string[] = [];
  const labelCol =
    tableSource.labelColumn !== undefined
      ? resolveColumnIndex(table.headers, tableSource.labelColumn)
      : 0;
  if (labelCol < 0) {
    return { ok: false, error: `表格中未找到标签列「${String(tableSource.labelColumn)}」` };
  }

  let valueCols: number[];
  if (tableSource.valueColumns && tableSource.valueColumns.length > 0) {
    valueCols = [];
    for (const colSel of tableSource.valueColumns) {
      const idx = resolveColumnIndex(table.headers, colSel);
      if (idx < 0) {
        return { ok: false, error: `表格中未找到数值列「${String(colSel)}」` };
      }
      if (!valueCols.includes(idx)) valueCols.push(idx);
    }
  } else {
    valueCols = [];
    for (let col = 0; col < table.headers.length; col++) {
      if (col === labelCol) continue;
      let numericCount = 0;
      let nonEmptyCount = 0;
      for (const row of table.rows) {
        const parsed = parseTableNumericCell(row[col] ?? '');
        if (!parsed) {
          nonEmptyCount++;
        } else if (!parsed.isEmpty) {
          numericCount++;
          nonEmptyCount++;
        }
      }
      if (numericCount > 0 && numericCount >= nonEmptyCount / 2) {
        valueCols.push(col);
      }
    }
  }

  if (valueCols.length === 0) {
    return { ok: false, error: '表格中未检测到可绘制的数值列（支持普通数字、千分位与百分号）' };
  }

  const labels = table.rows.map((row, idx) => stripInlineMarkdown(row[labelCol] ?? '') || `行 ${idx + 1}`);
  const series: ChartSeriesSpec[] = [];
  let percentCols = 0;
  let totalValueCols = 0;

  for (const col of valueCols) {
    totalValueCols++;
    const values: (number | null)[] = [];
    let colPercentCount = 0;
    let colNumericCount = 0;
    let invalidCells = 0;

    for (const row of table.rows) {
      const parsed = parseTableNumericCell(row[col] ?? '');
      if (!parsed) {
        values.push(null);
        invalidCells++;
      } else {
        values.push(parsed.value);
        if (!parsed.isEmpty) {
          colNumericCount++;
          if (parsed.isPercent) colPercentCount++;
        }
      }
    }

    if (colNumericCount > 0 && colPercentCount === colNumericCount) {
      percentCols++;
    }
    if (invalidCells > 0) {
      warnings.push(`列「${table.headers[col]}」有 ${invalidCells} 个非数值单元格，已按空值处理。`);
    }

    series.push({
      name: stripInlineMarkdown(table.headers[col] ?? '') || `列 ${col + 1}`,
      data: values,
    });
  }

  const unit = totalValueCols > 0 && percentCols === totalValueCols ? '%' : undefined;

  return {
    ok: true,
    table,
    data: { labels, series, ...(unit ? { unit } : {}) },
    warnings,
  };
}

/**
 * Finds the Markdown table enclosing or intersecting the cursor range `[from, to]`.
 */
export function findTableAtOffset(
  markdown: string,
  from: number,
  to: number = from,
): ParsedMarkdownTable | null {
  const tables = extractMarkdownTables(markdown);
  const start = Math.min(from, to);
  const end = Math.max(from, to);

  // Direct containment or overlap
  for (const table of tables) {
    if (end >= table.startOffset && start <= table.endOffset) {
      return table;
    }
  }

  // Allow cursor sitting right after a trailing newline of a table
  for (const table of tables) {
    if (start >= table.endOffset && start <= table.endOffset + 2) {
      return table;
    }
  }

  return null;
}
