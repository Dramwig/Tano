// SPDX-License-Identifier: Apache-2.0
import type { AssistantMediaAttachment, AssistantProposal, AssistantRequest } from '@tano.page/protocol';
import type { UiActRequest, UiActResponse } from '@tano.page/protocol/ui-tree';
import type { UiTreeHostLike } from './registry';

export const UI_TREE_EXTENSION_NAMESPACE = 'ui-tree';
export const UI_TREE_ACT_ACTION = 'ui_act';

export const UI_TREE_TOOL_NAMES = new Set([
  'ui_inspect',
  'ui_query',
  'ui_act',
  'ui_visual_state',
  'ui_capture',
]);

export function buildUiTreeAssistantTools(
  options: { includeCapture?: boolean } = {},
): NonNullable<AssistantRequest['tools']> {
  const tools: NonNullable<AssistantRequest['tools']> = [
    {
      type: 'function',
      function: {
        name: 'ui_inspect',
        description:
          '非多模态读取当前 Tano 桌面端的语义化工作台树（AUTP v0.1）：返回当前窗口、分屏、标签页、侧边栏、弹窗、焦点节点及每个节点当前真实可用的动作列表。默认返回极简 compact 文本格式，省 Token。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            nodeId: { type: 'string', description: '可选：从指定节点 ID 或短句柄 ref 下钻展开，留空返回根节点' },
            depth: { type: 'integer', description: '可选：最大展开深度（0–8，默认 4）' },
            format: { type: 'string', enum: ['compact', 'json'], description: '可选：compact（默认）或 json' },
            includeActionSchemas: { type: 'boolean', description: '可选：是否在 compact 中附带动作参数签名' },
          },
          required: [],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'ui_query',
        description:
          '按语义类型（kind）、标签关键字（labelContains）或可用动作名（hasAction）快速检索工作台 UI 节点，返回匹配节点的稳定 ID 与短句柄。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            kind: { type: 'string', description: '可选：精确匹配节点类型，如 document_tab / pane / modal / command' },
            labelContains: { type: 'string', description: '可选：节点标题或 ID 的不区分大小写子串' },
            hasAction: { type: 'string', description: '可选：仅匹配支持指定动作名的节点，如 close / save / split_right' },
            limit: { type: 'integer', description: '可选：最多返回条数（默认 20，最大 100）' },
          },
          required: [],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'ui_act',
        description:
          '在工作台语义树的指定节点上执行其声明过的动作（如切换标签、向右/向下分屏、调整比例、切换源码模式、展开/收起侧边栏、打开设置等）。可逆动作直接执行并返回变更 diff；confirm 级高风险动作（如关闭未保存标签）会生成确认卡片等待用户确认。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            nodeId: { type: 'string', description: '目标节点稳定 ID（如 tab:doc:f01abc）或本次 revision 的短句柄（如 n8）' },
            action: { type: 'string', description: '节点上声明的动作名，如 activate / split_right / toggle_source_mode / close' },
            args: { type: 'object', description: '可选：动作参数对象' },
            expectedRevision: { type: 'integer', description: '可选乐观锁：最近一次 ui_inspect 返回的 revision（使用短句柄 ref 时必填）' },
            reason: { type: 'string', description: '可选：简明说明执行此界面操作的原因' },
          },
          required: ['nodeId', 'action'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'ui_visual_state',
        description:
          '只读观测工作台的视觉与样式状态：不传 nodeId 时返回全局明暗主题、解析后的 CSS 语义变量、WCAG 对比度自检、视口与多窗口列表；传入 nodeId（或短句柄 ref）时返回该节点对应 DOM 的实际边界框、可见性、溢出与计算排版样式。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            nodeId: {
              type: 'string',
              description: '可选：目标节点稳定 ID（如 sidebar / tab:doc:f01abc）或本次 revision 的短句柄 ref；留空返回全局视觉态',
            },
            expectedRevision: {
              type: 'integer',
              description: '可选乐观锁：最近一次 ui_inspect 返回的 revision（使用短句柄 ref 时必填）',
            },
          },
          required: [],
        },
      },
    },
  ];

  if (options.includeCapture) {
    tools.push({
      type: 'function',
      function: {
        name: 'ui_capture',
        description:
          '截取工作台语义树中指定可见节点的真实渲染画面并返回给多模态模型（绝不截取系统其他窗口，自动脱敏）。支持任意已挂载 DOM 的语义节点以及窗口/工作区/标签页/标题等节点。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            nodeId: { type: 'string', description: '目标节点稳定 ID（如 workbench / sidebar / tab:doc:f01abc / tab:doc:f01abc:h0）或本次 revision 的短句柄 ref' },
            expectedRevision: { type: 'integer', description: '可选乐观锁（使用短句柄 ref 时必填）' },
            padding: { type: 'integer', description: '可选裁剪边距像素（0–48）' },
            maxDimension: { type: 'integer', description: '可选最大边长像素（320–1600）' },
          },
          required: ['nodeId'],
        },
      },
    });
  }

  return tools;
}

