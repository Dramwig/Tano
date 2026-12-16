// SPDX-License-Identifier: Apache-2.0

const TEXT_EXTENSIONS = new Set(['md', 'markdown', 'txt', 'log']);
const NOTION_HEX_SUFFIX_RE = /\s+[0-9a-f]{32}$/i;

export function isMarkdownOrTextPath(path: string): boolean {
  const ext = path.split('.').at(-1)?.toLowerCase() ?? '';
  return TEXT_EXTENSIONS.has(ext);
}

export function isIgnoredVaultEntry(path: string): boolean {
  return path.split('/').some((part) => !part || part.startsWith('.') || part === '__MACOSX');
}

/**
 * Strips Notion's trailing 32-hex page UUID from path segments while preserving extensions.
 * E.g. `Projects 0123456789abcdef0123456789abcdef/Roadmap fedcba9876543210fedcba9876543210.md`
 * -> `Projects/Roadmap.md`.
 */
export function stripNotionPathIds(path: string): string {
  const segments = path.split('/').filter(Boolean);
  return segments
    .map((segment, index) => {
      const isLast = index === segments.length - 1;
      if (isLast) {
        const dot = segment.lastIndexOf('.');
        if (dot > 0) {
          const stem = segment.slice(0, dot).replace(NOTION_HEX_SUFFIX_RE, '').trim();
          const ext = segment.slice(dot);
          return `${stem || segment.slice(0, dot)}${ext}`;
        }
      }
      const cleaned = segment.replace(NOTION_HEX_SUFFIX_RE, '').trim();
      return cleaned || segment;
    })
    .join('/');
}

export function normalizeLineEndings(content: string): string {
  return content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}
