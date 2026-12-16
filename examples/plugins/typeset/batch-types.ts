// SPDX-License-Identifier: Apache-2.0
import type { DiffLinePreview } from './model';

export interface BatchFilePreviewItem {
  readonly fileId: string;
  readonly path: string;
  readonly baseHash: string;
  readonly changeCount: number;
  readonly ruleCounts: Readonly<Record<string, number>>;
  readonly hunks: readonly DiffLinePreview[];
  readonly truncatedHunks: boolean;
  readonly selected: boolean;
}

export interface BatchOutcomeItem {
  readonly fileId: string;
  readonly path: string;
  readonly changeCount?: number;
  readonly reason: string;
}

export interface BatchPreviewState {
  readonly phase: 'idle' | 'scanning' | 'preview' | 'applying' | 'done';
  readonly folderPrefix: string;
  readonly folderLabel: string;
  readonly scannedCount: number;
  readonly unchangedCount: number;
  readonly pending: readonly BatchFilePreviewItem[];
  readonly readOnly: readonly BatchOutcomeItem[];
  readonly skipped: readonly BatchOutcomeItem[];
  readonly applied: readonly BatchOutcomeItem[];
  readonly conflicts: readonly BatchOutcomeItem[];
  readonly error: string;
  readonly [key: string]: unknown;
}

export function emptyBatchState(): BatchPreviewState {
  return {
    phase: 'idle',
    folderPrefix: '',
    folderLabel: '未选择文件夹',
    scannedCount: 0,
    unchangedCount: 0,
    pending: [],
    readOnly: [],
    skipped: [],
    applied: [],
    conflicts: [],
    error: '',
  };
}
