// SPDX-License-Identifier: Apache-2.0
import { nativeFailure } from './desktop';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSeedModelClient, type SeedCompletionRequest, type SeedModelConfig } from './index';

const config: SeedModelConfig = { protocol: 'openai', model: 'demo', baseUrl: 'https://example.invalid/v1/' };
const anthropic: SeedModelConfig = { ...config, protocol: 'anthropic' };
const request: SeedCompletionRequest = {
  signal: new AbortController().signal, timeoutMs: 1000, maxOutputTokens: 50,
  messages: [{ role: 'system', text: '工具说明' }, { role: 'user', text: '读取源码' }],
  tools: [{ name: 'kernel_read_module_source', description: '读取', parameters: { type: 'object' } }],
};
const call = { id: 'a', name: 'kernel_read_module_source', args: { id: 'agent.suite' } };
const wire = { id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } };
const usage = { prompt_tokens: 20, completion_tokens: 12 };
const openai = {
  model: 'demo-01', usage, choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [wire] } }],
};
const message = {
  model: 'demo-02', role: 'assistant', content: [{ type: 'tool_use', id: call.id, name: call.name, input: call.args }],
  stop_reason: 'tool_use', usage: { input_tokens: 12, output_tokens: 12, cache_read_input_tokens: 8 },
};
const continued: SeedCompletionRequest = {
  ...request, messages: [...request.messages, { role: 'assistant', text: '', toolCalls: [call] },
    { role: 'tool', callId: 'a', text: '结果' }],
};
function sse(events: unknown[]) {
  const body = events.map(event => ': comment\r\ndata: ' + (event === '[DONE]' ? event : JSON.stringify(event)) + '\r\n\r\n').join('');
  const bytes = new TextEncoder().encode(body);
  return new Response(new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7));
      controller.close();
    },
  }));
}
function clientWith(response: Response, connection = config) {
  const client = createSeedModelClient();
  const send = vi.fn(async () => response);
  const revoke = vi.fn();
  client.authorizeDesktop(connection, { send, revoke });
  return { client, send, revoke, ...client.completion };
}

afterEach(() => vi.unstubAllGlobals());

