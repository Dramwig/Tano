// SPDX-License-Identifier: Apache-2.0
import type { InstallResult, StageResult } from '../modules/index.js';
export { MODULES_CAPABILITY } from '../modules/index.js';

export const AGENT_SUITE_ID = 'agent.suite';
export const AGENT_HARNESS = 'agent.harness';
export const AGENT_SUITE_CONTRACT = 1 as const;
export const REQUIRED_AGENT_TOOLS = Object.freeze([
  'kernel_inspect', 'kernel_read_module_source', 'kernel_stage', 'kernel_install',
] as const);

export interface AgentToolSchema {
  name: string;
  description: string;
  parameters: { type: 'object'; [key: string]: unknown };
}

export interface AgentHarnessDescription {
  contract: typeof AGENT_SUITE_CONTRACT;
  version: string;
  promptHints: string[];
  tools: AgentToolSchema[];
}

export interface AgentSelfTestReport {
  readSource: { id: string; version: string };
  stage: StageResult;
  install: { ok: false; reason: 'staged' };
}

export interface AgentSuiteVersion {
  version: string;
  hash: string;
}

export type AgentSuiteEvent =
  | (AgentSuiteVersion & { kind: 'switched' })
  | (AgentSuiteVersion & { kind: 'discarded'; reason: string })
  | (AgentSuiteVersion & { kind: 'first-call-failed'; error: string });

export interface AgentHarnessSession {
  readonly description: AgentHarnessDescription;
  readonly version: AgentSuiteVersion;
  execute(name: string, args: unknown): Promise<unknown>;
  onSwitched(listener: (event: AgentSuiteEvent) => void): () => void;
  finish(completed: boolean): Promise<void>;
  rollback(): Promise<InstallResult>;
}