export function uiTreeToolLabel(name: string): string | undefined {
  if (name === 'ui_inspect') return '读取工作台语义树';
  if (name === 'ui_query') return '检索工作台界面节点';
  if (name === 'ui_act') return '执行工作台界面操作';
  if (name === 'ui_visual_state') return '观测工作台视觉与样式状态';
  if (name === 'ui_capture') return '截取工作台节点视觉快照';
  return undefined;
}

export function createUiTreeConfirmationProposal(options: {
  workspaceId: string;
  runId: string;
  request: UiActRequest;
  response: UiActResponse;
}): AssistantProposal {
  const resolvedNodeId = options.response.nodeId ?? options.request.nodeId;
  const actionName = options.response.action ?? options.request.action;
  const reason = options.request.reason?.trim() || options.response.message || `确认执行界面操作 ${actionName}`;
  return {
    id: crypto.randomUUID(),
    runId: options.runId,
    workspaceId: options.workspaceId,
    kind: 'extension',
    path: `ui://${resolvedNodeId}/${actionName}`,
    base: '',
    content: JSON.stringify(
      {
        nodeId: resolvedNodeId,
        action: actionName,
        ...(options.request.args ? { args: options.request.args } : {}),
        ...(options.request.expectedRevision !== undefined
          ? { expectedRevision: options.request.expectedRevision }
          : {}),
        risk: options.response.risk ?? 'confirm',
      },
      null,
      2,
    ),
    reason,
    status: 'ready',
    extensionAction: {
      namespace: UI_TREE_EXTENSION_NAMESPACE,
      action: UI_TREE_ACT_ACTION,
      label: `工作台操作：${actionName}`,
      effect: 'write',
      payload: {
        nodeId: resolvedNodeId,
        action: actionName,
        args: options.request.args ?? {},
        ...(options.request.expectedRevision !== undefined
          ? { expectedRevision: options.request.expectedRevision }
          : {}),
        reason,
      },
    },
  };
}

export async function executeUiTreeAssistantTool(options: {
  host: UiTreeHostLike;
  toolName: string;
  args: Record<string, unknown>;
  workspaceId: string;
  runId: string;
  readOnly: boolean;
}): Promise<
  | { kind: 'result'; data: unknown; attachments?: AssistantMediaAttachment[] }
  | { kind: 'proposal'; proposal: AssistantProposal }
