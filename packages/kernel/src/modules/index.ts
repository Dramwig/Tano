// SPDX-License-Identifier: Apache-2.0
import type { SandboxedModulePackage } from '../sandbox/index.js';
import type { ModuleManifest, SwapPhase } from '../types.js';

export const MODULE_HISTORY_LIMIT = 5;
export const MODULES_CAPABILITY = 'kernel.modules';

export function requestsModulePrivilege(manifest: ModuleManifest): boolean {
  return manifest.requires?.some(({ name }) => name === MODULES_CAPABILITY) ?? false;
}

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
  readonly privileged?: true;
  readonly approvedBindings?: readonly string[];
}

/** Durable history is replaced in one write after approval and healthy observation. */
export interface ModuleStore {
  ids(): readonly string[];
  history(id: string): readonly ModuleVersion[];
  save(id: string, versions: readonly ModuleVersion[], selected?: 'history' | 'factory' | 'disabled'): void;
  isDisabled?(id: string): boolean;
  selectsFactory?(id: string): boolean;
}

export interface ModuleApproval {
  operation: 'install' | 'replace' | 'rollback' | 'reapprove';
  manifest: ModuleManifest;
  takesRoot: boolean;
  privileged?: true;
  bytes: number;
  hash: string;
  diff: string;
  report: StageReport;
  bindings: readonly string[];
}

export type ApprovalPresenter = (request: ModuleApproval, signal?: AbortSignal) => Promise<boolean>;
export type StageResult =
  | { ok: true; draftId: string; report: StageReport; bytes: number; hash: string }
  | { ok: false; phase: 'stage'; error: string; report: StageReport };
export type InstallFailure = { ok: false; phase: SwapPhase | 'approval' | 'history'; error: string; report?: StageReport };
export type InstallResult =
  | { ok: true; id: string; version: string; hash: string; migrated: boolean; pending?: 'turn-end' }
  | InstallFailure;

export interface ModuleHistoryEntry {
  id: string;
  versions: Array<{ version: string; hash: string; bytes: number; approvedAt: number }>;
}

export interface KernelNotice {
  kind: 'boot-skip' | 'sandbox-failure' | 'factory-agent-restored';
  id: string;
  message: string;
}
