// SPDX-License-Identifier: Apache-2.0
import {
  EXECUTION_CAPABILITIES,
  buildExecutionAutpNodes,
  createExecutionAgentTools,
  createExecutionArtifactBridge,
  createExecutionController,
  createNativeExecutionBackend,
  listNativeExecutionBackends,
  type ExecutionAgentToolName,
  type ExecutionController,
  type NativeExecutionInvoke,
} from '@tano.page/execution';
import type {
  ExecutionBackend,
  ExecutionJobRequest,
  ExecutionPlatform,
} from '@tano.page/protocol/execution';
import { isFeatureEnabled } from '@tano.page/workbench/features';
import { nativeInvoke } from '@tano.page/workbench/platform/native-bridge';
import type {
  TrustedAssistantToolOutcome,
  TrustedAssistantToolsProvider,
} from '@tano.page/workbench/shell/contributions/assistant-tools';
import type { FactoryContributionDefinition } from '@tano.page/workbench/shell/contributions/types';

const TOOL_LABELS: Readonly<Record<ExecutionAgentToolName, string>> = {
  'exec.backends': '查看可用执行后端',
  'exec.submit': '提交受控执行任务',
  'exec.status': '查看执行任务状态',
  'exec.logs': '读取执行增量日志',
  'exec.cancel': '取消执行任务',
  'exec.propose_artifacts': '采纳执行产物提案',
};

function resolvePlatform(native: boolean, mobile: boolean): ExecutionPlatform {
  if (mobile) return 'mobile';
  return native ? 'desktop' : 'web';
}

export function createExecutionAssistantToolsProvider(
  getController: () => ExecutionController | undefined,
  getArtifacts: () => ReturnType<typeof createExecutionArtifactBridge> | undefined,
  isWorkspaceTrusted: () => boolean,
): TrustedAssistantToolsProvider {
  const resolveTools = () => {
    const controller = getController();
    const artifacts = getArtifacts();
    if (!controller || !artifacts) return undefined;
    return createExecutionAgentTools({
      controller,
      artifacts,
      isWorkspaceTrusted,
    });
  };

  return {
    id: 'execution',
    namespace: 'tano.execution',
    summary: '在隔离容器、远端 SSH 或云端沙箱中提交受控计算任务、查询增量日志并安全回流产物（ADR 0004）。',
    listTools({ inline }) {
      if (inline) return [];
      const tools = resolveTools();
      if (!tools) return [];
      return tools.schemas.map((schema) => ({
        type: 'function' as const,
        function: {
          name: schema.name,
          description: schema.description,
          parameters: schema.parameters,
        },
      }));
    },
    toolLabel(name) {
      return TOOL_LABELS[name as ExecutionAgentToolName];
    },
    async executeTool(name, args): Promise<TrustedAssistantToolOutcome> {
      const tools = resolveTools();
      if (!tools) {
        throw new Error('执行服务模块未激活');
      }
      const data = await tools.executeTool(name as ExecutionAgentToolName, args);
      return { kind: 'result', data };
    },
  };
}

export const executionContribution: FactoryContributionDefinition = {
  id: 'execution',
  provides: [
    EXECUTION_CAPABILITIES.runtime,
    EXECUTION_CAPABILITIES.backends,
    EXECUTION_CAPABILITIES.jobs,
  ],
  create: ({ store }) => {
    if (!isFeatureEnabled('executionService')) return;
    let activeController: ExecutionController | undefined;
    let activeArtifacts: ReturnType<typeof createExecutionArtifactBridge> | undefined;

    const provider = createExecutionAssistantToolsProvider(
      () => activeController,
      () => activeArtifacts,
      () => Boolean(store?.workspace && !store.isDemo),
    );

    // Expose setter hooks via WeakMap-free closure bound on activate below
    (executionRuntimeBindings as WeakMap<object, (c?: ExecutionController, a?: ReturnType<typeof createExecutionArtifactBridge>) => void>).set(
      provider,
      (controller, artifacts) => {
        activeController = controller;
        activeArtifacts = artifacts;
      },
    );
    latestProvider = provider;

    return {
      agentTools: [provider],
    };
  },
  activate: ({ store, native, mobile }, moduleCtx) => {
    if (!isFeatureEnabled('executionService')) return;
    const platform = resolvePlatform(native, mobile);
    const controller = createExecutionController({
      platform,
      async beforeSubmit(request, risk) {
        if (!moduleCtx) return { allow: true };
        const verdict = await moduleCtx.dispatchCapabilityEvent<
          { request: ExecutionJobRequest; risk: typeof risk },
          { deny?: string } | undefined
        >(EXECUTION_CAPABILITIES.runtime, 'before-submit', { request, risk });
        if (verdict?.deny) return { allow: false, reason: verdict.deny };
        return { allow: true };
      },
      onJobCompleted(job) {
        moduleCtx?.emitCapabilityEvent(EXECUTION_CAPABILITIES.runtime, 'job-completed', job);
      },
    });
    const artifacts = createExecutionArtifactBridge();

    const boundProvider = latestProvider;
    const bind = boundProvider ? executionRuntimeBindings.get(boundProvider) : undefined;
    bind?.(controller, artifacts);

    const handle = {
      controller,
      artifacts,
      projectAutp: () => buildExecutionAutpNodes(controller.listJobs()),
    };

    moduleCtx?.provide(EXECUTION_CAPABILITIES.runtime, handle, {
      events: [
        { name: 'before-submit', mode: 'bail', deadlineMs: 250, onTimeout: 'pass' },
        'job-completed',
      ],
    });
    moduleCtx?.provide(EXECUTION_CAPABILITIES.backends, {
      register: (backend: ExecutionBackend) => controller.registerBackend(backend),
      list: () => controller.listBackends(),
    });
    moduleCtx?.provide(EXECUTION_CAPABILITIES.jobs, {
      submit: (req: ExecutionJobRequest) => controller.submit(req),
      approve: (jobId: string) => controller.approve(jobId, 'human'),
      reject: (jobId: string, reason?: string) => controller.reject(jobId, reason),
      refresh: (jobId: string) => controller.refresh(jobId),
      logs: (jobId: string, afterCursor?: number, maxBytes?: number) =>
        controller.logs(jobId, afterCursor, maxBytes),
      cancel: (jobId: string, reason?: string) => controller.cancel(jobId, reason),
      list: () => controller.listJobs(),
      get: (jobId: string) => controller.getJob(jobId),
    });

    let disposed = false;
    const unregisterNative: Array<() => void> = [];
    if (native && !mobile) {
      void listNativeExecutionBackends(nativeInvoke as NativeExecutionInvoke)
        .then((descriptors) => {
          if (disposed) return;
          for (const descriptor of descriptors) {
            unregisterNative.push(
              controller.registerBackend(
                createNativeExecutionBackend({
                  descriptor,
                  invoke: nativeInvoke as NativeExecutionInvoke,
                  resolveWorkspaceRoot: () => store?.workspace?.path,
                }),
              ),
            );
          }
        })
        .catch(() => {
          // Gracefully degrade when running outside a Tauri desktop runtime.
        });
    }

    return () => {
      disposed = true;
      for (const unregister of unregisterNative.reverse()) unregister();
      void controller.cancelAllActive('tano.execution deactivated');
      bind?.(undefined, undefined);
    };
  },
};

const executionRuntimeBindings = new WeakMap<
  TrustedAssistantToolsProvider,
  (controller?: ExecutionController, artifacts?: ReturnType<typeof createExecutionArtifactBridge>) => void
>();
let latestProvider: TrustedAssistantToolsProvider | undefined;