> {
  const { host, toolName, args, workspaceId, runId, readOnly } = options;

  if (toolName === 'ui_inspect') {
    const data = await host.inspect({
      ...(typeof args.nodeId === 'string' && args.nodeId.trim() ? { nodeId: args.nodeId.trim() } : {}),
      ...(typeof args.depth === 'number' ? { depth: args.depth } : {}),
      ...(args.format === 'json' || args.format === 'compact' ? { format: args.format } : {}),
      ...(typeof args.includeActionSchemas === 'boolean' ? { includeActionSchemas: args.includeActionSchemas } : {}),
    });
    return { kind: 'result', data };
  }

  if (toolName === 'ui_query') {
    const data = await host.query({
      ...(typeof args.kind === 'string' && args.kind.trim() ? { kind: args.kind.trim() } : {}),
      ...(typeof args.labelContains === 'string' && args.labelContains.trim()
        ? { labelContains: args.labelContains.trim() }
        : {}),
      ...(typeof args.hasAction === 'string' && args.hasAction.trim() ? { hasAction: args.hasAction.trim() } : {}),
      ...(typeof args.limit === 'number' ? { limit: args.limit } : {}),
    });
    return { kind: 'result', data };
  }

  if (toolName === 'ui_act') {
    const nodeId = typeof args.nodeId === 'string' ? args.nodeId.trim() : '';
    const action = typeof args.action === 'string' ? args.action.trim() : '';
    if (!nodeId || !action) {
      throw new Error('ui_act 缺少必填参数 nodeId 或 action');
    }
    const request: UiActRequest = {
      nodeId,
      action,
      ...(args.args && typeof args.args === 'object' && !Array.isArray(args.args)
        ? { args: args.args as Record<string, unknown> }
        : {}),
      ...(typeof args.expectedRevision === 'number' ? { expectedRevision: args.expectedRevision } : {}),
      ...(typeof args.reason === 'string' && args.reason.trim() ? { reason: args.reason.trim() } : {}),
    };

    const response = await host.act(request, {
      access: readOnly ? 'read' : 'review',
      allowConfirmed: false,
    });

    if (response.status === 'confirmation_required') {
      return {
        kind: 'proposal',
        proposal: createUiTreeConfirmationProposal({
          workspaceId,
          runId,
          request,
          response,
        }),
      };
    }

    return { kind: 'result', data: response };
  }

  if (toolName === 'ui_visual_state') {
    if (!host.visualState) {
      throw new Error('当前工作台宿主不支持 ui_visual_state');
    }
    const response = await host.visualState({
      ...(typeof args.nodeId === 'string' && args.nodeId.trim() ? { nodeId: args.nodeId.trim() } : {}),
      ...(typeof args.expectedRevision === 'number' ? { expectedRevision: args.expectedRevision } : {}),
    });
    return { kind: 'result', data: response };
  }

  if (toolName === 'ui_capture') {
    const nodeId = typeof args.nodeId === 'string' ? args.nodeId.trim() : '';
    if (!nodeId) {
      throw new Error('ui_capture 缺少必填参数 nodeId');
    }
    const response = await host.capture({
      nodeId,
      ...(typeof args.expectedRevision === 'number' ? { expectedRevision: args.expectedRevision } : {}),
      ...(typeof args.padding === 'number' ? { padding: args.padding } : {}),
      ...(typeof args.maxDimension === 'number' ? { maxDimension: args.maxDimension } : {}),
    });
    if (!response.ok || !response.base64 || !response.mime) {
      return { kind: 'result', data: response };
    }
    const safeName = (response.nodeId ?? nodeId).replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 60);
    const ext = response.mime === 'image/jpeg' ? 'jpg' : 'png';
    return {
      kind: 'result',
      data: {
        protocol: response.protocol,
        protocolVersion: response.protocolVersion,
        ok: true,
        revision: response.revision,
        nodeId: response.nodeId,
        kind: response.kind,
        width: response.width,
        height: response.height,
        redacted: response.redacted,
      },
      attachments: [
        {
          name: `autp-${safeName}.${ext}`,
          mime: response.mime,
          data: response.base64,
        },
      ],
    };
  }

  throw new Error(`未知的 UI Tree 工具：${toolName}`);
}

export async function applyUiTreeProposal(
  host: UiTreeHostLike,
  proposal: AssistantProposal,
): Promise<{ before: string; after: string; hash: string; fileId: string }> {
  const payload = proposal.extensionAction?.payload ?? {};
  const nodeId = typeof payload.nodeId === 'string' ? payload.nodeId : '';
  const action = typeof payload.action === 'string' ? payload.action : '';
  const args =
    payload.args && typeof payload.args === 'object' && !Array.isArray(payload.args)
      ? (payload.args as Record<string, unknown>)
      : {};
  const reason = typeof payload.reason === 'string' ? payload.reason : proposal.reason;

  const response = await host.act(
    { nodeId, action, args, reason },
    { access: 'write', allowConfirmed: true },
  );
  if (!response.ok) {
    throw new Error(response.message || `工作台操作 ${action} 执行失败`);
  }
  return {
    before: proposal.content,
    after: JSON.stringify(
      {
        status: response.status,
        revision: response.revision,
        message: response.message,
        diff: response.diff,
      },
      null,
      2,
    ),
    hash: `ui-rev-${response.revision}`,
    fileId: '',
  };
}
