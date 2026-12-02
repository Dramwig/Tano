// SPDX-License-Identifier: MIT
import type { SandboxedModulePackage } from '../sandbox/index';
import type { ModuleManifest, SwapPhase } from '../types';

export const MODULE_HISTORY_LIMIT = 5;

export interface StageIssue {
  code: string;
  location: string;
  message: string;
}

export interface StageReport {
  errors: readonly StageIssue[];
  warnings: readonly StageIssue[];
}

export type StageCheck = (pkg: SandboxedModulePackage) => StageReport | Promise<StageReport>;

export interface ModuleVersion {
  readonly pkg: SandboxedModulePackage;
  readonly hash: string;
  readonly bytes: number;
  readonly approvedAt: number;
}

/** Durable history is replaced in one write after approval and healthy observation. */
export interface ModuleStore {
  ids(): readonly string[];
  history(id: string): readonly ModuleVersion[];
  save(id: string, versions: readonly ModuleVersion[]): void;
}

export interface ModuleApproval {
  operation: 'install' | 'replace' | 'rollback';
  manifest: ModuleManifest;
  takesRoot: boolean;
  bytes: number;
  hash: string;
  diff: string;
  report: StageReport;
}

export type ApprovalPresenter = (request: ModuleApproval, signal?: AbortSignal) => Promise<boolean>;
export type StageResult =
  | { ok: true; draftId: string; report: StageReport; bytes: number; hash: string }
  | { ok: false; phase: 'stage'; error: string; report: StageReport };
export type InstallFailure = { ok: false; phase: SwapPhase | 'approval' | 'history'; error: string };
export type InstallResult =
  | { ok: true; id: string; version: string; hash: string; migrated: boolean }
  | InstallFailure;

export interface ModuleHistoryEntry {
  id: string;
  versions: Array<{ version: string; hash: string; bytes: number; approvedAt: number }>;
}

export interface KernelNotice {
  kind: 'boot-skip' | 'sandbox-failure';
  id: string;
  message: string;
}
