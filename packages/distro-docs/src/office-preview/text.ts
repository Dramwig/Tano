// SPDX-License-Identifier: Apache-2.0
import { parseOffice } from './parser';
import type { OfficeBlock, OfficePreview } from './model';

const officeExtensions = new Set(['xls', 'xlsx', 'doc', 'docx', 'ppt', 'pptx']);

function pathExtension(pathOrName: string): string {
  return /\.([^.]+)$/.exec(pathOrName.trim())?.[1]?.toLowerCase() ?? '';
}

export function isReadableOfficePath(pathOrName: string): boolean {
  return officeExtensions.has(pathExtension(pathOrName));
}

export function isReadableOfficeOrPdfPath(pathOrName: string): boolean {
  const ext = pathExtension(pathOrName);
  return officeExtensions.has(ext) || ext === 'pdf';
}

function renderInlineBlocks(blocks: readonly OfficeBlock[]): string {
  return blocks
    .map(block => {
      if (block.kind === 'paragraph') {
        return block.runs.map(run => run.text).join('');
      }
      if (block.kind === 'image') {
        return block.alt ? `[图片: ${block.alt}]` : '[图片]';
      }
      return block.rows
        .map(row => row.map(cell => renderInlineBlocks(cell.blocks).replace(/\s+/g, ' ').trim()).join(' | '))
        .join(' ; ');
    })
    .filter(Boolean)
    .join(' ');
}

function renderBlocks(blocks: readonly OfficeBlock[], lines: string[]): void {
  for (const block of blocks) {
    if (block.kind === 'paragraph') {
      const text = block.runs.map(run => run.text).join('').trimEnd();
      if (!text) continue;
      if (block.heading && block.heading >= 1 && block.heading <= 6) {
        lines.push(`${'#'.repeat(Math.min(6, block.heading + 1))} ${text}`);
      } else {
        lines.push(text);
      }
    } else if (block.kind === 'table') {
      for (const row of block.rows) {
        const cells = row.map(cell =>
          renderInlineBlocks(cell.blocks).replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim(),
        );
        lines.push(`| ${cells.join(' | ')} |`);
      }
      lines.push('');
    } else if (block.kind === 'image') {
      lines.push(block.alt ? `[图片: ${block.alt}]` : '[图片]');
    }
  }
}

export function formatOfficePreviewAsText(preview: OfficePreview): string {
  const lines: string[] = [];
  if (preview.kind === 'spreadsheet') {
    for (const sheet of preview.sheets) {
      lines.push(`## 工作表：${sheet.name}`);
      for (let r = 0; r < sheet.rows.length; r++) {
        const row = sheet.rows[r]!;
        let lastNonEmpty = row.length - 1;
        while (lastNonEmpty >= 0 && !row[lastNonEmpty]?.trim()) lastNonEmpty--;
        if (lastNonEmpty < 0) continue;
        const cells = row
          .slice(0, lastNonEmpty + 1)
          .map(cell => cell.replace(/\r?\n/g, ' ').replace(/\t/g, ' '));
        lines.push(cells.join('\t'));
      }
      if (sheet.truncated) {
        lines.push('[工作表内容已按解析上限截断]');
      }
      lines.push('');
    }
  } else {
    for (const page of preview.pages) {
      if (page.name) lines.push(`## ${page.name}`);
      renderBlocks(page.blocks, lines);
      lines.push('');
    }
  }
  return lines.join('\n').trimEnd();
}

export async function extractOfficeOrPdfText(bytes: Uint8Array, pathOrName: string): Promise<string> {
  const ext = pathExtension(pathOrName);
  if (officeExtensions.has(ext)) {
    return formatOfficePreviewAsText(parseOffice(bytes, ext));
  }
  if (ext === 'pdf') {
    const pdfjs = await import('pdfjs-dist');
    const { default: worker } = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
    pdfjs.GlobalWorkerOptions.workerSrc = worker;
    const task = pdfjs.getDocument({ data: bytes, useSystemFonts: true });
    try {
      const pdf = await task.promise;
      if (pdf.numPages > 500) throw new Error('PDF 超过 500 页读取上限');
      const pages: string[] = [];
      for (let index = 1; index <= pdf.numPages; index++) {
        const page = await pdf.getPage(index);
        const content = await page.getTextContent();
        const text = content.items
          .map(item => ('str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : ''))
          .join('')
          .trim();
        if (text) pages.push(`## 第 ${index} 页\n${text}`);
        page.cleanup();
      }
      if (!pages.length) throw new Error('PDF 没有可提取的文字；扫描件需要先进行 OCR');
      return pages.join('\n\n');
    } finally {
      await task.destroy();
    }
  }
  throw new Error(`不支持按文档格式解析此文件：${pathOrName}`);
}
