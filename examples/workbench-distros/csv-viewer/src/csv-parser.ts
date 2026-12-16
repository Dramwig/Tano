// SPDX-License-Identifier: Apache-2.0

export interface ParsedCsv {
  headers: string[];
  rows: string[][];
}

export function parseCsv(content: string): ParsedCsv {
  const lines = content
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return { headers: [], rows: [] };
  const splitRow = (line: string) => line.split(',').map((cell) => cell.trim());
  return {
    headers: splitRow(lines[0]),
    rows: lines.slice(1).map(splitRow),
  };
}

export function isSupportedViewerPath(path: string): boolean {
  const lower = path.toLowerCase();
  return (
    lower.endsWith('.csv') ||
    lower.endsWith('.ts') ||
    lower.endsWith('.js') ||
    lower.endsWith('.json') ||
    lower.endsWith('.txt')
  );
}
