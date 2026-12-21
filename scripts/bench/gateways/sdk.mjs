// SPDX-License-Identifier: Apache-2.0
// Invoked by the opt-in Rust client_sdk_matrix. Neither the SDKs nor their
// temporary dependencies are included in the desktop application.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { once } from 'node:events';

const require = createRequire(new URL('../../../artifacts/adr5-sdk/package.json', import.meta.url));
const { OpenAI } = require('openai');
const { Anthropic } = require('@anthropic-ai/sdk');
const [gateway, port] = process.argv.slice(2).map(Number);
assert.ok([gateway, port].every(p => Number.isInteger(p) && p > 1023 && p <= 65535));
const baseURL = 'http://127.0.0.1:' + gateway;
const config = { apiKey: 'synthetic', maxRetries: 0, timeout: 5000 };
const ai = new OpenAI({ ...config, baseURL: baseURL + '/v1' });
const anthropic = new Anthropic({ ...config, baseURL });
const model = 'coding';
const messages = [{ role: 'user', content: 'public test' }];
const usage = { input_tokens: 10, output_tokens: 5 };
const text = { type: 'text', text: 'OK' };
const messageUsage = { ...usage, input_tokens: 2, cache_creation_input_tokens: 3, cache_read_input_tokens: 5 };
const message = { id: 'msg-test', type: 'message', model: 'test', role: 'assistant', content: [text], stop_reason: 'end_turn', usage: messageUsage };
const response = { id: 'resp-test', object: 'response', model: 'test', status: 'completed',
  output: [{ type: 'message', role: 'assistant', content: [{ ...text, type: 'output_text' }] }], usage };
const chat = { id: 'chat-test', object: 'chat.completion', model: 'test', created: 0,
  choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'OK' } }],
  usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } };
const server = createServer(async (req, res) => {
  assert.equal(req.headers.authorization, undefined);
  assert.equal(req.headers['x-api-key'], undefined);
  let raw = '';
  for await (const data of req) raw += data;
  const input = JSON.parse(raw);
  assert.equal(input.model, 'test');
  const route = req.url;
  const output = { '/a/chat/completions': chat, '/b/responses': response, '/c/messages': message }[route];
  assert.ok(output);
  if (output === response) {
    assert.equal(input.store, false);
    assert.equal(input.input, 'public test');
  } else assert.deepEqual(input.messages, messages);
  if (!input.stream) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(output));
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const event = data => res.write('event: ' + data.type + '\ndata: ' + JSON.stringify(data) + '\n\n');
  if (output === chat) {
    const chunk = { ...chat, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: 'OK' }, finish_reason: 'stop' }] };
    res.write('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n');
  } else if (output === response) {
    event({ type: 'response.output_text.delta', delta: 'OK', sequence_number: 1 });
    event({ type: 'response.completed', response, sequence_number: 2 });
  } else {
    event({ type: 'message_start', message: { ...message, content: [], usage: { ...messageUsage, output_tokens: 1 } } });
    event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } });
    event({ type: 'content_block_stop', index: 0 });
    event({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } });
    event({ type: 'message_stop' });
  }
  res.end();
});
server.listen(port, '127.0.0.1');
await once(server, 'listening');
try {
  assert.deepEqual((await ai.models.list()).data.map(item => item.id), [model]);
  // Any upstream attempt here would also violate the Rust call count.
  await assert.rejects(ai.responses.create({ model, input: 'public test', store: true }),
    e => e.status === 400 && e.code === 'storage_denied');
  await assert.rejects(anthropic.messages.create({ model, messages, max_tokens: 128,
    tools: [{ type: 'web_search_20250305', name: 'web_search' }] }),
    e => e.status === 400);
  for (const [name, request, content, delta] of [
    ['chat', stream => ai.chat.completions.create({ model, messages, stream }), r => r.choices[0].message.content, e => e.choices[0].delta.content],
    ['responses', stream => ai.responses.create({ model, input: 'public test', stream }), r => r.output_text, e => e.delta],
    ['messages', stream => anthropic.messages.create({ model, messages, max_tokens: 128, stream }), r => r.content[0].text, e => e.delta?.text],
  ]) {
    const result = await request(false);
    assert.equal(result.model, model);
    assert.equal(content(result), 'OK');
    let aggregate = '', alias;
    for await (const event of await request(true)) {
      alias ??= event.model || event.response?.model || event.message?.model;
      aggregate += delta(event) || '';
    }
    assert.equal(alias, model);
    assert.equal(aggregate, 'OK');
    console.log(name, 'json and stream verified');
  }
} finally {
  server.close();
}
