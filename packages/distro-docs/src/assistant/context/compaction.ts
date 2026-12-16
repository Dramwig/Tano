import { nativeInvoke as invoke } from '@tano.page/workbench/platform/native-bridge';
import type { AssistantMessage, AssistantSession, AssistantTransport } from '@tano.page/protocol';
import { AssistantStream } from '../engine';

export interface CodeRollbackResult {
  runId: string;
  restored: string[];
  removed: string[];
}

export async function rollbackCodeCheckpoint(
  workspaceId: string,
  runId: string,
  invokeNative?: (command: string, payload: Record<string, unknown>) => Promise<unknown>,
): Promise<CodeRollbackResult> {
  const callNative =
    invokeNative ?? ((cmd: string, payload: Record<string, unknown>) => invoke<unknown>(cmd, payload));
  return (await callNative('assistant_code_rollback', {
    workspaceId,
    runId,
  })) as CodeRollbackResult;
}

/**
 * Forks a session from a specific message ID (inclusive) into a brand-new independent session.
 */
export function buildForkedSession(
  source: AssistantSession,
  fromMessageId: string,
): AssistantSession {
  const idx = source.messages.findIndex(m => m.id === fromMessageId);
  if (idx < 0) throw new Error('未找到用于分叉的历史消息');
  const now = Date.now();
  const sliced: AssistantMessage[] = JSON.parse(JSON.stringify(source.messages.slice(0, idx + 1)));
  return {
    version: 1,
    id: crypto.randomUUID(),
    workspaceId: source.workspaceId,
    title: `${source.title} (分支)`.slice(0, 50),
    createdAt: now,
    updatedAt: now,
    revision: 0,
    messages: sliced,
    ...(source.connectionId ? { connectionId: source.connectionId } : {}),
    ...(source.model ? { model: source.model } : {}),
    ...(source.reasoningEffort ? { reasoningEffort: source.reasoningEffort } : {}),
  };
}

/**
 * Semantically compacts older conversation turns (keeping the last 2 turns = 4 messages intact)
 * using the currently active LLM connection.
 */
export async function compactSessionWithLlm(options: {
  session: AssistantSession;
  transport: AssistantTransport;
  connectionId: string;
  model: string;
  signal: AbortSignal;
  focus?: string;
}): Promise<{ compactedCount: number; summary: string }> {
  const msgs = options.session.messages;
  const keepTail = 4; // Last 2 user+assistant exchanges
  if (msgs.length <= keepTail + 1) {
    throw new Error('当前会话较短，暂不需要语义压缩');
  }
  const older = msgs.slice(0, msgs.length - keepTail);
  const recent = msgs.slice(msgs.length - keepTail);

  const transcript = older
    .map(m => `[${m.role === 'user' ? '用户' : '助手'}]\n${m.content.slice(0, 4000)}`)
    .join('\n\n---\n\n')
    .slice(0, 80_000);

  let summary = '';
  const stream = new AssistantStream(delta => {
    summary += delta;
  });

  const focus = options.focus?.trim();
  const systemPrompt = focus
    ? `你是对话上下文压缩助手。请将下方历史对话精炼为结构化工作记忆（包含：1. 核心目标；2. 已修改/涉及的关键文件路径与结论；3. 尚未完成的待办或约束），控制在 800 字以内，不要编造未发生的操作。\n\n用户指定的保留重点：${focus}`
    : '你是对话上下文压缩助手。请将下方历史对话精炼为结构化工作记忆（包含：1. 核心目标；2. 已修改/涉及的关键文件路径与结论；3. 尚未完成的待办或约束），控制在 800 字以内，不要编造未发生的操作。';

  await options.transport.request(
    options.connectionId,
    {
      model: options.model,
      messages: [
        {
          role: 'system',
          content: systemPrompt,
        },
        { role: 'user', content: transcript },
      ],
    },
    options.signal,
    bytes => {
      options.signal.throwIfAborted();
      stream.push(bytes);
    },
  );
  stream.finish();

  const cleanSummary = summary.trim();
  if (!cleanSummary) throw new Error('模型未返回压缩摘要');

  const now = Date.now();
  const summaryMessage: AssistantMessage = {
    id: crypto.randomUUID(),
    role: 'assistant',
    content: `**【会话上下文已压缩（原 ${older.length} 条历史消息）】**\n\n${cleanSummary}`,
    createdAt: now,
    state: 'completed',
    model: options.model,
    connectionId: options.connectionId,
  };

  options.session.messages = [summaryMessage, ...recent];
  options.session.updatedAt = now;

  return { compactedCount: older.length, summary: cleanSummary };
}
