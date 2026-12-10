// SPDX-License-Identifier: Apache-2.0
export { bootKernelWorkbench, type BootKernelWorkbenchOptions, type BootedKernelWorkbench } from './boot';
export { createTanoWorkbenchModule } from './tano-workbench-module';
export { tanoRecoveryCopy } from './recovery-copy';
export {
  createFactoryModuleLoader,
  factoryCapabilityNames,
  provideFactoryContributionCapabilities,
  type FactoryModuleLoaderOptions,
  type ScopedContributionHandle,
} from './factory/modules';
export {
  DISTRO_MANIFEST_VERSION,
  FACTORY_CAPABILITY_NAMES,
  resolveDefaultDistroManifest,
  resolveDistroModules,
  resolveDistroPlatform,
  tanoFactoryModuleLoaders,
  tanoMinimalDistroManifest,
  tanoWorkbenchDistroManifest,
  validateDistroManifest,
  type DistroManifest,
  type DistroModuleEntry,
  type DistroPlatform,
  type DistroResolutionEnv,
} from './factory/distro-manifest';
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
export { factoryAgentChat } from './agent-chat';
export { createSandboxWorkbench, sandboxWorkbenchCapabilities } from './sandbox-workbench';
export { createClientConversation, type ClientConversation } from './sandbox-workbench/conversation';
