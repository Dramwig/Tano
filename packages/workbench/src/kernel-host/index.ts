// SPDX-License-Identifier: Apache-2.0
export { bootKernelWorkbench, type BootKernelWorkbenchOptions, type BootedKernelWorkbench } from './boot';
export { createTanoWorkbenchModule } from './tano-workbench-module';
export { tanoRecoveryCopy } from './recovery-copy';
export {
  createFactoryModuleLoader,
  factoryCapabilityNames,
  provideFactoryContributionCapabilities,
  type FactoryModuleLoaderOptions,
  type FactorySandboxPluginBridge,
  type ListedFactoryModule,
  type ScopedContributionHandle,
} from './factory/modules';
export {
  CAPABILITY_BRIDGE_DEFAULT_TIMEOUT_MS,
  CAPABILITY_BRIDGE_MAX_PAYLOAD_BYTES,
  CAPABILITY_BRIDGE_MAX_TIMEOUT_MS,
  CapabilityBridgeError,
  createCapabilityBridge,
  registerWorkbenchCapabilityBridge,
  resolveWorkbenchCapabilityBridge,
  type CapabilityApprovalDescriptor,
  type CapabilityBridge,
  type CapabilityBridgeErrorCode,
  type RegisteredTrustedCapability,
  type SandboxServiceCallOptions,
  type SandboxServiceDispatcher,
  type TrustedCapabilitySandboxCaller,
  type TrustedCapabilitySandboxExposure,
} from './factory/capability-bridge';
export {
  composeUserDistroOverlay,
  createFactoryModulesController,
  isTrustedDistroModuleEnabled,
  readTrustedModulePreferences,
  registerFactoryModulesController,
  resolveFactoryModulesController,
  writeTrustedModulePreference,
  type FactoryModulesController,
} from './factory/module-controller';
export {
  CAPABILITY_NAME_RE,
  DISTRO_MANIFEST_VERSION,
  FACTORY_CAPABILITY_NAMES,
  distroEntryDomain,
  distroEntryEnabledByDefault,
  distroEntryExposure,
  findDistroSandboxModule,
  getDefaultDistroManifest,
  getDefaultFactoryModuleLoaders,
  listDistroBuiltinSandboxModules,
  listDistroCompanionModules,
  listDistroExperimentalModules,
  listDistroMarketplaceModules,
  listDistroPluginV2Modules,
  listDistroSandboxModules,
  listDistroSystemPluginIds,
  listDistroTrustedModules,
  normalizeDistroRequirement,
  registerDefaultDistro,
  resolveDefaultDistroManifest,
  resolveDistroModules,
  resolveDistroPlatform,
  tanoBaseDistroManifest,
  validateDistroManifest,
  type DistroCapabilityRequirement,
  type DistroActivationHints,
  type DistroSuite,
  type DistroManifest,
  type DistroModuleEntry,
  type DistroModuleExposure,
  type DistroPlatform,
  type DistroResolutionEnv,
  type DistroSandboxPackageFormat,
  type DistroSandboxPackageLoader,
  type FactoryModuleLoaders,
  type LoadedDistroSandboxPackage,
  type RegisteredDefaultDistro,
} from './factory/distro-manifest-schema';
export {
  createKernelDistroSandboxLoader,
  createPluginV2DistroSandboxLoader,
  isValidDistroDigest,
  sha256HexBytes,
} from './factory/sandbox-loader';
export {
  buildDevDistroOverlays,
  composeDevDistro,
  composeDistro,
  DISTRO_OVERLAY_VERSION,
  getDevDistroFixtureOverlays,
  setDevDistroFixtureOverlays,
  type ComposedDistro,
  type ComposeDistroOptions,
  type DevDistroOverlayInput,
  type DistroFieldProvenance,
  type DistroModuleProvenance,
  type DistroOverlay,
  type DistroOverlayLayer,
  type DistroOverlayOperation,
  type DistroSuiteOperation,
  type DistroProvenance,
} from './factory/distro-overlay';
export * from './factory/composition';
export {
  describeWorkbenchDistro,
  type DescribedDistroModule,
  type DescribedWorkbenchDistro,
} from './factory/distro-describe';
export { createClientKernel } from './kernel/client-kernel';
export { clientSandboxExecutor } from './kernel/sandbox-executor';
export {
  provideTanoSdkCapabilities,
  tanoSdkCapabilityNames,
  type TanoSdkBindHandlers,
} from './kernel/tano-sdk-capabilities';
export {
  checkSandboxModule,
  hasHardcodedSecret,
  hasLocalFilesystemPath,
  hasPrivateNetworkAddress,
  scanSandboxScriptSafety,
  scanSandboxTextSafety,
} from './kernel/preflight';
export {
  WORKSPACE_MODULE_TRUST_STORAGE_KEY,
  createWorkspaceModuleRuntime,
  createWorkspaceModuleTrustStore,
  type CreateWorkspaceModuleRuntimeOptions,
  type WorkspaceModuleEntry,
  type WorkspaceModulePendingEvent,
  type WorkspaceModuleRuntime,
  type WorkspaceModuleRuntimeKernel,
  type WorkspaceModuleStatus,
  type WorkspaceModuleTrustStore,
  type WorkspaceModulesSnapshot,
} from './workspace-modules';
export {
  buildKernelApprovalRequestForPlugin,
  convertPluginToKernelSandboxPackage,
  createUnifiedPluginBootGuard,
  requestKernelPluginApproval,
  type UnifiedConvertedPluginPackage,
} from '../plugins/runtime/kernel-plugin-bridge';
export { factoryAgentSuite } from './agent-suite';
export { createSandboxWorkbench, sandboxWorkbenchCapabilities } from './sandbox-workbench';
export {
  activateInstalledGeneratedShell,
  createKernelShellDefinition,
  preflightGeneratedShell,
  reportGeneratedShellFault,
  stageAndActivateGeneratedShell,
  type GeneratedShellCandidate,
  type SandboxedShellHostBridge,
  type ShellSwapOutcome,
} from './shell-bootstrap';
export {
  createShellManager,
  type MountedShellInstance,
  type ShellManager,
  type ShellManagerOptions,
  type ShellModuleDefinition,
  type ShellMountContext,
  type ShellSwitchResult,
} from './shell-manager';
export {
  createTrustedMinimalSurface,
  presentTrustedDecision,
  type TrustedApprovalHost,
  type TrustedDecisionRequest,
  type TrustedMinimalSurface,
  type TrustedSurfaceTrigger,
} from './trust-surface';
