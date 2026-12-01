import { nativeInvoke as invoke } from '../../platform/native-bridge';
import type {
  AssistantRequest,
  AssistantSkillRegistry,
  AssistantToolCall,
  AssistantTransport,
} from '@tano/protocol';
import { wrapUntrustedPluginData } from '../../plugins/runtime/assistant-bridge';
import { runAssistant } from '../engine';
import {
  buildUnifiedCoreTools,
  executeCodingHarnessTool,
  type ManagedDocumentBridge,
} from './coding-harness';

export const SUBAGENT_TOOL_SCHEMA: NonNullable<AssistantRequest['tools']>[number] = {
  type: 'function',
  function: {
    name: 'run_subagent',
    description:
      '派生一个独立上下文窗口的只读调研子代理（最多 8 轮，仅允许 find / grep / read / read_skill / web_fetch，严禁写入、严禁 shell、严禁递归派生）。适合并行调研多个源码模块或资料后只返回精炼结论，保持主对话上下文干净。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        task: { type: 'string', description: '清晰具体的只读调研任务描述与期望返回格式' },
        path: { type: 'string', description: '可选：建议子代理优先聚焦的工作区相对子目录' },
      },
      required: ['task'],
    },
  },
};

export const WEB_FETCH_TOOL_SCHEMA: NonNullable<AssistantRequest['tools']>[number] = {
  type: 'function',
  function: {
    name: 'web_fetch',
    description:
      '受控只读抓取外部 HTTPS 网页或接口文档（自动防 SSRF 内网拦截并将 HTML 净化为纯净文本，单次最多 24 KB）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        url: { type: 'string', description: '要抓取的 HTTPS 网址（或本机 localhost 调试地址）' },
        maxChars: { type: 'integer', description: '可选：最大返回字符数（默认 24000，最大 48000）' },
      },
      required: ['url'],
    },
  },
};

export async function executeWebFetchTool(
  args: Record<string, unknown>,
  invokeNative?: (command: string, payload: Record<string, unknown>) => Promise<unknown>,
) {
  if (typeof args.url !== 'string' || !args.url.trim()) {
    throw new Error('web_fetch 缺少有效的 url 参数');
  }
  const callNative =
    invokeNative ?? ((cmd: string, payload: Record<string, unknown>) => invoke<unknown>(cmd, payload));
  const raw = await callNative('assistant_web_fetch', {
    url: args.url.trim(),
    ...(typeof args.maxChars === 'number' ? { maxChars: args.maxChars } : {}),
  });
  return {
    untrustedPluginData: wrapUntrustedPluginData('web', 'fetch', raw),
  };
}

export async function executeReadOnlySubagent(options: {
  task: string;
  scopePath?: string;
  transport: AssistantTransport;
  connectionId: string;
  model: string;
  workspaceId: string;
  runId: string;
  nativeCodeEnabled: boolean;
  managedDocs?: ManagedDocumentBridge;
  skills?: AssistantSkillRegistry;
  signal: AbortSignal;
  invokeNative?: (command: string, payload: Record<string, unknown>) => Promise<unknown>;
}): Promise<{ task: string; summary: string; usage: { input: number; output: number } }> {
  const readOnlyCore = buildUnifiedCoreTools({ includeShell: false, readOnly: true });
  const subTools: NonNullable<AssistantRequest['tools']> = [
    ...readOnlyCore,
    ...(options.nativeCodeEnabled ? [WEB_FETCH_TOOL_SCHEMA] : []),
  ];
  const allowedNames = new Set(subTools.map(t => t.function.name));

  let answer = '';
  const prompt = options.scopePath
    ? `【只读调研任务】请聚焦在目录 \`${options.scopePath}\` 下完成以下调研，仅返回简洁、结构化的事实结论与关键文件路径/行号：\n\n${options.task}`
    : `【只读调研任务】请完成以下调研，仅返回简洁、结构化的事实结论与关键文件路径/行号：\n\n${options.task}`;

  const usage = await runAssistant({
    transport: options.transport,
    connectionId: options.connectionId,
    model: options.model,
    tools: true,
    mode: 'sidebar',
    maxRounds: 8,
    unifiedFiles: true,
    deferFileManage: false,
    deferStructures: false,
    workspaceId: options.workspaceId,
    runId: `${options.runId}:sub:${crypto.randomUUID().slice(0, 8)}`,
    sources: [],
    history: [],
    prompt,
    signal: options.signal,
    ...(options.skills ? { skills: { list: options.skills.list, read: options.skills.read } } : {}),
    pluginBridge: {
      tools: subTools,
      promptHints: [
        '你是一个独立上下文的只读调研子代理。你只能调用只读工具（find / grep / read / read_skill / web_fetch），不能修改文件、不能执行终端命令、不能派生新子代理。请高效检索并在有限轮次内输出精炼结论。',
      ],
      isPluginTool: name => allowedNames.has(name),
      executeTool: async (call: AssistantToolCall, signal: AbortSignal) => {
        signal.throwIfAborted();
        const parsed = JSON.parse(call.function.arguments || '{}') as Record<string, unknown>;
        if (call.function.name === 'web_fetch') {
          return { kind: 'result', data: await executeWebFetchTool(parsed, options.invokeNative) };
        }
        return executeCodingHarnessTool(call, parsed, {
          workspaceId: options.workspaceId,
          runId: options.runId,
          signal,
          nativeCodeEnabled: options.nativeCodeEnabled,
          includeShell: false,
          managedDocs: options.managedDocs,
          invokeNative: options.invokeNative,
        });
      },
    },
    delta: text => {
      answer += text;
    },
    proposal: () => {},
    progress: () => {},
  });

  return {
    task: options.task,
    summary: answer.trim(),
    usage,
  };
}
