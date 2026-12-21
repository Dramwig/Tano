// SPDX-License-Identifier: Apache-2.0
import { ensure, type SeedModelConfig, type SeedCompletionRequest } from './contract';

export function normalizeConfig({ protocol, baseUrl, model }: SeedModelConfig): Readonly<SeedModelConfig> {
  ensure(protocol === 'openai' || protocol === 'anthropic', 'configuration');
  ensure(typeof model === 'string' && /^[^\s\x00-\x1f]{1,256}$/.test(model), 'configuration');
  ensure(typeof baseUrl === 'string' && URL.canParse(baseUrl), 'configuration');
  const url = new URL(baseUrl);
  ensure(!url.username && !url.password && !url.search && !url.hash && !/[?#]/.test(baseUrl), 'configuration');
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  ensure(url.protocol === 'https:' || (local && url.protocol === 'http:'), 'configuration');
  url.pathname = url.pathname.replace(/\/+$/, '') || '/v1';
  return Object.freeze({ protocol, baseUrl: url.href, model });
}

export function encodeRequest({ protocol, model }: SeedModelConfig, request: SeedCompletionRequest) {
  const { tools, messages, maxOutputTokens, onText } = request;
  ensure(Number.isSafeInteger(maxOutputTokens) && maxOutputTokens > 0 && maxOutputTokens <= 131072, 'budget');
  ensure(messages.length > 0 && messages.length <= 2048 && tools.length <= 128, 'budget');
  const allowed = new Set(tools.map(tool => tool.name));
  ensure(allowed.size === tools.length && [...allowed].every(name => /^[A-Za-z0-9_-]{1,64}$/.test(name)));
  const stream = Boolean(onText);
  const envelope = { model, max_tokens: maxOutputTokens, stream };
  if (protocol === 'openai') {
    return JSON.stringify({
      ...envelope,
      ...(stream && { stream_options: { include_usage: true } }),
      ...(tools.length && { tools: tools.map(({ name, description, parameters }) =>
        ({ type: 'function', function: { name, description, parameters } })) }),
      messages: messages.map(message => {
        if (message.role === 'tool') return { role: 'tool', tool_call_id: message.callId, content: message.text };
        if (message.role === 'assistant' && message.toolCalls?.length) {
          return {
            role: 'assistant', content: message.text || null,
            tool_calls: message.toolCalls.map(({ id, name, args }) =>
              ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } })),
          };
        }
        return { role: message.role, content: message.text };
      }),
    });
  }

  const system: string[] = [];
  const conversation: { role: 'assistant' | 'user'; content: unknown[] }[] = [];
  for (const message of messages) {
    if (message.role === 'system') {
      ensure(!conversation.length);
      system.push(message.text);
      continue;
    }
    if (message.role === 'tool') {
      const block = { type: 'tool_result', tool_use_id: message.callId, content: message.text, is_error: !!message.isError };
      const prior = conversation.at(-1);
      if (prior?.role === 'user') prior.content.push(block);
      else conversation.push({ role: 'user', content: [block] });
      continue;
    }
    const content: unknown[] = message.text ? [{ type: 'text', text: message.text }] : [];
    if (message.role === 'assistant') {
      for (const { id, name, args } of message.toolCalls ?? []) content.push({ type: 'tool_use', id, name, input: args });
    }
    conversation.push({ role: message.role, content });
  }
  return JSON.stringify({
    ...envelope,
    ...(system.length && { system: system.join('\n\n') }),
    ...(tools.length && { tools: tools.map(({ name, description, parameters }) =>
      ({ name, description, input_schema: parameters })) }),
    messages: conversation,
  });
}
