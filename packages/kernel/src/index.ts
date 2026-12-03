// SPDX-License-Identifier: Apache-2.0
export { createKernel, DEFAULT_OBSERVE_MS, type KernelOptions } from './kernel';
export {
  AGENT_SUITE_CONTRACT, AGENT_SUITE_ID, AGENT_HARNESS,
  type AgentHarnessDescription, type AgentHarnessSession, type AgentSuiteEvent, type AgentSuiteVersion, type AgentToolSchema,
} from './agent-suite/contract';
export type { RecoveryCopy } from './recovery';
export { STORAGE_CAPABILITY, type StorageCapability, type StorageDriver } from './storage';
export { KERNEL_ABI_VERSION } from './types';
export { MAX_CAPABILITY_CONFIG_BYTES } from './modules/capability-config';
export { SANDBOX_HEARTBEAT, SANDBOX_LIMITS, type BootGuardStore, type SandboxedModulePackage, type SandboxCall,
  type SandboxExecutor, type SandboxHost, type SandboxInstance, type SandboxProbe } from './sandbox/index';
export type { TakeoverRenderer } from './root-stack';
export { MODULE_HISTORY_LIMIT, MODULES_CAPABILITY, type ApprovalPresenter, type InstallResult, type KernelNotice, type ModuleApproval,
  type ModuleStore, type ModuleVersion, type StageCheck, type StageIssue, type StageReport, type StageResult } from './modules/index';
export { parseSandboxPackage, packageBytes } from './modules/package';
export type {
  CapabilityBinding,
  CapabilityCaller,
  CapabilityConfig,
  CapabilityEffects,
  CapabilityRequirement,
  Disposer,
  ExecutionDomain,
  KernelInspection,
  KernelModule,
  LogLevel,
  ModuleContext,
  ModuleManifest,
  ModuleOrigin,
  ModuleState,
  SwapPhase,
  SwapResult,
} from './types';
