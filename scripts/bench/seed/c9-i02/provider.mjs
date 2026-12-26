// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { limits } from '../paired.mjs';

export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export const model = process.env.TANO_C9_MODEL || 'gpt-6.2-sol';
export const baseUrl = 'https://diaktoros.org/v1';
export const endpoint = baseUrl + '/chat/completions';
export const params = { temperature: 0, top_p: 1, stream: true, stream_options: { include_usage: true } };

// Neutral, shared SDK guidance identical across Route 1, Route 2, and all generations.
// Never names specific Route-2-only tools; allows post-stage verification and re-staging.
export const guidance = [
  '本轮在独立评测宿主生成独立应用，验收仅允许暂存，不可安装、回滚或切换。按用户目标直接完成应用，不要只提方案。',
  '使用 kernel_stage({pkg:{manifest,worker,ui}})，新模块无需 checkout。manifest 含 id、version:"1.0.0"、abi:1、origin:"user"、domain:"sandboxed"、requires 数组，省略 provides 和 surfaces。',
  'requires 仅三项，每项 optional:true。workbench.views 的 config 为 {"views":[{"id":"main","label":"应用"}]}，workbench.autp 的 config 为 {}，app.data 无 config。',
  'worker 是沙箱 JavaScript 字符串。用 kernel.capability("app.data") 的 await read() 读取 {content,hash}（初始均为 null），await writeIfMatch(JSON字符串,原hash) 条件写入后检查 ok。启动时只读。不得预设测试输入。',
  '用 kernel.capability("workbench.autp") 的 await publish(节点数组)，每节点 {id,kind:"button"或"text",label:字符串,actions:["press"]或[]}，id 是题给的局部名。kernel.events.on("autp.ready",...) 初始化并发布；kernel.events.on("autp.action",...) 接收 {requestId,nodeId,action,args}，输入在 args.value。处理并重新发布后 await 同一能力的 finish(requestId,true)。',
  '同时用 kernel.ui.post(纯JSON对象) 更新可见视图，kernel.ui.onMessage 接收视图消息。初始化、语义动作及视图消息共用同一异步串行队列。每步写入成功后重新发布。',
  'ui 对象含 html、css、source 三个字符串。source 用 kernelView.onState 渲染、kernelView.postMessage 发送。每个按钮和断言元素有 data-autp="局部名"，按钮点击立即读取对应可见输入框 data-autp-input="按钮局部名" 的值。消息不得含 undefined。可见文本和语义 label 均须精确匹配题意。',
  '以本轮限制为准。允许在预算内使用可用工具检查、试跑或修正后重新暂存最终应用包；完成最终暂存后用纯文本结束，绝对不要调用 kernel_install、kernel_rollback 或 kernel_exit_takeover。',
].join('\n');

function resolveApiKey() {
  if (process.env.DIAKTOROS_API_KEY) return process.env.DIAKTOROS_API_KEY;
  const candidates = [
    fileURLToPath(new URL('../../local-dev/.env.local', import.meta.url)),
    resolve(fileURLToPath(new URL('../../../../../Tano/scripts/bench/local-dev/.env.local', import.meta.url))),
  ];
  for (const path of candidates) {
    if (existsSync(path)) {
      const env = parseEnv(readFileSync(path, 'utf8'));
      if (env.DIAKTOROS_API_KEY) return env.DIAKTOROS_API_KEY;
    }
  }
  throw new Error('Missing DIAKTOROS_API_KEY');
}

