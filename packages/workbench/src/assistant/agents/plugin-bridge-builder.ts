import type { AssistantRequest, AssistantToolCall } from '@tano/protocol';
import type { AssistantDeferredToolGroup } from '../engine';
import {
  buildUnifiedCoreTools,
  executeCodingHarnessTool,
  UNIFIED_FILE_TOOL_NAMES,
  type ManagedDocumentBridge,
} from './coding-harness';
import { invokeExternalMcpTool, type CompiledMcpBridge } from './mcp-client';
import {
  executeWebFetchTool,
  SUBAGENT_TOOL_SCHEMA,
  WEB_FETCH_TOOL_SCHEMA,
} from './subagent';
import {
  canPluginToolExecute,
  compilePluginAssistantTools,
  createPluginToolProposal,
  describeInstalledPluginsForAssistant,
  wrapUntrustedPluginData,
} from '../../plugins/runtime/assistant-bridge';
import { resolveAssistantExtension, type useWorkbenchRuntime } from '../../runtime';
import type { useWorkspaceStore } from '../../stores/workspace';

const VISUAL_EXTENSION_TOOL_NAMES = new Set([
  'inspect_workbench_visual_state',
  'capture_workbench_snapshot',
]);

const PLUGIN_OPS_TOOL_NAMES = new Set([
  'inspect_plugins',
  'inspect_plugin_logs',
  'open_plugin_view',
]);

const MAX_EAGER_TOOLS_PER_PLUGIN = 2;
const MAX_EAGER_PLUGIN_TOOLS_TOTAL = 6;

