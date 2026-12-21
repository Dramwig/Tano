// SPDX-License-Identifier: Apache-2.0
import { sha256HexBytes } from '../../kernel-host/factory/sandbox-loader';
import { ensure, MeteredRejection, OutputBudgetError, SeedModelError, type SeedCompletionResult, type SeedModelConfig, type SeedToolCall } from './contract';

type Fields = Record<string, unknown>;

function object(value: unknown): Fields {
  ensure(value && typeof value === 'object' && !Array.isArray(value));
  return value as Fields;
}

function count(value: unknown) {
  ensure(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
  return value;
}

function string(value: unknown) {
  ensure(typeof value === 'string');
  return value;
}

interface PartialCall {
  id: string;
  name: string;
  json: string;
  initial?: Fields;
}

/** Never dispatch a partial tool call, even on clean HTTP EOF. */
export function decoder(
  protocol: SeedModelConfig['protocol'], allowed: ReadonlySet<string>, limit: number, onText?: (delta: string) => void,
) {
  const result: SeedCompletionResult = { text: '', toolCalls: [], model: '', usage: { inputTokens: 0, outputTokens: 0 } };
  const calls = new Map<number, PartialCall>();
  let input: number | undefined;
  let output: number | undefined;
  let stop: unknown;
  let done = false;
  let current: number | undefined;
  let nextIndex = 0;
  let responseId: string | undefined;

  function observeId(value: unknown) {
    if (value == null) return;
    ensure(typeof value === 'string' && value.length > 0 && value.length <= 512);
    ensure(responseId === undefined || responseId === value);
    responseId = value;
  }

  function setModel(model: unknown) {
    ensure(!result.model || model === result.model);
    result.model = string(model);
  }

  function text(delta: unknown) {
    result.text += string(delta);
    if (delta) onText?.(string(delta));
  }

  function call(index: number, id: unknown, name: unknown, initial?: Fields) {
    ensure(calls.size < 128, 'budget');
    ensure(!calls.has(index));
    calls.set(index, { id: string(id), name: string(name), json: '', initial });
  }

  function openai(event: Fields, streaming: boolean) {
    observeId(event.id);
    if (event.model != null) setModel(event.model);
    if (event.usage != null) {
      const usage = object(event.usage);
      ensure(input === undefined);
      input = count(usage.prompt_tokens);
      output = count(usage.completion_tokens);
    }
    ensure(Array.isArray(event.choices) && event.choices.length <= 1);
    if (!event.choices.length) {
      ensure(streaming && stop && event.usage);
      return;
    }
    const choice = object(event.choices[0]);
    ensure(!stop && (choice.index == null || choice.index === 0));
    const message = object(streaming ? choice.delta : choice.message);
    ensure(!message.refusal && (message.role == null || message.role === 'assistant'));
    if (message.content != null) text(message.content);
    if (message.tool_calls != null) {
      ensure(Array.isArray(message.tool_calls));
      for (const [position, raw] of message.tool_calls.entries()) {
        const item = object(raw);
        ensure(item.type == null || item.type === 'function');
        const index = streaming ? count(item.index) : position;
        const fn = object(item.function);
        if (!calls.has(index)) call(index, item.id, fn.name);
        const partial = calls.get(index)!;
        ensure((item.id == null || item.id === partial.id) && (fn.name == null || fn.name === partial.name));
        if (fn.arguments != null) partial.json += string(fn.arguments);
      }
    }
    stop = choice.finish_reason;
    // A streamed counter before the terminal choice may still be cumulative.
    ensure(!streaming || event.usage == null || stop);
  }

  function startMessage(message: Fields) {
    ensure(!result.model && message.role === 'assistant');
    observeId(message.id);
    setModel(message.model);
    const usage = object(message.usage);
    input = count(usage.input_tokens) + count(usage.cache_creation_input_tokens ?? 0) + count(usage.cache_read_input_tokens ?? 0);
    ensure(Number.isSafeInteger(input));
  }

  function block(index: number, data: Fields) {
    if (data.type === 'text') text(data.text);
    else {
      ensure(data.type === 'tool_use');
      call(index, data.id, data.name, object(data.input));
    }
  }

  function anthropic(event: Fields, streaming: boolean) {
    if (!streaming) {
      startMessage(event);
      ensure(Array.isArray(event.content));
      event.content.forEach((data, i) => block(i, object(data)));
      output = count(object(event.usage).output_tokens);
      stop = event.stop_reason;
      return;
    }
    if (event.type === 'ping') return;
    if (event.type === 'message_start') return startMessage(object(event.message));
    ensure(result.model);
    if (event.type === 'message_stop') {
      ensure(stop && current === undefined);
      done = true;
      return;
    }
    ensure(!stop);
    switch (event.type) {
      case 'content_block_start':
        ensure(current === undefined && count(event.index) === nextIndex);
        current = nextIndex++;
        block(current, object(event.content_block));
        break;
      case 'content_block_delta': {
        ensure(current !== undefined && count(event.index) === current);
        const delta = object(event.delta);
        const tool = calls.get(current);
        if (tool) {
          ensure(delta.type === 'input_json_delta' && !Object.keys(tool.initial!).length);
          tool.json += string(delta.partial_json);
        } else {
          ensure(delta.type === 'text_delta');
          text(delta.text);
        }
        break;
      }
      case 'content_block_stop':
        ensure(count(event.index) === current);
        current = undefined;
        break;
      case 'message_delta':
        ensure(current === undefined);
        stop = object(event.delta).stop_reason;
        output = count(object(event.usage).output_tokens);
        break;
      default: throw new SeedModelError('protocol');
    }
  }

  return {
    feed(data: string, streaming: boolean) {
      ensure(!done);
      if (protocol === 'openai' && streaming && data === '[DONE]') {
        done = true;
        return;
      }
      const event = object(JSON.parse(data));
      ensure(!event.error, 'upstream');
      if (protocol === 'openai') openai(event, streaming);
      else anthropic(event, streaming);
      if (!streaming) done = true;
    },
    async finish() {
      ensure(done && result.model && stop && input !== undefined && output !== undefined, 'incomplete');
      result.usage = { inputTokens: input, outputTokens: output };
      if (responseId) result.responseDigest = await sha256HexBytes(new TextEncoder().encode(responseId));
      if (output > limit || stop === 'length' || stop === 'max_tokens') {
        const { usage, model, responseDigest } = result;
        throw new OutputBudgetError({ usage, model, responseDigest });
      }
      const expected = protocol === 'openai' ? (calls.size ? 'tool_calls' : 'stop') : (calls.size ? 'tool_use' : 'end_turn');
      ensure(stop === expected && (result.text || calls.size), 'incomplete');
      // Validate the entire batch before parsing arguments. Preserve only
      // the complete usage and response identity on an unadvertised call.
      if ([...calls.values()].some(call => !allowed.has(call.name))) {
        const { usage, model, responseDigest } = result;
        throw new MeteredRejection('protocol', { usage, model, responseDigest });
      }
      const ids = new Set<string>();
      for (const [index, partial] of [...calls].sort(([a], [b]) => a - b)) {
        const { id, name, json, initial } = partial;
        ensure(protocol !== 'openai' || index === ids.size);
        ensure(id && id.length <= 256 && !ids.has(id));
        ids.add(id);
        const args = object(json ? JSON.parse(json) : initial);
        const tool: SeedToolCall = { id, name, args };
        result.toolCalls.push(tool);
      }
      return result;
    },
  };
}