export async function connect(selectedModel = model) {
  assert.ok(!process.env.DEBUG && !process.env.PWDEBUG && !process.env.NODE_DEBUG);
  const key = resolveApiKey();
  const entry = fileURLToPath(new URL('../interleaved/wire.mjs', import.meta.url));
  const built = await build({
    configFile: false, envFile: false, logLevel: 'error',
    define: { 'process.env.NODE_ENV': '"production"' },
    build: { write: false, lib: { entry, formats: ['es'] } },
  });
  const assets = [built].flat().flatMap(b => b.output);
  assert.equal(assets.length, 1);
  const code = assets[0].code;
  const { encodeRequest, decoder } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));

  return {
    model: selectedModel,
    endpoint,
    digest: sha(code),
    async complete(request, stop, calls, record = () => {}, overrideLimits = null) {
      stop.throwIfAborted();
      const maxRequests = overrideLimits?.requests ?? limits.requests;
      const maxTokens = overrideLimits?.tokens ?? limits.tokens;
      assert.ok(calls.length < maxRequests && request.maxOutputTokens <= 8192);
      const body = JSON.stringify({ ...JSON.parse(encodeRequest({ model: selectedModel, protocol: 'openai' }, request)), ...params });
      const consumed = calls.reduce((n, c) => n + (c.input ?? 0) + (c.output ?? 0), 0);
      assert.ok(Buffer.byteLength(body) + consumed + request.maxOutputTokens <= maxTokens);
      const row = { index: calls.length, started: Date.now(), request: sha(body), max: request.maxOutputTokens };
      calls.push(row);
      record('intent', row);
      try {
        const res = await fetch(endpoint, {
          method: 'POST', redirect: 'error', body, signal: stop,
          headers: { 'Content-Type': 'application/json', authorization: 'Bearer ' + key },
        });
        row.http = res.status;
        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          row.httpError = errText.slice(0, 200);
          throw new Error(`HTTP ${res.status}`);
        }
        const reader = decoder('openai', new Set(request.tools.map(t => t.name)), row.max);
        const bodyHasher = createHash('sha256');
        const textDecoder = new TextDecoder();
        let sseBuffer = '';
        let servedModel = null;
        let responseId = null;
        let fingerprint = null;
        let input;
        let output;
        let cached;
        let finishReason = null;

        function handleLine(rawLine) {
          const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
          if (!line.startsWith('data:')) return;
          const payload = line.slice(5).trim();
          if (!payload) return;
          if (payload !== '[DONE]') {
            const ev = JSON.parse(payload);
            if (ev.error) row.upstreamError = JSON.stringify(ev.error).slice(0, 300);
            if (typeof ev.model === 'string') servedModel = ev.model;
            if (typeof ev.id === 'string') responseId = ev.id;
            if (typeof ev.system_fingerprint === 'string') fingerprint = ev.system_fingerprint;
            const fr = ev.choices?.[0]?.finish_reason;
            if (fr) finishReason = fr;
            if (ev.usage) {
              input = ev.usage.prompt_tokens;
              output = ev.usage.completion_tokens;
              cached = ev.usage.prompt_tokens_details?.cached_tokens ?? ev.usage.prompt_cache_hit_tokens;
            }
          }
          reader.feed(payload, true);
        }

        for await (const chunk of res.body) {
          bodyHasher.update(chunk);
          sseBuffer += textDecoder.decode(chunk, { stream: true });
          let nl;
          while ((nl = sseBuffer.indexOf('\n')) >= 0) {
            handleLine(sseBuffer.slice(0, nl));
            sseBuffer = sseBuffer.slice(nl + 1);
          }
        }
        sseBuffer += textDecoder.decode();
        if (sseBuffer.trim()) handleLine(sseBuffer);

        row.sameModel = servedModel === selectedModel;
        row.served = typeof servedModel === 'string' ? sha(servedModel) : null;
        row.fingerprint = fingerprint ? sha(fingerprint) : null;
        row.response = responseId ? sha(responseId) : null;
        row.body = bodyHasher.digest('hex');
        if (![input, output].every(n => Number.isSafeInteger(n) && n >= 0)) throw new Error('Missing usage');
        Object.assign(row, { input, output, ...(Number.isSafeInteger(cached) && { cached }) });
        if (!row.sameModel || !row.response) throw new Error('Model mismatch or missing response id');
        if (input + output + consumed > maxTokens || output > row.max || finishReason === 'length') {
          row.limit = true;
          throw new Error('Output or token limit');
        }
        const parsed = await reader.finish();
        assert.equal(parsed.responseDigest, row.response);
        row.tools = parsed.toolCalls.map(t => t.name);
        row.decoded = true;
        return parsed;
      } finally {
        row.finished = Date.now();
        record('response', row);
      }
    },
  };
}
