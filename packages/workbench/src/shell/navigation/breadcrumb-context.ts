import type { FileEntry } from '@tano.page/protocol';

export type BreadcrumbContextTarget =
  | { kind: 'workspace'; current: boolean }
  | { kind: 'directory'; path: string; file?: FileEntry; current: boolean }
  | { kind: 'file'; file: FileEntry; current: boolean };

export type BreadcrumbContextAction =
  | 'open'
  | 'open-directory'
  | 'open-home'
  | 'open-markdown-source'
  | 'reveal-in-tree'
  | 'rename'
  | 'copy'
  | 'copy-link'
  | 'copy-full-path'
  | 'open-default'
  | 'reveal';
