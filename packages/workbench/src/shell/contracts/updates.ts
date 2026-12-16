// SPDX-License-Identifier: Apache-2.0

export interface UpdateStatus {
  currentVersion: string;
  channel?: string;
  configured: boolean;
  reason: string | null;
  /** Native distribution identity chooses the manual download channel. */
  downloadUrl?: string;
  manual?: boolean;
}

export interface UpdateCandidate {
  id: string;
  version: string;
  notes: string;
  /** A Local announcement opens a release page and cannot be installed here. */
  manualUrl?: string | null;
  /** Native channels such as Microsoft Store may stage the package silently during check. */
  ready?: boolean;
}

export interface UpdateProgress {
  downloaded: number;
  total?: number;
  /** 0..1 completion when the channel reports progress without byte counts (Microsoft Store). */
  ratio?: number;
}

export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'available'
  | 'current'
  | 'downloading'
  | 'ready'
  | 'installing';
