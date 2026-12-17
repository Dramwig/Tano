// SPDX-License-Identifier: Apache-2.0
import type { AssistantAgentSuiteEvent, AssistantRequest } from '@tano.page/protocol';

type StageIssue = { code: string; location: string; message: string };
type StageReport = { errors: readonly StageIssue[]; warnings: readonly StageIssue[] };
type KernelFailure = { ok: false; phase: string; error: string };
type InstallResult = KernelFailure | { ok: true; id: string; version: string; hash: string; migrated: boolean; pending?: 'turn-end' };
type ToolSchema = NonNullable<AssistantRequest['tools']>[number]['function'];

export interface WorkbenchAgentHarness {
  readonly description: { contract: 1; version: string; promptHints: string[]; tools: ToolSchema[] };
  readonly version: { version: string; hash: string };
  execute(name: string, args: unknown): Promise<unknown>;
  onSwitched(listener: (event: AssistantAgentSuiteEvent) => void): () => void;
  finish(completed: boolean): Promise<void>;
}

/** Structural host contract. Workbench can use Core without the private client kernel. */
export interface WorkbenchKernelBridge {
  inspect(): unknown;
  inspectSummary?(id?: string): unknown;
  stage(pkg: unknown): Promise<
    { ok: true; draftId: string; report: StageReport; bytes: number; hash: string } |
    (KernelFailure & { report: StageReport })
  >;
  install(draftId: string, signal?: AbortSignal): Promise<InstallResult>;
  rollback(id: string, signal?: AbortSignal): Promise<InstallResult>;
  reapprove?(id: string, signal?: AbortSignal): Promise<InstallResult>;
  unload?(id: string): Promise<void>;
  exitTakeover(): Promise<KernelFailure | { ok: true; exited: boolean; id?: string }>;
  harness?(signal?: AbortSignal): WorkbenchAgentHarness | undefined;
  rollbackAgentSuite?(hash: string): Promise<InstallResult>;
  enableFactorySeed?(id: string): Promise<InstallResult>;
  disableFactorySeed?(id: string): Promise<void>;
}