export function buildAssistantPluginBridge(options: {
  runtime: ReturnType<typeof useWorkbenchRuntime>;
  workspace: ReturnType<typeof useWorkspaceStore>;
  expected: { id: string; path: string };
  runId: string;
  inline: boolean;
  background: boolean;
  unifiedFiles?: boolean;
  codingMode?: boolean;
  managedDocs?: ManagedDocumentBridge;
  mentionedPluginIds?: readonly string[];
  externalMcp?: CompiledMcpBridge;
  subagentRunner?: (task: string, scopePath: string | undefined, signal: AbortSignal) => Promise<unknown>;
  supportsImageAttachments?: boolean;
}) {
  const {
    runtime,
    workspace,
    expected,
    runId,
    inline,
    background,
    unifiedFiles,
    codingMode,
    managedDocs,
    mentionedPluginIds,
    externalMcp,
    subagentRunner,
    supportsImageAttachments,
  } = options;

  const workspaceReadOnly = !!workspace.workspace?.readOnly;
  const nativeDesktop =
    !inline &&
    !background &&
    runtime.native &&
    !runtime.mobile &&
    runtime.adapter.mode === 'desktop';
  const nativeCodeEnabled = nativeDesktop && !!codingMode && !workspaceReadOnly;
  const includeShell = nativeCodeEnabled;
  const useUnifiedFiles = !!unifiedFiles && !inline && !background;

  const unifiedCoreTools = useUnifiedFiles
    ? buildUnifiedCoreTools({ includeShell, readOnly: workspaceReadOnly })
    : [];

  const assistantExtension = resolveAssistantExtension(runtime);
  const extensionTools = assistantExtension
    ? assistantExtension.listTools({
        workspaceReadOnly,
        inline,
        background,
      })
    : [];
  const extensionToolNames = new Set(extensionTools.map(tool => tool.function.name));
  const extensionPromptHints =
    assistantExtension?.promptHints?.({ workspaceReadOnly }) ?? [];

  const compiledPlugins = compilePluginAssistantTools(
    workspace.installedPlugins ?? [],
    workspace.pluginRuntime ?? [],
    workspaceReadOnly,
  );

  // Split compiled plugin tools into:
  // 1) plugin_ops (host metadata/log/view tools) -> deferred group 'plugin_ops'
  // 2) third-party plugin__* tools -> eager if @mentioned or manifest eager:true (within quota), else deferred group 'plugin:<id>'
  const pluginOpsTools: NonNullable<AssistantRequest['tools']> = [];
  const eagerPluginTools: NonNullable<AssistantRequest['tools']> = [];
  const deferredByPlugin = new Map<
    string,
    {
      pluginName: string;
      description: string;
      groupMeta: Map<string, { label?: string; description: string }>;
      ungrouped: NonNullable<AssistantRequest['tools']>;
      subGroups: Map<string, NonNullable<AssistantRequest['tools']>>;
    }
  >();
  const mentionedSet = new Set(mentionedPluginIds ?? []);
  const eagerCountByPlugin = new Map<string, number>();
  let totalEagerPluginTools = 0;

  const installedById = new Map((workspace.installedPlugins ?? []).map(item => [item.manifest.id, item]));

  for (const toolSchema of compiledPlugins.tools) {
    const wireName = toolSchema.function.name;
    if (PLUGIN_OPS_TOOL_NAMES.has(wireName)) {
      pluginOpsTools.push(toolSchema);
      continue;
    }
    const compiled = compiledPlugins.pluginTools.get(wireName);
    if (!compiled) continue;

    const isMentioned = mentionedSet.has(compiled.pluginId);
    const wantsEager = !!compiled.tool.eager;
    const perPluginUsed = eagerCountByPlugin.get(compiled.pluginId) ?? 0;

    if (
      isMentioned ||
      (wantsEager && perPluginUsed < MAX_EAGER_TOOLS_PER_PLUGIN && totalEagerPluginTools < MAX_EAGER_PLUGIN_TOOLS_TOTAL)
    ) {
      eagerPluginTools.push(toolSchema);
      if (!isMentioned) {
        eagerCountByPlugin.set(compiled.pluginId, perPluginUsed + 1);
        totalEagerPluginTools++;
      }
      continue;
    }

    let bucket = deferredByPlugin.get(compiled.pluginId);
    if (!bucket) {
      const installation = installedById.get(compiled.pluginId);
      const groupMeta = new Map<string, { label?: string; description: string }>();
      if (installation?.manifest.manifestVersion === 2 && installation.manifest.assistantToolGroups?.length) {
        for (const meta of installation.manifest.assistantToolGroups) {
          groupMeta.set(meta.id, { label: meta.label, description: meta.description });
        }
      }
      bucket = {
        pluginName: compiled.pluginName,
        description: installation?.manifest.description ?? compiled.pluginName,
        groupMeta,
        ungrouped: [],
        subGroups: new Map(),
      };
      deferredByPlugin.set(compiled.pluginId, bucket);
    }

    const subGroupId = compiled.tool.group?.trim();
    if (subGroupId) {
      let list = bucket.subGroups.get(subGroupId);
      if (!list) {
        list = [];
        bucket.subGroups.set(subGroupId, list);
      }
      list.push(toolSchema);
    } else {
      bucket.ungrouped.push(toolSchema);
    }
  }

  // Split extension tools strictly into 'visual' vs 'malleable' (single ownership).
  const visualExtensionTools: NonNullable<AssistantRequest['tools']> = [];
  const malleableExtensionTools: NonNullable<AssistantRequest['tools']> = [];
  for (const toolSchema of extensionTools) {
    if (VISUAL_EXTENSION_TOOL_NAMES.has(toolSchema.function.name)) {
      visualExtensionTools.push(toolSchema);
    } else {
      malleableExtensionTools.push(toolSchema);
    }
  }

  const deferredToolGroups: AssistantDeferredToolGroup[] = [];
  if (visualExtensionTools.length) {
    deferredToolGroups.push({
      id: 'visual',
      summary: '视觉自测：检查工作台 CSS/对比度/布局状态，或按窗口/工作区/标签页/组件粒度截取可视化快照',
      tools: visualExtensionTools,
    });
  }
  if (malleableExtensionTools.length) {
    deferredToolGroups.push({
      id: 'malleable',
      summary: '工作台可塑与插件工坊：调整个人界面微调层（Overlay），或创建/试运行 Plugin Forge 插件草稿',
      tools: malleableExtensionTools,
      ...(extensionPromptHints.length ? { promptHints: extensionPromptHints } : {}),
    });
  }
  if (pluginOpsTools.length) {
    deferredToolGroups.push({
      id: 'plugin_ops',
      summary: '插件管理：查看已安装插件列表、排查运行日志、打开插件视图',
      tools: pluginOpsTools,
    });
  }
  for (const [pluginId, bucket] of deferredByPlugin.entries()) {
    const parentId = `plugin:${pluginId}`;
    const totalCount =
      bucket.ungrouped.length +
      [...bucket.subGroups.values()].reduce((sum, list) => sum + list.length, 0);

    if (bucket.subGroups.size === 0) {
      deferredToolGroups.push({
        id: parentId,
        summary: `插件「${bucket.pluginName}」：${bucket.description}（${totalCount} 个工具）`,
        tools: bucket.ungrouped,
      });
      continue;
    }

    const subGroupNames = [...bucket.subGroups.keys()];
    const parentCatalogSummary = `插件「${bucket.pluginName}」：${bucket.description}（子组：${subGroupNames.join(' / ')}，共 ${totalCount} 个工具；可传 "${parentId}/子组" 精准加载或 "${parentId}" 全量加载）`;

    if (bucket.ungrouped.length) {
      deferredToolGroups.push({
        id: parentId,
        summary: `插件「${bucket.pluginName}」默认工具（${bucket.ungrouped.length} 个）`,
        catalogId: parentId,
        catalogSummary: parentCatalogSummary,
        tools: bucket.ungrouped,
      });
    }
    for (const [subId, list] of bucket.subGroups.entries()) {
      const meta = bucket.groupMeta.get(subId);
      deferredToolGroups.push({
        id: `${parentId}/${subId}`,
        summary: meta
          ? `插件「${bucket.pluginName}」/${meta.label ?? subId}：${meta.description}`
          : `插件「${bucket.pluginName}」/${subId}（${list.length} 个工具）`,
        catalogId: parentId,
        catalogSummary: parentCatalogSummary,
        tools: list,
      });
    }
  }
  if (nativeDesktop) {
    deferredToolGroups.push({
      id: 'web',
      summary: '受控联网读取：抓取外部 HTTPS 文档/网页并净化为纯净文本（防 SSRF）',
      tools: [WEB_FETCH_TOOL_SCHEMA],
    });
  }
  if (subagentRunner) {
    deferredToolGroups.push({
      id: 'subagent',
      summary: '只读调研子代理：在独立上下文中执行源码/资料调研并仅返回精炼结论',
      tools: [SUBAGENT_TOOL_SCHEMA],
    });
  }
  if (externalMcp?.deferredGroups.length) {
    deferredToolGroups.push(...externalMcp.deferredGroups);
  }

  const eagerTools = [...unifiedCoreTools, ...eagerPluginTools];
  const hasAnyBridgeCapability =
    eagerTools.length > 0 || deferredToolGroups.length > 0 || extensionToolNames.size > 0;

  const pluginBridge = hasAnyBridgeCapability
    ? {
        tools: eagerTools,
        isPluginTool: (name: string) =>
          (useUnifiedFiles && UNIFIED_FILE_TOOL_NAMES.has(name)) ||
          (nativeDesktop && name === 'web_fetch') ||
          (!!subagentRunner && name === 'run_subagent') ||
          !!externalMcp?.toolMap.has(name) ||
          PLUGIN_OPS_TOOL_NAMES.has(name) ||
          extensionToolNames.has(name) ||
          compiledPlugins.pluginTools.has(name),
        executeTool: async (call: AssistantToolCall, signal: AbortSignal) => {
          signal.throwIfAborted();
          if (workspace.workspace?.id !== expected.id || workspace.workspace.path !== expected.path)
            throw new Error('工作区已切换');
          const parsedArgs: unknown = JSON.parse(call.function.arguments || '{}');
          if (!parsedArgs || typeof parsedArgs !== 'object' || Array.isArray(parsedArgs))
            throw new Error('插件工具参数必须为对象');
          const args = parsedArgs as Record<string, unknown>;
          if (useUnifiedFiles && UNIFIED_FILE_TOOL_NAMES.has(call.function.name)) {
            return executeCodingHarnessTool(call, args, {
              workspaceId: expected.id,
              runId,
              signal,
              nativeCodeEnabled,
              includeShell,
              managedDocs,
            });
          }
          if (nativeDesktop && call.function.name === 'web_fetch') {
            return { kind: 'result' as const, data: await executeWebFetchTool(args) };
          }
          if (subagentRunner && call.function.name === 'run_subagent') {
            if (typeof args.task !== 'string' || !args.task.trim()) {
              throw new Error('run_subagent 缺少有效的 task 参数');
            }
            const scopePath = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : undefined;
            return { kind: 'result' as const, data: await subagentRunner(args.task.trim(), scopePath, signal) };
          }
          const mcpTarget = externalMcp?.toolMap.get(call.function.name);
          if (mcpTarget) {
            return {
              kind: 'result' as const,
              data: await invokeExternalMcpTool({
                workspaceId: expected.id,
                server: mcpTarget.server,
                tool: mcpTarget.tool,
                args,
              }),
            };
          }
          if (assistantExtension && extensionToolNames.has(call.function.name)) {
            const extResult = await assistantExtension.executeTool(call.function.name, args, {
              workspaceId: expected.id,
              workspacePath: expected.path,
              runId,
              activeDocumentId: workspace.active?.id,
              supportsImageAttachments,
              signal,
            });
            if (extResult) return extResult;
          }
          if (call.function.name === 'inspect_plugins') {
            if (Object.keys(args).length) throw new Error('inspect_plugins 不接受参数');
            return {
              kind: 'result' as const,
              data: {
                plugins: describeInstalledPluginsForAssistant(
                  workspace.installedPlugins,
                  workspace.pluginRuntime,
                  workspaceReadOnly,
                ),
              },
            };
          }
          if (call.function.name === 'inspect_plugin_logs') {
            if (Object.keys(args).some(key => key !== 'pluginId' && key !== 'limit'))
              throw new Error('inspect_plugin_logs 参数无效');
            const pluginId = typeof args.pluginId === 'string' ? args.pluginId.trim() : '';
            if (!pluginId) throw new Error('inspect_plugin_logs 缺少有效的 pluginId');
            let limit = 20;
            if (args.limit !== undefined) {
              if (typeof args.limit !== 'number' || !Number.isInteger(args.limit) || args.limit < 1 || args.limit > 50)
                throw new Error('inspect_plugin_logs 的 limit 必须为 1 至 50 的整数');
              limit = args.limit;
            }
            const installation = workspace.installedPlugins.find(item => item.manifest.id === pluginId);
            const runtimeState = workspace.pluginRuntime.find(item => item.id === pluginId);
            if (!installation && !runtimeState) throw new Error('未找到指定已安装插件');
            const logs = (runtimeState?.logs ?? []).slice(-limit);
            return {
              kind: 'result' as const,
              data: {
                pluginId,
                pluginName: installation?.manifest.name ?? runtimeState?.name ?? pluginId,
                enabled: installation?.enabled ?? false,
                authorized: installation?.authorized ?? false,
                status: runtimeState?.status ?? 'idle',
                logCount: logs.length,
                untrustedPluginData: wrapUntrustedPluginData(pluginId, 'runtime:logs', {
                  status: runtimeState?.status ?? 'idle',
                  message: runtimeState?.message ?? '',
                  logs,
                }),
              },
            };
          }
          if (call.function.name === 'open_plugin_view') {
            if (typeof args.pluginId !== 'string' || typeof args.viewId !== 'string' || Object.keys(args).length !== 2)
              throw new Error('open_plugin_view 参数无效');
            workspace.openPluginView(args.pluginId, args.viewId);
            return { kind: 'result' as const, data: { opened: true, pluginId: args.pluginId, viewId: args.viewId } };
          }
          const compiled = compiledPlugins.pluginTools.get(call.function.name);
          if (!compiled) throw new Error('插件工具不可用或未授权');
          const installation = workspace.installedPlugins.find(item => item.manifest.id === compiled.pluginId);
          if (!installation || !canPluginToolExecute(installation, compiled.tool, workspaceReadOnly))
            throw new Error('当前工作区权限或策略不允许执行此插件工具');
          if (compiled.tool.effect === 'read') {
            const raw = await workspace.invokePluginAssistantTool(compiled.pluginId, compiled.tool.name, args);
            return {
              kind: 'result' as const,
              data: {
                untrustedPluginData: wrapUntrustedPluginData(compiled.pluginId, `tool:${compiled.tool.name}`, raw),
              },
            };
          }
          return {
            kind: 'proposal' as const,
            proposal: createPluginToolProposal({
              workspaceId: expected.id,
              runId,
              compiled,
              rawArgs: args,
            }),
          };
        },
      }
    : undefined;

  return { assistantExtension, pluginBridge, deferredToolGroups };
}
