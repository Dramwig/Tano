import type { Pinia } from 'pinia';
import {
  pluginRecord,
  type AssistantMediaAttachment,
  type AssistantProposal,
} from '@tano.page/protocol';
import {
  isNativeRuntime,
  claimNativeActivation,
  nativeListen,
} from '@tano.page/workbench/platform/native-bridge';
import { pluginAssistantWireName, wrapUntrustedPluginData } from '@tano.page/workbench/plugins/agent-tools/contracts';
import {
  resolveAssistantExtension,
  resolveOverlayExtension,
  resolveWorkbenchUiTreeHost,
  useWorkbenchRuntime,
} from '@tano.page/workbench/runtime';
import {
  createUiTreeConfirmationProposal,
  type UiTreeHostLike,
} from '@tano.page/workbench/ui-tree';
import { resolveTrustedAssistantTools } from '@tano.page/workbench/shell/contributions/assistant-tools';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { buildAssistantPluginBridge } from './plugin-bridge-builder';

export interface LiveBridgeIncomingRequest {
  requestId: string;
  method: string;
  params: unknown;
  workspaceId: string;
  clientName: string;
  access: 'read' | 'review' | 'write' | string;
}

export interface LiveBridgeResponsePayload {
  ok: boolean;
  data?: unknown;
  attachments?: AssistantMediaAttachment[];
  error?: string;
  code?: string;
}

export interface TrackedLiveProposal {
  proposal: AssistantProposal;
  clientName: string;
  createdAt: number;
}

const trackedLiveProposals = new Map<string, TrackedLiveProposal>();

export function listTrackedLiveProposals(): TrackedLiveProposal[] {
  return [...trackedLiveProposals.values()];
}

export function getTrackedLiveProposal(proposalId: string): TrackedLiveProposal | undefined {
  return trackedLiveProposals.get(proposalId);
}

export function updateTrackedLiveProposalStatus(
  proposalId: string,
  status: AssistantProposal['status'],
  applied?: AssistantProposal['applied'],
  error?: string,
) {
  const entry = trackedLiveProposals.get(proposalId);
  if (!entry) return;
  entry.proposal.status = status;
  if (applied) entry.proposal.applied = applied;
  if (error !== undefined) entry.proposal.error = error;
}

function recordLiveProposal(proposal: AssistantProposal, clientName: string) {
  trackedLiveProposals.set(proposal.id, {
    proposal,
    clientName,
    createdAt: Date.now(),
  });
  if (trackedLiveProposals.size > 200) {
    const oldest = trackedLiveProposals.keys().next().value;
    if (oldest) trackedLiveProposals.delete(oldest);
  }
}

function requireReviewAccess(access: string, method: string) {
  if (access === 'read') {
    throw new Error(`只读模式（--access read）不允许调用 ${method}`);
  }
}

const DIRECT_TOOL_METHOD_MAP: Record<string, { tool: string; requiresReview?: boolean }> = {
  'plugins.inspect': { tool: 'inspect_plugins' },
  'plugins.logs': { tool: 'inspect_plugin_logs' },
  'overlay.inspect': { tool: 'inspect_workbench_overlay' },
  'overlay.propose': { tool: 'propose_workbench_overlay', requiresReview: true },
  'forge.inspect': { tool: 'forge_inspect_drafts' },
  'forge.upsert': { tool: 'forge_upsert_draft', requiresReview: true },
  'forge.trial': { tool: 'forge_trial_draft' },
};

/**
 * Dispatches an incoming external Agent Harness live-bridge RPC against the
 * exact same Unified Capability Bus used by the built-in Tano Assistant.
 */