describe('seed models.completion', () => {
  it.each([config, anthropic])('meters and rejects a tool on the final $protocol answer', async connection => {
    const raw = connection === config ? openai : message;
    const { complete, send } = clientWith(Response.json({ ...raw, id: 'private-id' }), connection);
    const error = await complete({ ...continued, tools: [] }).catch(e => e);
    expect(error).toMatchObject({ code: 'protocol', meter: {
      usage: { inputTokens: 20, outputTokens: 12 }, model: raw.model, responseDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
    } });
    expect(JSON.stringify(error)).not.toMatch(/private-id|agent\.suite|kernel_read_module_source/);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it.each([config, anthropic])('keeps only the meter on $protocol output truncation', async connection => {
    const raw = connection === config
      ? { ...openai, choices: [{ ...openai.choices[0], finish_reason: 'length' }] }
      : { ...message, stop_reason: 'max_tokens' };
    const { complete, send } = clientWith(Response.json({ ...raw, id: 'private-id' }), connection);
    const error = await complete(request).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'budget', meter: { responseDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
      usage: { inputTokens: 20, outputTokens: 12 } } });
    expect(JSON.stringify(error)).not.toMatch(/private-id|kernel_read_module_source|agent.suite/);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it.each([config, anthropic])('hashes the provider response ID without carrying raw identifiers over $protocol',async connection => {
    const id = 'opaque-reply-1';
    const raw = connection.protocol === 'openai' ? openai : message;
    const result = await clientWith(Response.json({ ...raw, id }),connection).complete(request);
    expect(result.responseDigest).toBe('1ae2852cee2be147d317ab45a390b079b4c94c636cb9c30c259af851e302c9b1');
    expect(JSON.stringify(result)).not.toContain(id);
    expect(result.toolCalls).toEqual([call]);
  });
  it('rejects inconsistent response identity across stream chunks',async () => {
    const body = sse([
      { id:'first',model:'demo-01',choices:[{delta:{content:'ok'},index:0,finish_reason:'stop'}] },
      { id:'second',choices:[],usage }, '[DONE]',
    ]);
    await expect(clientWith(body).complete({...request,onText:()=>{}})).rejects.toMatchObject({code:'protocol'});
  });
  it.each([config, anthropic])('sends only a session authorization and continues a tool round over $protocol', async connection => {
    const isChat = connection.protocol === 'openai';
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json(isChat ? openai : message));
    vi.stubGlobal('fetch', fetch);
    const client = createSeedModelClient();
    expect(client.enabled).toBe(false);
    await expect(client.completion.complete(request)).rejects.toMatchObject({ code: 'unavailable' });
    client.authorizeBrowser(connection, 'session-secret');
    expect(JSON.stringify(client)).not.toContain('session-secret');
    const result = await client.completion.complete(request);
    expect(result).toEqual({ model: isChat ? 'demo-01' : 'demo-02', toolCalls: [call], text: '',
      usage: { inputTokens: 20, outputTokens: 12 } });
    await client.completion.complete(continued);
    const [url, init] = fetch.mock.calls[1];
    expect(url).toBe('https://example.invalid/v1/' + (isChat ? 'chat/completions' : 'messages'));
    expect(init).toMatchObject({ method: 'POST', cache: 'no-store', redirect: 'error', credentials: 'omit' });
    const headers = new Headers(init.headers);
    expect(headers.get(isChat ? 'authorization' : 'x-api-key')).toBe(isChat ? 'Bearer session-secret' : 'session-secret');
    expect(init.body).not.toContain('session-secret');
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ model: 'demo', max_tokens: 50, stream: false });
    if (isChat) {
      expect(body.messages.slice(-2)).toEqual([
        { role: 'assistant', content: null, tool_calls: [wire] },
        { role: 'tool', tool_call_id: 'a', content: '结果' },
      ]);
      expect(body.tools[0].function.name).toBe(call.name);
    } else {
      expect(body.system).toBe('工具说明');
      expect(body.tools[0].input_schema).toEqual({ type: 'object' });
      expect(body.messages.slice(-2)).toEqual([
        { role: 'assistant', content: message.content },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: '结果', is_error: false }] },
      ]);
    }
    client.revoke();
    await expect(client.completion.complete(request)).rejects.toMatchObject({ code: 'unavailable' });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(createSeedModelClient().enabled).toBe(false);
  });

  it('never settles an early streamed meter when a later chunk is truncated', async () => {
    const { complete } = clientWith(sse([
      { model: 'demo', choices: [{ delta: { content: 'partial' } }], usage },
      { choices: [{ delta: {}, finish_reason: 'length' }] }, '[DONE]',
    ]));
    await expect(complete({ ...request, onText: vi.fn() })).rejects.toMatchObject({ code: 'protocol' });
  });

  it('assembles OpenAI streamed text and tool data, requiring terminal usage and DONE', async () => {
    const onText = vi.fn();
    const data = [
      { model: 'demo', choices: [{ delta: { role: 'assistant', content: '好' } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'a', function: { name: call.name, arguments: '{"id":' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"agent.suite"}' } }] }, finish_reason: 'tool_calls' }] },
      { choices: [], usage },
    ];
    const { complete, send } = clientWith(sse([...data, '[DONE]']));
    const result = await complete({ ...request, onText });
    expect(onText).toHaveBeenCalledWith('好');
    expect(result.toolCalls).toEqual([call]);
    expect(send).toHaveBeenCalledWith({ ...config, baseUrl: 'https://example.invalid/v1' },
      expect.stringContaining('"include_usage":true'), expect.any(AbortSignal));
    await expect(clientWith(sse([...data, '[DONE]'])).complete({ ...request, tools: [], onText: vi.fn() }))
      .rejects.toMatchObject({ code: 'protocol', meter: { model: 'demo', usage: { inputTokens: 20, outputTokens: 12 } } });
    for (const invalid of [data, [...data.slice(0, -1), '[DONE]']]) {
      await expect(clientWith(sse(invalid)).complete({ ...request, onText })).rejects.toMatchObject({ code: 'incomplete' });
    }
  });

  it('decodes Anthropic Messages text and fragmented tool input, with cached input usage', async () => {
    const onText = vi.fn();
    const stream = sse([
      { type: 'message_start', message: { ...message, content: [], stop_reason: null } },
      { type: 'ping' },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '收到' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'content_block_start', index: 1, content_block: { ...message.content[0], input: {} } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"id":' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '"agent.suite"}' } },
      { type: 'content_block_stop', index: 1 },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 11 } },
      { type: 'message_stop' },
    ]);
    await expect(clientWith(stream.clone(), anthropic).complete({ ...request, tools: [], onText: vi.fn() }))
      .rejects.toMatchObject({ code: 'protocol', meter: { model: 'demo-02', usage: { inputTokens: 20, outputTokens: 11 } } });
    expect(await clientWith(stream, anthropic).complete({ ...request, onText })).toEqual({
      text: '收到', toolCalls: [call], model: 'demo-02', usage: { inputTokens: 20, outputTokens: 11 },
    });
    expect(onText).toHaveBeenCalledWith('收到');
  });

  it.each(['timeout', 'revoked', 'cancelled'])('cancels a hanging transport on %s without returning late data', async code => {
    const client = createSeedModelClient();
    const revoke = vi.fn();
    let bound!: AbortSignal;
    client.authorizeDesktop(config, {
      send: (_config, _body, signal) => { bound = signal; return new Promise(() => {}); }, revoke,
    });
    const caller = new AbortController();
    const result = client.completion.complete({ ...request, signal: caller.signal, timeoutMs: 20 });
    if (code === 'revoked') client.revoke();
    if (code === 'cancelled') caller.abort(new Error('secret'));
    await expect(result).rejects.toMatchObject({ code });
    expect(bound.aborted).toBe(true);
    expect(revoke).toHaveBeenCalledTimes(code === 'revoked' ? 1 : 0);
  });

  it('replacing the connection revokes active response readers', async () => {
    const cancelled = vi.fn();
    const { client, complete, revoke } = clientWith(new Response(new ReadableStream({ cancel: cancelled })));
    const response = complete(request);
    await Promise.resolve();
    client.authorizeBrowser(anthropic, 'replacement');
    await expect(response).rejects.toMatchObject({ code: 'revoked' });
    expect(cancelled).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledOnce();
  });

  it('does not dispatch when cancelled, unauthorized, or over the configured request limits', async () => {
    const { send, complete } = clientWith(Response.json(openai));
    await expect(complete({ ...request, signal: AbortSignal.abort('secret') })).rejects.toMatchObject({ code: 'cancelled' });
    await expect(complete({ ...request, timeoutMs: NaN })).rejects.toMatchObject({ code: 'budget' });
    await expect(complete({ ...request, maxOutputTokens: 0 })).rejects.toMatchObject({ code: 'budget' });
    expect(send).not.toHaveBeenCalled();
    await expect(complete({ ...request, maxOutputTokens: 11 })).rejects.toMatchObject({
      code: 'budget', meter: { model: openai.model, usage: { inputTokens: 20, outputTokens: 12 } },
    });
  });

  it('rejects insecure and credential-bearing endpoints before sending', () => {
    for (const baseUrl of ['http://example.invalid', 'https://x:y@example.invalid', 'https://example.invalid/v1?key=secret', 'data:secret']) {
      expect(() => createSeedModelClient().authorizeBrowser({ ...config, baseUrl }, 'secret')).toThrow('models.completion: configuration');
    }
  });

  it('rejects undeclared tools, duplicate IDs and malformed arguments', async () => {
    for (const tool_calls of [[wire, wire], [{ ...wire, function: { name: 'other', arguments: '{}' } }],
      [{ ...wire, function: { name: call.name, arguments: '[]' } }]]) {
      const response = Response.json({ ...openai, choices: [{ finish_reason: 'tool_calls', message: { tool_calls } }] });
      await expect(clientWith(response).complete(request)).rejects.toMatchObject({ code: 'protocol' });
    }
  });

  it('allows only fixed native status codes and discards extra details', async () => {
    const { client, complete } = clientWith(new Response());
    for (const [raw, code] of [
      ['模型连接失败', 'connection'], ['上游响应中断', 'interrupted'],
      ['DeepSeek 回执无法核实，保留全额预留', 'meter-unverified'],
      ['本地 DeepSeek 预算不足、账本忙或未通过校验，未发送请求', 'budget'],
      ['模型连接失败 secret', 'transport'],
    ]) {
      client.authorizeDesktop(config, { send: async () => {
        const error = nativeFailure(raw);
        error.message += ' secret';
        throw error;
      }, revoke() {} });
      await expect(complete(request)).rejects.toMatchObject({ code, message: 'models.completion: ' + code });
    }
  });

  it('does not expose upstream bodies, malformed JSON or transport diagnostics', async () => {
    const { client, complete } = clientWith(new Response('secret'));
    await expect(complete(request)).rejects.toThrow(/^models.completion: protocol$/);
    await expect(clientWith(new Response('secret', { status: 401 })).complete(request))
      .rejects.toThrow(/^models.completion: authentication$/);
    client.authorizeDesktop(config, { send: async () => { throw new Error('secret'); }, revoke() {} });
    await expect(complete(request)).rejects.toThrow(/^models.completion: transport$/);
  });
});
