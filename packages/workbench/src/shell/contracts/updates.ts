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

/**
 * Server-side compatibility verdict supplied by a product host (for example a
 * cloud service). The About page merges it with the native updater so the user
 * sees one status and one next step instead of two competing panels.
 */
export interface UpdateAdvisory {
  status: 'supported' | 'recommended' | 'deprecated' | 'blocked';
  /** The connected server is older than this client; only an administrator can fix it. */
  serverOutdated?: boolean;
  latestVersion?: string;
  minimumVersion?: string;
  deprecatedAfter?: string;
  reason?: string;
  releaseNotesUrl?: string;
}

export interface UpdateAdvisorySource {
  readonly current: UpdateAdvisory | undefined;
  check(): unknown;
}

export type UpdateTone = 'ok' | 'info' | 'warn' | 'danger' | 'neutral';
export type UpdateActionKind = 'check' | 'download' | 'install' | 'open-release' | 'open-downloads';

export interface UpdateAction {
  kind: UpdateActionKind;
  label: string;
  primary?: boolean;
}

export interface UpdateView {
  tone: UpdateTone;
  busy: boolean;
  title: string;
  detail: string;
  /** Present while downloading; `value` is omitted when the size is unknown. */
  progress?: { value?: number; text: string };
  /** At most two actions; the first one is the recommended next step. */
  actions: UpdateAction[];
  notice?: { tone: 'warn' | 'danger'; text: string };
  /** Version that the user can move to, when known. */
  nextVersion?: string;
  store: boolean;
}