export async function dispatchLiveBridgeRequest(
  request: LiveBridgeIncomingRequest,
  deps: {
    runtime: ReturnType<typeof useWorkbenchRuntime>;
    workspace: ReturnType<typeof useWorkspaceStore>;
    uiTreeHost?: UiTreeHostLike;
    signal?: AbortSignal;
  },
): Promise<LiveBridgeResponsePayload> {
  const { runtime, workspace } = deps;
  const uiTreeHost = deps.uiTreeHost ?? resolveWorkbenchUiTreeHost();
  const signal = deps.signal ?? new AbortController().signal;
  const params = pluginRecord(request.params) ? request.params : {};
  const overlay = resolveOverlayExtension(runtime);
  const assistantExt = resolveAssistantExtension(runtime);

  try {
    if (request.method === 'live.status') {
      const extTools = assistantExt
        ? assistantExt
            .listTools({
              workspaceReadOnly: !!workspace.workspace?.readOnly,
              inline: false,
              background: false,
            })
            .map(tool => tool.function.name)
        : [];
      return {
        ok: true,
        data: {
          online: true,
          workspaceId: workspace.workspace?.id ?? null,
          workspacePath: workspace.workspace?.path ?? null,
          readOnly: !!workspace.workspace?.readOnly,
          safeMode: Boolean(overlay?.snapshot.safeMode),
          activeDocumentId: workspace.active?.id ?? null,
          activeDocumentPath: workspace.active?.path ?? null,
          uiTreeProtocol: uiTreeHost ? uiTreeHost.capabilities().protocolVersion : null,
          extensionTools: extTools,
        },
      };
    }

    if (!workspace.workspace) {
      return { ok: false, code: 'no_active_workspace', error: '当前桌面端未打开工作区' };
    }
    if (workspace.workspace.id !== request.workspaceId) {
      return {
        ok: false,
        code: 'workspace_mismatch',
        error: `桌面端当前工作区（${workspace.workspace.id}）与请求工作区（${request.workspaceId}）不一致`,
      };
    }

    if (request.method === 'live.proposal_status') {
      const proposalId = typeof params.proposalId === 'string' ? params.proposalId.trim() : '';
      if (!proposalId) {
        return { ok: false, code: 'invalid_argument', error: '缺少有效的 proposalId' };
      }
      const entry = trackedLiveProposals.get(proposalId);
      if (!entry) {
        return { ok: false, code: 'not_found', error: '未找到对应的活体提案记录' };
      }
      return {
        ok: true,
        data: {
          proposalId: entry.proposal.id,
          kind: entry.proposal.kind,
          path: entry.proposal.path,
          reason: entry.proposal.reason,
          status: entry.proposal.status,
          written: entry.proposal.status === 'applied',
          clientName: entry.clientName,
          ...(entry.proposal.applied ? { applied: entry.proposal.applied } : {}),
          ...(entry.proposal.error ? { error: entry.proposal.error } : {}),
        },
      };
    }

    const DIRECT_BRIDGE_METHODS = new Set([
      'ui.capabilities',
      'ui.inspect',
      'ui.query',
      'ui.act',
      'ui.visual_state',
      'visual.inspect',
      'ui.capture',
      'visual.capture',
      'workbench.commands',
      'workbench.navigate',
      'plugins.context',
    ]);
    if (DIRECT_BRIDGE_METHODS.has(request.method)) {
      const denyReason = await resolveTrustedAssistantTools()?.checkBeforeExecute({
        toolName: request.method,
        providerId: 'live-bridge',
        namespace: 'tano.live-bridge',
        workspaceId: workspace.workspace.id,
        readOnly: request.access === 'read' || !!workspace.workspace.readOnly,
        args: params,
      });
      signal.throwIfAborted();
      if (denyReason) {
        return {
          ok: false,
          code: 'denied',
          error: denyReason,
          data: { ok: false, denied: true, reason: denyReason },
        };
      }
    }

    if (request.method === 'ui.capabilities') {
      if (!uiTreeHost) {
        return { ok: false, code: 'host_unavailable', error: '当前工作台未启用语义化 UI 树（AUTP）' };
      }
      return { ok: true, data: uiTreeHost.capabilities() };
    }

    if (request.method === 'ui.inspect') {
      if (!uiTreeHost) {
        return { ok: false, code: 'host_unavailable', error: '当前工作台未启用语义化 UI 树（AUTP）' };
      }
      const data = await uiTreeHost.inspect({
        ...(typeof params.nodeId === 'string' && params.nodeId.trim() ? { nodeId: params.nodeId.trim() } : {}),
        ...(typeof params.depth === 'number' ? { depth: params.depth } : {}),
        ...(params.format === 'json' || params.format === 'compact' ? { format: params.format } : {}),
        ...(typeof params.includeActionSchemas === 'boolean'
          ? { includeActionSchemas: params.includeActionSchemas }
          : {}),
        ...(typeof params.maxBytes === 'number' ? { maxBytes: params.maxBytes } : {}),
      });
      return { ok: true, data };
    }

    if (request.method === 'ui.query') {
      if (!uiTreeHost) {
        return { ok: false, code: 'host_unavailable', error: '当前工作台未启用语义化 UI 树（AUTP）' };
      }
      const data = await uiTreeHost.query({
        ...(typeof params.kind === 'string' && params.kind.trim() ? { kind: params.kind.trim() } : {}),
        ...(typeof params.labelContains === 'string' && params.labelContains.trim()
          ? { labelContains: params.labelContains.trim() }
          : {}),
        ...(typeof params.hasAction === 'string' && params.hasAction.trim()
          ? { hasAction: params.hasAction.trim() }
          : {}),
        ...(typeof params.limit === 'number' ? { limit: params.limit } : {}),
      });
      return { ok: true, data };
    }

    if (request.method === 'ui.act') {
      if (!uiTreeHost) {
        return { ok: false, code: 'host_unavailable', error: '当前工作台未启用语义化 UI 树（AUTP）' };
      }
      const nodeId = typeof params.nodeId === 'string' ? params.nodeId.trim() : '';
      const action = typeof params.action === 'string' ? params.action.trim() : '';
      if (!nodeId || !action) {
        return { ok: false, code: 'invalid_args', error: 'ui.act 需要提供有效的 nodeId 与 action' };
      }
      const actAccess = request.access === 'write' ? 'write' : request.access === 'review' ? 'review' : 'read';
      const actRequest = {
        nodeId,
        action,
        ...(pluginRecord(params.args) ? { args: params.args } : {}),
        ...(typeof params.expectedRevision === 'number' ? { expectedRevision: params.expectedRevision } : {}),
        ...(typeof params.reason === 'string' && params.reason.trim() ? { reason: params.reason.trim() } : {}),
      };
      const outcome = await uiTreeHost.act(actRequest, {
        access: actAccess,
        allowConfirmed: false,
      });
      if (outcome.status === 'confirmation_required') {
        const proposal = createUiTreeConfirmationProposal({
          workspaceId: workspace.workspace.id,
          runId: `live:${request.requestId}`,
          request: actRequest,
          response: outcome,
        });
        recordLiveProposal(proposal, request.clientName);
        return {
          ok: true,
          data: {
            ...outcome,
            proposalId: proposal.id,
            status: 'awaiting_review',
            note: '该高风险界面操作已进入 Tano 审阅队列，等待用户确认；可通过 tano_live_proposal_status 查询审阅结果。',
          },
        };
      }
      if (!outcome.ok) {
        return {
          ok: false,
          code: outcome.code ?? 'denied',
          error: outcome.message || '工作台界面操作被拒绝',
          data: outcome,
        };
      }
      return { ok: true, data: outcome };
    }

    if (request.method === 'ui.visual_state' || request.method === 'visual.inspect') {
      if (!uiTreeHost?.visualState) {
        return { ok: false, code: 'host_unavailable', error: '当前工作台未启用语义化 UI 树视觉状态能力（ui_visual_state）' };
      }
      const outcome = await uiTreeHost.visualState({
        ...(typeof params.nodeId === 'string' && params.nodeId.trim() ? { nodeId: params.nodeId.trim() } : {}),
        ...(typeof params.expectedRevision === 'number' ? { expectedRevision: params.expectedRevision } : {}),
      });
      if (!outcome.ok) {
        return {
          ok: false,
          code: outcome.code ?? 'provider_error',
          error: outcome.message || '工作台视觉状态查询失败',
          data: outcome,
        };
      }
      return { ok: true, data: outcome };
    }

    if (request.method === 'ui.capture' || request.method === 'visual.capture') {
      if (!uiTreeHost) {
        return { ok: false, code: 'host_unavailable', error: '当前工作台未启用语义化 UI 树（AUTP）' };
      }
      const nodeId =
        typeof params.nodeId === 'string' && params.nodeId.trim()
          ? params.nodeId.trim()
          : request.method === 'visual.capture'
            ? 'workbench'
            : '';
      if (!nodeId) {
        return { ok: false, code: 'invalid_args', error: 'ui.capture 需要提供有效的 nodeId' };
      }
      const outcome = await uiTreeHost.capture({
        nodeId,
        ...(typeof params.expectedRevision === 'number' ? { expectedRevision: params.expectedRevision } : {}),
        ...(typeof params.padding === 'number' ? { padding: params.padding } : {}),
        ...(typeof params.maxDimension === 'number' ? { maxDimension: params.maxDimension } : {}),
      });
      if (!outcome.ok || !outcome.base64 || !outcome.mime) {
        return {
          ok: false,
          code: outcome.code ?? 'capture_unavailable',
          error: outcome.message || '节点视觉快照截取失败',
          data: outcome,
        };
      }
      const safeName = (outcome.nodeId ?? nodeId).replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 60);
      const ext = outcome.mime === 'image/jpeg' ? 'jpg' : 'png';
      return {
        ok: true,
        data: {
          protocol: outcome.protocol,
          protocolVersion: outcome.protocolVersion,
          ok: true,
          revision: outcome.revision,
          nodeId: outcome.nodeId,
          kind: outcome.kind,
          width: outcome.width,
          height: outcome.height,
          redacted: outcome.redacted,
        },
        attachments: [
          {
            name: `autp-${safeName}.${ext}`,
            mime: outcome.mime,
            data: outcome.base64,
          },
        ],
      };
    }

    if (request.method === 'workbench.commands') {
      const pluginCommands = (workspace.installedPlugins ?? [])
        .filter(item => item.enabled && item.authorized && item.manifest.manifestVersion === 2)
        .flatMap(item =>
          item.manifest.manifestVersion === 2
            ? item.manifest.commands.map(cmd => ({
                source: 'plugin',
                pluginId: item.manifest.id,
                pluginName: item.manifest.name,
                id: cmd.id,
                label: cmd.label,
              }))
            : [],
        );
      return { ok: true, data: { commands: pluginCommands } };
    }

    if (request.method === 'workbench.navigate') {
      requireReviewAccess(request.access, request.method);
      if (typeof params.fileId === 'string' && params.fileId.trim()) {
        const targetId = params.fileId.trim();
        const fileEntry = workspace.workspace.files.find(
          item => item.kind === 'file' && item.id === targetId,
        );
        if (!fileEntry) {
          return { ok: false, code: 'not_found', error: `未找到文件 ID：${targetId}` };
        }
        await workspace.openFile(fileEntry);
        return { ok: true, data: { opened: 'document', fileId: targetId, path: fileEntry.path } };
      }
      if (typeof params.pluginId === 'string' && typeof params.viewId === 'string') {
        workspace.openPluginView(params.pluginId.trim(), params.viewId.trim());
        return {
          ok: true,
          data: { opened: 'plugin-view', pluginId: params.pluginId.trim(), viewId: params.viewId.trim() },
        };
      }
      return {
        ok: false,
        code: 'invalid_argument',
        error: 'workbench.navigate 需要提供 fileId 或 pluginId + viewId',
      };
    }

    if (request.method === 'plugins.context') {
      const pluginId = typeof params.pluginId === 'string' ? params.pluginId.trim() : '';
      const providerId = typeof params.providerId === 'string' ? params.providerId.trim() : '';
      const query = typeof params.query === 'string' ? params.query : '';
      if (!pluginId || !providerId) {
        return { ok: false, code: 'invalid_argument', error: 'plugins.context 需要提供 pluginId 与 providerId' };
      }
      const raw = await workspace.queryPluginAssistantContext(pluginId, providerId, query);
      return {
        ok: true,
        data: {
          pluginId,
          providerId,
          untrustedPluginData: wrapUntrustedPluginData(pluginId, `context:${providerId}`, raw),
        },
      };
    }

    const { pluginBridge } = buildAssistantPluginBridge({
      runtime,
      workspace,
      expected: { id: workspace.workspace.id, path: workspace.workspace.path },
      runId: `live:${request.requestId}`,
      inline: false,
      background: false,
      supportsImageAttachments: true,
    });

    if (!pluginBridge) {
      return { ok: false, code: 'unavailable', error: '当前工作台未启用插件或扩展能力总线' };
    }

    let targetToolName: string | undefined;
    let targetArgs: Record<string, unknown> = params;

    if (request.method === 'plugins.invoke_tool') {
      const pluginId = typeof params.pluginId === 'string' ? params.pluginId.trim() : '';
      const toolName = typeof params.toolName === 'string' ? params.toolName.trim() : '';
      if (!pluginId || !toolName) {
        return { ok: false, code: 'invalid_argument', error: 'plugins.invoke_tool 需要提供 pluginId 与 toolName' };
      }
      targetToolName = pluginAssistantWireName(pluginId, toolName);
      targetArgs = pluginRecord(params.args) ? params.args : {};
    } else {
      const mapped = DIRECT_TOOL_METHOD_MAP[request.method];
      if (!mapped) {
        return { ok: false, code: 'method_not_found', error: `不支持的活体方法：${request.method}` };
      }
      if (mapped.requiresReview) {
        requireReviewAccess(request.access, request.method);
      }
      targetToolName = mapped.tool;
    }

    if (!pluginBridge.isPluginTool(targetToolName)) {
      return {
        ok: false,
        code: 'unavailable',
        error: `当前发行版或工作区未启用能力：${targetToolName}`,
      };
    }

    const outcome = await pluginBridge.executeTool(
      {
        id: request.requestId,
        type: 'function',
        function: { name: targetToolName, arguments: JSON.stringify(targetArgs) },
      },
      signal,
    );

    if (outcome.kind === 'proposal') {
      requireReviewAccess(request.access, request.method);
      recordLiveProposal(outcome.proposal, request.clientName);
      return {
        ok: true,
        data: {
          proposalId: outcome.proposal.id,
          kind: outcome.proposal.kind,
          path: outcome.proposal.path,
          reason: outcome.proposal.reason,
          status: 'awaiting_review',
          written: false,
          note: '提案已进入 Tano 审阅队列，等待用户确认；可通过 tano_live_proposal_status 查询审阅结果。',
        },
      };
    }

    if (
      outcome.data &&
      typeof outcome.data === 'object' &&
      !Array.isArray(outcome.data) &&
      (outcome.data as { denied?: unknown }).denied === true &&
      typeof (outcome.data as { reason?: unknown }).reason === 'string'
    ) {
      return {
        ok: false,
        code: 'denied',
        error: (outcome.data as { reason: string }).reason,
        data: outcome.data,
      };
    }

    return {
      ok: true,
      data: outcome.data,
      ...(outcome.attachments?.length ? { attachments: outcome.attachments } : {}),
    };
  } catch (error) {
    return {
      ok: false,
      code: 'execution_error',
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function startDesktopLiveBridge(
  pinia: Pinia, workspaceAvailable: () => boolean, onLost: () => void,
) {
  if (!isNativeRuntime()) throw new Error('外部 Agent 网关仅支持桌面端');
  const controller = new AbortController();
  let disposed = false;
  let activation: ReturnType<typeof claimNativeActivation> | undefined;
  const listening = nativeListen<string>('live-bridge:request', async event => {
    const lease = activation;
    if (disposed || !lease || typeof event.payload !== 'string') return;
    // Only the native listener supplies authenticated payloads. A forged,
    // delayed or replayed event cannot inject a tool request.
    const payload = await lease.invoke<LiveBridgeIncomingRequest | null>(
      'live_bridge_take', { requestId: event.payload },
    ).catch(() => null);
    if (!payload || disposed || payload.requestId !== event.payload) return;
    const response = workspaceAvailable()
      ? await dispatchLiveBridgeRequest(payload, {
        runtime: useWorkbenchRuntime(pinia), workspace: useWorkspaceStore(pinia), signal: controller.signal,
      })
      : payload.method === 'live.status'
        ? { ok: true, data: { online: true, workspaceId: null, extensionTools: [] } }
        : { ok: false, code: 'no_active_workspace', error: '当前工作区不可用' };
    if (!disposed) await lease.invoke('live_bridge_respond', {
      requestId: payload.requestId,
      response,
    }).catch(() => {});
  });
  const started = listening.then(async unlisten => {
    if (disposed) { unlisten(); return; }
    activation = claimNativeActivation('tano.agent-gateway', () => {
      void stop().catch(() => {});
      onLost();
    });
    try {
      await activation.ready;
    } catch (error) {
      unlisten();
      throw error;
    }
    return unlisten;
  });
  let closing: Promise<void> | undefined;
  function stop(): Promise<void> {
    disposed = true;
    controller.abort();
    return closing ??= (async () => {
      try {
        await activation?.release();
      } finally {
        const unlisten = await started.catch(() => undefined);
        unlisten?.();
      }
    })();
  }
  return {
    ready: started.then(() => {}),
    async status() {
      if (!activation || disposed) return { running: false };
      const result = await activation.invoke<{ running: boolean }>('live_bridge_status');
      return { running: result.running === true };
    },
    stop,
  };
}
