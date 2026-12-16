// SPDX-License-Identifier: Apache-2.0
export { BoundedExecutionLogBuffer } from './log-buffer';
export {
  createExecutionArtifactBridge,
  createMemoryArtifactStore,
  type AdoptArtifactsRequest,
  type AdoptArtifactsResult,
  type ArtifactWriteOutcome,
  type ExecutionAppDataArtifactStore,
  type ExecutionProvenanceRecorder,
  type ExecutionWorkspaceWriter,
} from './proposal-bridge';
export {
  createExecutionController,
  type ExecutionBeforeSubmitDecision,
  type ExecutionController,
  type ExecutionControllerOptions,
} from './controller';
export {
  buildExecutionAutpNodes,
  type ExecutionAutpActionRisk,
  type ExecutionAutpNode,
} from './autp-projection';
export {
  EXECUTION_CAPABILITIES,
  EXECUTION_MODULE_ID,
  createExecutionKernelModule,
  type CreatedExecutionKernelModule,
  type ExecutionDeactivateChoice,
  type ExecutionKernelModuleOptions,
  type ExecutionRuntimeHandle,
} from './module';
export {
  createMockExecutionBackend,
  type MockExecutionBackendOptions,
  type MockExecutionRunContext,
  type MockExecutionRunResult,
} from './mock-backend';
