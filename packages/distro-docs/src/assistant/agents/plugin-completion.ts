// SPDX-License-Identifier: Apache-2.0
import {
  pluginRecord, validateAgainstPluginJsonSchema,
  type AssistantTransport, type AssistantWireMessage, type PluginAiCompleteRequest,
  type PluginAiCompleteResult, type PluginAiStructuredRequest, type PluginAiStructuredResult,
} from '@tano.page/protocol';
import { AssistantStream } from '../engine';

function extractJsonText(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) return fenced[1]!.trim();
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

/** Host-managed inference for tano.ai.complete / tano.ai.structured. Credentials never enter the sandbox. */
export async function runPluginAiCompletion(options: {
  transport: AssistantTransport;
  connectionId: string;
  model: string;
  request: PluginAiCompleteRequest | PluginAiStructuredRequest;
  structured: boolean;
  signal: AbortSignal;
}): Promise<PluginAiCompleteResult | PluginAiStructuredResult> {
  const { transport, connectionId, model, request, structured, signal } = options;
  const messages: AssistantWireMessage[] = [];
  const systemParts: string[] = [];
  if (request.system) systemParts.push(request.system);
  if (structured) {
    const schema = (request as PluginAiStructuredRequest).schema;
    systemParts.push(
      `你必须只返回一个合法的 JSON 对象（不要输出额外解释或 Markdown 围栏），且严格满足以下 JSON Schema：\n${JSON.stringify(schema)}`,
    );
  }
  if (systemParts.length) {
    messages.push({ role: 'system', content: systemParts.join('\n\n') });
  }
  messages.push({ role: 'user', content: request.prompt });

  const stream = new AssistantStream(() => {});
  await transport.request(
    connectionId,
    { model, messages },
    signal,
    bytes => {
      signal.throwIfAborted();
      stream.push(bytes);
    },
  );
  signal.throwIfAborted();
  stream.finish();
  const rawText = stream.content.trim();
  if (!rawText) throw new Error('模型未返回推理结果');
  const usage = stream.usage.input || stream.usage.output ? { ...stream.usage } : undefined;
  if (!structured) {
    return {
      text: rawText,
      model,
      ...(usage ? { usage } : {}),
    };
  }
  const schema = (request as PluginAiStructuredRequest).schema;
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJsonText(rawText));
  } catch {
    throw new Error('模型未返回合法的结构化 JSON 输出');
  }
  if (!pluginRecord(parsed)) {
    throw new Error('结构化输出顶层必须为 JSON 对象');
  }
  validateAgainstPluginJsonSchema(parsed, schema);
  return {
    data: parsed,
    rawText,
    model,
    ...(usage ? { usage } : {}),
  };
}
