// SPDX-License-Identifier: MIT

type StageIssue = { code: string; location: string; message: string };
type StageReport = { errors: readonly StageIssue[]; warnings: readonly StageIssue[] };
type KernelFailure = { ok: false; phase: string; error: string };
type InstallResult = KernelFailure | { ok: true; id: string; version: string; hash: string; migrated: boolean };

/** Structural host contract. Workbench can use Core without the private client kernel. */
export interface WorkbenchKernelBridge {
  inspect(): unknown;
  stage(pkg: unknown): Promise<
    { ok: true; draftId: string; report: StageReport; bytes: number; hash: string } |
    (KernelFailure & { report: StageReport })
  >;
  install(draftId: string, signal?: AbortSignal): Promise<InstallResult>;
  rollback(id: string, signal?: AbortSignal): Promise<InstallResult>;
  exitTakeover(): Promise<KernelFailure | { ok: true; exited: boolean; id?: string }>;
}
