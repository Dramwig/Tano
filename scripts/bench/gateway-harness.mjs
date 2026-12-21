// SPDX-License-Identifier: Apache-2.0
// Explicit local test client. No CLI discovery, account configuration or upstream credentials.
import { request } from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export async function runGatewayToolRoundtrip(path, token, beforeToolResult, meter) {
  const config = JSON.parse(await readFile(path, 'utf8'));
  if (config.version !== 1 || !Number.isSafeInteger(config.port) || config.port < 1024 || config.port > 65535 ||
    typeof config.alias !== 'string' || !/^[a-zA-Z0-9_.-]{1,64}$/.test(config.alias) ||
    !/^tano-[a-f0-9]{64}$/.test(token ?? '')) throw new Error('缺少有效的客户端配置或本机密钥');
  const session = randomUUID();
  function complete(messages, tools, toolChoice) {
    const thinking = process.env.TANO_CLIENT_THINKING === 'disabled' ? { type: 'disabled' } : undefined;
    const stream = !tools && process.env.TANO_CLIENT_STREAM === 'yes';
    const options = stream ? {stream: true, stream_options: {include_usage: true}} : {};
    const body = Buffer.from(JSON.stringify({ model: config.alias, messages, tools, tool_choice: toolChoice, thinking, max_tokens: 512, ...options }));
    if (meter) {
      if (stream || body.length > 8192) throw new Error('超出本次计量范围');
      meter.reserve();
    }
    return new Promise((resolve, reject) => {
      const req = request({
        host: '127.0.0.1', port: config.port, path: '/v1/chat/completions', method: 'POST', agent: false,
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', 'x-tano-session': session, 'content-length': body.length },
      }, async response => {
        try {
          if (response.statusCode !== 200) throw new Error('网关拒绝请求 ' + response.statusCode);
          const chunks = [];
          let size = 0;
          for await (const chunk of response) {
            size += chunk.length;
            if (size > 1024 * 1024) throw new Error('响应超限');
            chunks.push(chunk);
            if (stream && process.env.TANO_CLIENT_CANCEL === 'yes') {
              const data = Buffer.concat(chunks).toString('utf8');
              if (data.includes('[DONE]')) throw new Error('流已结束，未测试到取消');
              const lines = data.split(/\r?\n/);
              // Wait for the end of a partial line rather than ignoring a terminal frame in it.
              if (lines.at(-1) !== '') continue;
              const frames = lines.filter(line => line.startsWith('data:')).map(line => JSON.parse(line.slice(5)));
              if (!frames.length) continue;
              if (lines.some(line => line.startsWith('event: error')) ||
                  frames.some(event => event.model !== config.alias || event.error || event.usage ||
                    event.choices?.length !== 1 || !event.choices[0].delta || event.choices[0].finish_reason != null)) {
                throw new Error('仅可在未结束的有效中间帧取消');
              }
              response.destroy();
              return resolve({ cancelled: true });
            }
          }
          const text = Buffer.concat(chunks).toString('utf8');
          if (!stream) {
            const result = JSON.parse(text);
            if (meter) {
              if (result.model !== config.alias) throw new Error('响应别名不匹配');
              meter.settle(result.usage);
            }
            return resolve(result.choices[0].message);
          }
          if (!response.headers['content-type']?.startsWith('text/event-stream')) throw new Error('缺少事件流');
          const events = text.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim());
          if (events.pop() !== '[DONE]') throw new Error('流未结束');
          const frames = events.map(line => JSON.parse(line));
          if (!frames.every(f => f.model === config.alias) || !frames.some(f => f.choices[0]?.finish_reason === 'stop') ||
              !frames.some(f => f.usage?.total_tokens > 0)) throw new Error('流式回执不完整');
          const content = frames.map(f => f.choices[0]?.delta?.content ?? '').join('');
          resolve({ role: 'assistant', content });
        } catch (error) { reject(error); }
      });
      req.setTimeout(90000, () => req.destroy(new Error('网关请求超时')));
      req.on('error', reject);
      req.end(body);
    });
  }
  const messages = [{ role: 'user', content: 'Call get_challenge exactly once. Reply only with the value returned by the tool.' }];
  const first = await complete(messages, [{ type: 'function', function: { name: 'get_challenge',
    description: 'Get a random proof of execution.', parameters: { type: 'object', properties: {}, additionalProperties: false } } }],
    { type: 'function', function: { name: 'get_challenge' } });
  const call = first?.tool_calls?.[0];
  if (first?.role !== 'assistant' || first.tool_calls.length !== 1 || call.function.name !== 'get_challenge' ||
    typeof call.id !== 'string' || JSON.stringify(JSON.parse(call.function.arguments)) !== '{}') throw new Error('工具调用不匹配');
  if (beforeToolResult) await beforeToolResult();
  const challenge = randomUUID();
  // Reuse the actual call, excluding provider-specific response metadata.
  if (call.type !== 'function') throw new Error('工具类型不匹配');
  const assistant = { role: first.role, content: first.content ?? null, tool_calls: [{
    id: call.id, type: call.type, function: { name: call.function.name, arguments: call.function.arguments },
  }] };
  const second = await complete([...messages, assistant, { role: 'tool', content: challenge, tool_call_id: call.id }]);
  if (second?.cancelled && process.env.TANO_CLIENT_CANCEL === 'yes') {
    return { alias: config.alias, requests: 2, cancelled: true, verified: false };
  }
  if (second?.role !== 'assistant' || second?.content?.trim() !== challenge) throw new Error('工具续轮验证失败');
  return { alias: config.alias, requests: 2, verified: true };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(await runGatewayToolRoundtrip(process.argv[2], process.env.TANO_GATEWAY_TOKEN)); }
  catch { console.error('网关工具续轮未通过，请检查配置、授权和模型工具支持。'); process.exitCode = 1; }
}
