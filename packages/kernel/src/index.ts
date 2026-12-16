// SPDX-License-Identifier: Apache-2.0
export { createKernel, type KernelOptions } from './kernel.js';
export {
  buildDependencyGraph,
  checkCandidateGraph,
  computeDeactivationOrder,
  isBlockingRequirement,
  listOptionalDependents,
  mergeModuleCapabilities,
  type DeactivationPlan,
  type DependencyCycle,
  type DependencyEdge,
  type DependencyGraph,
  type DependencyGraphNode,
  type DependencyGraphOptions,
  type DuplicateProviderConflict,
  type MissingProviderDiagnostic,
} from './graph.js';
export {
  AGENT_SUITE_CONTRACT, AGENT_SUITE_ID, REQUIRED_AGENT_TOOLS, AGENT_HARNESS,
  type AgentHarnessDescription, type AgentHarnessSession, type AgentSuiteEvent, type AgentSuiteVersion, type AgentToolSchema,
} from './agent-suite/contract.js';
export type { RecoveryCopy } from './recovery.js';
export { STORAGE_CAPABILITY, type StorageCapability, type StorageDriver } from './storage.js';
export { KERNEL_ABI_VERSION } from './types.js';
export { MAX_CAPABILITY_CONFIG_BYTES } from './modules/capability-config.js';
export {
  SANDBOX_HEARTBEAT, SANDBOX_LIMITS,
  type BootGuardStore, type SandboxAssetEntry, type SandboxCall, type SandboxExecutor, type SandboxExecutorLimits,
  type SandboxHost, type SandboxInstance, type SandboxProbe, type SandboxUiBundle, type SandboxedModulePackage,
} from './sandbox/index.js';
export type { TakeoverRenderer } from './root-stack.js';
export { MODULE_HISTORY_LIMIT, MODULES_CAPABILITY, type ApprovalPresenter, type InstallResult, type KernelNotice, type ModuleApproval,
  type ModuleStore, type ModuleVersion, type StageCheck, type StageIssue, type StageReport, type StageResult } from './modules/index.js';
export { parseSandboxPackage, packageBytes } from './modules/package.js';
export type {
  BeforeDeactivateHook,
  CapabilityBinding,
  CapabilityHandleFactory,
  CapabilityCaller,
  CapabilityConfig,
  CapabilityEffects,
  CapabilityEventDeclaration,
  CapabilityEventHandler,
  CapabilityEventMode,
  CapabilityEventTimeoutPolicy,
  CapabilityRequirement,
  DeactivationReason,
  DeactivationVeto,
  Disposer,
  ExecutionDomain,
  KernelInspection,
  KernelModule,
  LoadModuleOptions,
  LogLevel,
  ModuleContext,
  ModuleManifest,
  ModuleOrigin,
  ModuleState,
  SwapDependentOutcome,
  SwapPhase,
  SwapResult,
  UnloadModuleOptions,
} from './types.js';
