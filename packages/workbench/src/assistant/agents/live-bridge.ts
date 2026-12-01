import type { Pinia } from 'pinia';
import {
  pluginRecord,
  type AssistantMediaAttachment,
  type AssistantProposal,
} from '@tano/protocol';
import {
  isNativeRuntime,
  nativeInvoke,
  nativeListen,
  type UnlistenFn,
} from '../../platform/native-bridge';
import { pluginAssistantWireName, wrapUntrustedPluginData } from '../../plugins/runtime/assistant-bridge';
import { resolveAssistantExtension, resolveOverlayExtension, useWorkbenchRuntime } from '../../runtime';
import { useWorkspaceStore } from '../../stores/workspace';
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
  'visual.inspect': { tool: 'inspect_workbench_visual_state' },
  'visual.capture': { tool: 'capture_workbench_snapshot' },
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
    signal?: AbortSignal;
  },
): Promise<LiveBridgeResponsePayload> {
  const { runtime, workspace } = deps;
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

let activeUnlisten: UnlistenFn | undefined;

export function startDesktopLiveBridge(pinia: Pinia): () => void {
  if (!isNativeRuntime()) return () => {};
  activeUnlisten?.();
  activeUnlisten = undefined;
  let disposed = false;
  void nativeListen<LiveBridgeIncomingRequest>('live-bridge:request', async event => {
    if (disposed) return;
    const payload = event.payload;
    if (!payload || typeof payload.requestId !== 'string') return;
    const runtime = useWorkbenchRuntime(pinia);
    const workspace = useWorkspaceStore(pinia);
    const response = await dispatchLiveBridgeRequest(payload, { runtime, workspace });
    await nativeInvoke('live_bridge_respond', {
      requestId: payload.requestId,
      response,
    }).catch(() => {});
  }).then(unlisten => {
    if (disposed) {
      unlisten();
    } else {
      activeUnlisten = unlisten;
    }
  });
  return () => {
    disposed = true;
    activeUnlisten?.();
    activeUnlisten = undefined;
  };
}
