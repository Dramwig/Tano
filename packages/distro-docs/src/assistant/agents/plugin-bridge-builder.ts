import type { AssistantRequest, AssistantToolCall } from '@tano.page/protocol';
import type { AssistantDeferredToolGroup } from '../engine';
import { memoryRegistry } from '../context/memory';
import {
  buildUnifiedCoreTools,
  executeCodingHarnessTool,
  UNIFIED_FILE_TOOL_NAMES,
  type ManagedDocumentBridge,
} from './coding-harness';
import { invokeExternalMcpTool, type CompiledMcpBridge } from './mcp-client';
import {
  executeWebFetchTool,
  WEB_FETCH_TOOL_SCHEMA,
} from './web-fetch';
import {
  canPluginToolExecute,
  compilePluginAssistantTools,
  createPluginToolProposal,
  describeInstalledPluginsForAssistant,
  wrapUntrustedPluginData,
} from '../../plugins/runtime/assistant-bridge';
import {
  resolveAssistantExtension,
  resolveWorkbenchUiTreeHost,
  type useWorkbenchRuntime,
} from '@tano.page/workbench/runtime';
import { isFeatureEnabled } from '@tano.page/workbench/features';
import { kernelToolGroup } from '../../kernel/assistant-tools';
import type { WorkbenchAgentHarness } from '@tano.page/workbench/kernel/bridge';
import {
  buildUiTreeAssistantTools,
  executeUiTreeAssistantTool,
  UI_TREE_TOOL_NAMES,
} from '@tano.page/workbench/ui-tree';
import {
  buildSettingsAssistantTools,
  executeSettingsAssistantTool,
  resolveWorkbenchSettingsService,
  SETTINGS_TOOL_NAMES,
} from '@tano.page/workbench/settings/registry';
import {
  resolveTrustedAssistantTools,
  type TrustedAssistantToolsProvider,
} from '@tano.page/workbench/shell/contributions/assistant-tools';
import type { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';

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
  supportsImageAttachments?: boolean;
  /** Hard read-only sandbox (used by /plan & /grill-me): strips edit/write/shell and mutating plugin tools. */
  readOnlySandbox?: boolean;
  eagerMemoryTools?: boolean;
  eagerUiTree?: boolean;
  kernelHarness?: WorkbenchAgentHarness;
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
    supportsImageAttachments,
    readOnlySandbox,
    eagerMemoryTools,
    eagerUiTree,
    kernelHarness,
  } = options;

  const workspaceReadOnly = !!workspace.workspace?.readOnly || !!readOnlySandbox;
  const nativeDesktop =
    !inline &&
    !background &&
    runtime.native &&
    !runtime.mobile &&
    runtime.adapter?.mode === 'desktop';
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

  const deferredToolGroups: AssistantDeferredToolGroup[] = [];
  if (extensionTools.length) {
    deferredToolGroups.push({
      id: 'malleable',
      summary: '工作台可塑与插件工坊：调整个人界面微调层（Overlay），或创建/试运行 Plugin Forge 插件草稿',
      tools: extensionTools,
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
  const uiTreeHost =
    !inline && !background && isFeatureEnabled('workbenchUiTree')
      ? resolveWorkbenchUiTreeHost()
      : undefined;
  const eagerUiTreeTools: NonNullable<AssistantRequest['tools']> = [];
  const kernel = !inline && !background ? runtime.kernel : undefined;
  const kernelTools = kernel && kernelToolGroup(kernel, kernelHarness, workspaceReadOnly);
  const kernelToolNames = new Set(kernelTools?.group.tools.map(tool => tool.function.name));
  if (kernelTools) deferredToolGroups.push(kernelTools.group);
  if (uiTreeHost) {
    const uiTools = buildUiTreeAssistantTools({
      includeCapture: !!supportsImageAttachments && uiTreeHost.capabilities().supportsVisualFallback,
    });
    if (eagerUiTree) {
      eagerUiTreeTools.push(...uiTools);
    } else {
      deferredToolGroups.push({
        id: 'workbench_ui',
        summary:
          '语义化工作台树（AUTP v0.1）：查看窗口/分屏/标签/侧边栏/弹窗语义树，操控界面布局，观测全局或指定节点的主题/CSS/对比度与排版样式，并截取任意可见节点画面',
        tools: uiTools,
      });
    }
  }
  const settingsService =
    !inline && !background && isFeatureEnabled('settingsRegistry')
      ? resolveWorkbenchSettingsService()
      : undefined;
  if (settingsService) {
    deferredToolGroups.push({
      id: 'workbench_settings',
      summary: '工作台设置：搜索当前生效的配置项，或在审批后修改工作台与模块设置',
      tools: buildSettingsAssistantTools(),
    });
  }
  const trustedModuleToolMap = new Map<string, TrustedAssistantToolsProvider>();
  const trustedToolsRegistry = !inline && !background ? resolveTrustedAssistantTools() : undefined;
  if (trustedToolsRegistry) {
    for (const provider of trustedToolsRegistry.list()) {
      const moduleTools = provider.listTools({ workspaceReadOnly, inline, background });
      if (!moduleTools.length) continue;
      deferredToolGroups.push({
        id: provider.id,
        summary: provider.summary,
        tools: moduleTools,
      });
      for (const tool of moduleTools) {
        trustedModuleToolMap.set(tool.function.name, provider);
      }
    }
  }
  if (nativeDesktop) {
    deferredToolGroups.push({
      id: 'web',
      summary: '受控联网读取：抓取外部 HTTPS 文档/网页并净化为纯净文本（防 SSRF）',
      tools: [WEB_FETCH_TOOL_SCHEMA],
    });
  }
  const eagerMemoryList: NonNullable<AssistantRequest['tools']> = [];
  if (!inline && !background) {
    const activeMem = memoryRegistry.active();
    const memoryTools: NonNullable<AssistantRequest['tools']> = [
      {
        type: 'function',
        function: {
          name: 'memory_recall',
          description: '从当前可插拔长期记忆引擎检索相关历史记忆与用户偏好。',
          parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
              query: { type: 'string', description: '检索查询词' },
              scene: { type: 'string', description: '可选：场景/主题名' },
              limit: { type: 'integer', description: '最多返回条数（默认 8）' },
            },
            required: ['query'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'memory_store',
          description: '向当前长期记忆引擎写入一条新记忆（可选指定 tier、scene、tags 或关联 evidenceMemoryIds）。',
          parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
              content: { type: 'string', description: '精炼记忆正文' },
              tier: { type: 'string', description: '可选：记忆层级或分类（如 note / fact / L1 / L2 / L3，取决于当前记忆引擎）' },
              scene: { type: 'string', description: '可选：所属场景/模块名' },
              tags: { type: 'array', items: { type: 'string' }, description: '可选：标签列表' },
              evidenceMemoryIds: { type: 'array', items: { type: 'string' }, description: '可选：支撑此结论的下层或关联记忆 ID 列表' },
            },
            required: ['content'],
          },
        },
      },
      ...(activeMem.trace
        ? [
            {
              type: 'function' as const,
              function: {
                name: 'memory_trace',
                description: '沿 evidenceRefs 回查某条记忆的底层证据链（仅在当前记忆引擎支持溯源时可用）。',
                parameters: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    memoryId: { type: 'string', description: '要溯源的记忆 ID' },
                  },
                  required: ['memoryId'],
                },
              },
            },
          ]
        : []),
      {
        type: 'function',
        function: {
          name: 'memory_forget',
          description: '移除过时或错误的长期记忆记录。',
          parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
              memoryId: { type: 'string', description: '要移除的记忆 ID' },
            },
            required: ['memoryId'],
          },
        },
      },
    ];
    if (eagerMemoryTools) {
      eagerMemoryList.push(...memoryTools);
    } else {
      deferredToolGroups.push({
        id: 'memory',
        summary: `长期记忆（当前可插拔引擎：${activeMem.name}）：检索、写入${activeMem.trace ? '、溯源回查' : ''}与遗忘跨会话长期记忆`,
        tools: memoryTools,
      });
    }
  }
  if (externalMcp?.deferredGroups.length) {
    deferredToolGroups.push(...externalMcp.deferredGroups);
  }

  const eagerTools = [...unifiedCoreTools, ...eagerUiTreeTools, ...eagerPluginTools, ...eagerMemoryList];
  const hasAnyBridgeCapability =
    eagerTools.length > 0 || deferredToolGroups.length > 0 || extensionToolNames.size > 0;

  const pluginBridge = hasAnyBridgeCapability
    ? {
        tools: eagerTools,
        isPluginTool: (name: string) =>
          (useUnifiedFiles && UNIFIED_FILE_TOOL_NAMES.has(name)) ||
          (!!uiTreeHost && UI_TREE_TOOL_NAMES.has(name)) ||
          (!!settingsService && SETTINGS_TOOL_NAMES.has(name)) ||
          trustedModuleToolMap.has(name) ||
          kernelToolNames.has(name) ||
          (nativeDesktop && name === 'web_fetch') ||
          (!inline && !background && ['memory_recall', 'memory_store', 'memory_trace', 'memory_forget'].includes(name)) ||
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
          const toolName = call.function.name;
          const mcpTarget = externalMcp?.toolMap.get(toolName);
          const trustedProvider = trustedModuleToolMap.get(toolName);
          const compiledPluginTool = compiledPlugins.pluginTools.get(toolName);
          const gateMeta =
            kernelTools && kernelToolNames.has(toolName)
              ? { providerId: 'kernel', namespace: 'tano.kernel' }
              : useUnifiedFiles && UNIFIED_FILE_TOOL_NAMES.has(toolName)
                ? { providerId: 'workspace', namespace: 'tano.workspace' }
                : uiTreeHost && UI_TREE_TOOL_NAMES.has(toolName)
                  ? { providerId: 'ui-tree', namespace: 'tano.ui-tree' }
                  : nativeDesktop && toolName === 'web_fetch'
                    ? { providerId: 'web-fetch', namespace: 'tano.assistant' }
                    : !inline && !background && ['memory_recall', 'memory_store', 'memory_trace', 'memory_forget'].includes(toolName)
                      ? { providerId: 'memory', namespace: 'tano.assistant.memory' }
                      : mcpTarget
                        ? { providerId: `mcp:${mcpTarget.server}`, namespace: 'tano.mcp' }
                        : assistantExtension && extensionToolNames.has(toolName)
                          ? { providerId: 'malleable', namespace: 'tano.workbench.malleable' }
                          : settingsService && SETTINGS_TOOL_NAMES.has(toolName)
                            ? { providerId: 'settings', namespace: 'tano.settings' }
                            : trustedProvider
                              ? { providerId: trustedProvider.id, namespace: trustedProvider.namespace }
                              : PLUGIN_OPS_TOOL_NAMES.has(toolName)
                                ? { providerId: 'plugin_ops', namespace: 'tano.plugins' }
                                : compiledPluginTool
                                  ? { providerId: compiledPluginTool.pluginId, namespace: `plugin:${compiledPluginTool.pluginId}` }
                                  : { providerId: 'plugins', namespace: 'tano.plugins' };
          const denyReason = await resolveTrustedAssistantTools()?.checkBeforeExecute({
            toolName,
            providerId: gateMeta.providerId,
            namespace: gateMeta.namespace,
            workspaceId: expected.id,
            readOnly: workspaceReadOnly,
            args,
          });
          signal.throwIfAborted();
          if (denyReason) {
            return {
              kind: 'result' as const,
              data: { ok: false, denied: true, reason: denyReason },
            };
          }
          if (kernelTools && kernelToolNames.has(call.function.name)) {
            return { kind: 'result' as const, data: await kernelTools.execute(call.function.name, args, signal) };
          }
          if (useUnifiedFiles && UNIFIED_FILE_TOOL_NAMES.has(call.function.name)) {
            if (
              readOnlySandbox &&
              ['edit', 'write', 'shell'].includes(call.function.name)
            ) {
              throw new Error('当前处于只读模式（Plan / Grill-Me），禁止修改文件或执行终端命令');
            }
            return executeCodingHarnessTool(call, args, {
              workspaceId: expected.id,
              runId,
              signal,
              nativeCodeEnabled,
              includeShell,
              managedDocs,
            });
          }
          if (uiTreeHost && UI_TREE_TOOL_NAMES.has(call.function.name)) {
            return executeUiTreeAssistantTool({
              host: uiTreeHost,
              toolName: call.function.name,
              args,
              workspaceId: expected.id,
              runId,
              readOnly: workspaceReadOnly,
            });
          }
          if (nativeDesktop && call.function.name === 'web_fetch') {
            return { kind: 'result' as const, data: await executeWebFetchTool(args) };
          }
          if (!inline && !background && call.function.name === 'memory_recall') {
            const query = typeof args.query === 'string' ? args.query : '';
            const scene = typeof args.scene === 'string' ? args.scene : undefined;
            const limit = typeof args.limit === 'number' ? args.limit : undefined;
            return {
              kind: 'result' as const,
              data: await memoryRegistry.active().recall({ workspaceId: expected.id, query, scene, limit }),
            };
          }
          if (!inline && !background && call.function.name === 'memory_store') {
            if (typeof args.content !== 'string' || !args.content.trim()) throw new Error('memory_store 缺少 content');
            const tier = typeof args.tier === 'string' && args.tier.trim() ? args.tier.trim() : undefined;
            const evidenceRefs = Array.isArray(args.evidenceMemoryIds)
              ? (args.evidenceMemoryIds as unknown[])
                  .filter((id): id is string => typeof id === 'string' && !!id.trim())
                  .map(memoryId => ({ memoryId }))
              : [{ sessionId: expected.id, messageId: runId }];
            return {
              kind: 'result' as const,
              data: await memoryRegistry.active().store({
                workspaceId: expected.id,
                ...(tier ? { tier } : {}),
                content: args.content,
                ...(typeof args.scene === 'string' ? { scene: args.scene } : {}),
                ...(Array.isArray(args.tags) ? { tags: args.tags.filter((t): t is string => typeof t === 'string') } : {}),
                evidenceRefs,
              }),
            };
          }
          if (!inline && !background && call.function.name === 'memory_trace') {
            if (typeof args.memoryId !== 'string' || !args.memoryId.trim()) throw new Error('memory_trace 缺少 memoryId');
            const active = memoryRegistry.active();
            if (!active.trace) throw new Error(`当前记忆引擎「${active.name}」不支持证据链溯源`);
            return {
              kind: 'result' as const,
              data: await active.trace(expected.id, args.memoryId.trim()),
            };
          }
          if (!inline && !background && call.function.name === 'memory_forget') {
            if (typeof args.memoryId !== 'string' || !args.memoryId.trim()) throw new Error('memory_forget 缺少 memoryId');
            return {
              kind: 'result' as const,
              data: await memoryRegistry.active().forget(expected.id, args.memoryId.trim()),
            };
          }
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
          if (settingsService && SETTINGS_TOOL_NAMES.has(call.function.name)) {
            return await executeSettingsAssistantTool(settingsService, call.function.name, args, {
              workspaceId: expected.id,
              runId,
              readOnly: workspaceReadOnly,
            });
          }
          if (trustedProvider) {
            const execCtx = {
              workspaceId: expected.id,
              runId,
              readOnly: workspaceReadOnly,
              signal,
            };
            return await trustedProvider.executeTool(call.function.name, args, execCtx);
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
