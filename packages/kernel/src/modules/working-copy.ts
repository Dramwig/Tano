// SPDX-License-Identifier: Apache-2.0
import type { SandboxedModulePackage } from '../sandbox/index.js';
import { packageHash } from './package.js';

export const modulePaths = ['manifest.json', 'worker.js', 'ui.html', 'ui.css', 'ui.js'] as const;
export type ModulePath = typeof modulePaths[number];
export type ModuleFiles = Partial<Record<ModulePath, string>>;
export const encoder = new TextEncoder();
const READ_BYTES = 24_000;

export function packageFiles({ manifest, worker, ui }: SandboxedModulePackage): ModuleFiles {
  return {
    'manifest.json': JSON.stringify(manifest, null, 2) + '\n',
    'worker.js': worker,
    ...(ui && { 'ui.html': ui.html, 'ui.css': ui.css, 'ui.js': ui.source }),
  };
}

export function filesPackage(files: ModuleFiles): SandboxedModulePackage {
  const hasUI = modulePaths.slice(2).some(path => files[path] !== undefined);
  const manifest = JSON.parse(files['manifest.json'] ?? '');
  return {
    manifest,
    worker: files['worker.js'] ?? '',
    ...(hasUI && { ui: { html: files['ui.html'] ?? '', css: files['ui.css'] ?? '', source: files['ui.js'] ?? '' } }),
  };
}

export const textHash = (content: string) => packageHash(encoder.encode(content));

function numbered(line: number, content: string) {
  return `${line}\t${content}`;
}

// Count the encoded JSON string, including escaped control characters. This
// keeps even a page full of quotes, tabs or non-ASCII text within the budget.
function jsonBytes(value: string) {
  return encoder.encode(JSON.stringify(value)).length - 2;
}

function fitText(value: string, budget: number) {
  let low = 0;
  let high = Math.min(value.length, budget);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (jsonBytes(value.slice(0, mid)) <= budget) low = mid;
    else high = mid - 1;
  }
  const next = value.charCodeAt(low);
  if (next >= 0xdc00 && next <= 0xdfff && /[\uD800-\uDBFF]/.test(value[low - 1] ?? '')) low--;
  return value.slice(0, low);
}

export function readLines(
  content: string, hash: string, offset = 1, limit = 400, column = 1,
) {
  if (![offset, limit, column].every(value => Number.isSafeInteger(value) && value >= 1)) {
    throw new Error('offset, limit and column must be positive integers');
  }
  const lines = content.split(/\r?\n/);
  const totalLines = lines.length;
  const output: string[] = [];
  let remaining = READ_BYTES - 1000;
  let nextOffset = offset;
  let nextColumn = column;
  const stop = Math.min(totalLines, offset + Math.min(limit, 1000) - 1);
  while (nextOffset <= stop) {
    const line = lines[nextOffset - 1];
    if (nextColumn > line.length + 1) throw new Error('column exceeds the line length');
    const source = line.slice(nextColumn - 1);
    const rendered = numbered(nextOffset, source);
    const bytes = jsonBytes(rendered) + 2;
    if (bytes > remaining) {
      if (!output.length) {
        const prefix = numbered(nextOffset, '');
        const chunk = fitText(source, remaining - jsonBytes(prefix));
        output.push(prefix + chunk);
        nextColumn += chunk.length;
      }
      break;
    }
    output.push(rendered);
    remaining -= bytes;
    nextOffset++;
    nextColumn = 1;
  }
  const endLine = Math.min(totalLines, nextOffset - (nextColumn === 1 ? 1 : 0));
  const cursor = nextColumn === 1 ? `offset=${nextOffset}` : `offset=${nextOffset}, column=${nextColumn}`;
  return {
    text: output.join('\n'), totalLines, hash, baseHash: hash, startLine: offset, endLine,
    ...(nextOffset <= totalLines && {
      nextOffset, ...(nextColumn > 1 && { nextColumn }),
      truncationNotice: `[Truncated: lines ${offset}-${endLine} of ${totalLines}. Continue with ${cursor}.]`,
    }),
  };
}

function excerpt(lines: string[], start: number, count: number) {
  return lines.slice(start, start + count).map((line, index) => {
    const text = fitText(line, 1000);
    return numbered(start + index + 1, text === line ? line : text + '… [line truncated]');
  }).join('\n');
}

function closestExcerpt(content: string, oldText: string) {
  const wanted = oldText.split(/\r?\n/).slice(0, 8).map(line => line.trim());
  const lines = content.split(/\r?\n/);
  const normalized = lines.map(line => line.trim());
  let best = 0;
  let bestScore = -1;
  for (let start = 0; start < lines.length; start++) {
    let score = 0;
    for (let i = 0; i < wanted.length && start + i < lines.length; i++) {
      const expected = wanted[i];
      const actual = normalized[start + i];
      if (expected === actual) score += expected.length ? 2 : 0.25;
      else {
        let common = 0;
        while (common < expected.length && expected[common] === actual[common]) common++;
        score += common / Math.max(expected.length, actual.length);
      }
    }
    if (score > bestScore) {
      best = start;
      bestScore = score;
    }
  }
  const start = Math.max(0, best - Math.floor((8 - wanted.length) / 2));
  return excerpt(lines, start, 8);
}

export function hashConflict(hash: string) {
  return {
    ok: false, code: 'base_hash_conflict', hash, baseHash: hash,
    error: 'File changed since reading (baseHash mismatch). Call kernel_read_module_file again.',
  } as const;
}

export function applyEdit(content: string, oldText: string, newText: string, baseHash: string, hash: string) {
  if (baseHash.trim() !== hash) return hashConflict(hash);
  if (oldText.length === 0) return { ok: false, code: 'empty_match', error: 'oldText must be non-empty' } as const;
  const index = content.indexOf(oldText);
  if (index < 0) {
    return {
      ok: false, code: 'no_match', error: 'oldText not found. Check indentation and line breaks in the closest excerpt.',
      closest: closestExcerpt(content, oldText),
    } as const;
  }
  if (content.indexOf(oldText, index + 1) >= 0) {
    return { ok: false, code: 'ambiguous_match', error: 'oldText is ambiguous. Include more context lines.' } as const;
  }
  const updated = content.slice(0, index) + newText + content.slice(index + oldText.length);
  const first = content.slice(0, index).split('\n').length - 1;
  const changedLines = newText.split('\n').length;
  const lines = updated.split(/\r?\n/);
  const start = Math.max(0, first - 3);
  const end = Math.min(lines.length, first + changedLines + 3);
  const context = end - start <= 14 ? excerpt(lines, start, end - start)
    : excerpt(lines, start, 7) + '\n… [edit truncated]\n' + excerpt(lines, end - 7, 7);
  return { ok: true, content: updated, context } as const;
}
