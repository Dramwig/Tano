// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { limits } from '../paired.mjs';

export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export const model = 'deepseek-flash';
export const endpoint = 'https://api.deepseek.com/v1/chat/completions';
export const params = { temperature:0, top_p:1, thinking:{type:'disabled'}, stream:false };
export const guidance = [
  '本轮在独立评测宿主生成独立应用，验收仅允许暂存，不可安装、回滚或切换。按用户目标直接完成应用，不要只提方案。',
  '使用 kernel_stage({pkg:{manifest,worker,ui}})，新模块无需 checkout。manifest 含 id、version:"1.0.0"、abi:1、origin:"user"、domain:"sandboxed"、requires 数组，省略 provides 和 surfaces。',
  'requires 仅三项，每项 optional:true。workbench.views 的 config 为 {"views":[{"id":"main","label":"应用"}]}，workbench.autp 的 config 为 {}，app.data 无 config。',
  'worker 是沙箱 JavaScript 字符串。用 kernel.capability("app.data") 的 await read() 读取 {content,hash}（初始均为 null），await writeIfMatch(JSON字符串,原hash) 条件写入后检查 ok。启动时只读。不得预设测试输入。',
  '用 kernel.capability("workbench.autp") 的 await publish(节点数组)，每节点 {id,kind:"button"或"text",label:字符串,actions:["press"]或[]}，id 是题给的局部名。kernel.events.on("autp.ready",...) 初始化并发布；kernel.events.on("autp.action",...) 接收 {requestId,nodeId,action,args}，输入在 args.value。处理并重新发布后 await 同一能力的 finish(requestId,true)。',
  '同时用 kernel.ui.post(纯JSON对象) 更新可见视图，kernel.ui.onMessage 接收视图消息。初始化、语义动作及视图消息共用同一异步串行队列。每步写入成功后重新发布。',
  'ui 对象含 html、css、source 三个字符串。source 用 kernelView.onState 渲染、kernelView.postMessage 发送。每个按钮和断言元素有 data-autp="局部名"，按钮点击立即读取对应可见输入框 data-autp-input="按钮局部名" 的值。消息不得含 undefined。可见文本和语义 label 均须精确匹配题意。',
  '以本轮限制为准。预检失败可修正后重新暂存完整包。暂存成功立即纯文本结束，绝对不要 kernel_install。',
].join('\n');

export async function connect() {
  assert.ok(!process.env.DEBUG && !process.env.PWDEBUG && !process.env.NODE_DEBUG);
  const key = parseEnv(readFileSync(new URL('../../local-dev/.env.local',import.meta.url),'utf8')).TANO_DEEPSEEK_KEY;
  assert.ok(key);
  const entry = fileURLToPath(new URL('./wire.mjs',import.meta.url));
  const built = await build({configFile:false,envFile:false,logLevel:'error',
    define:{'process.env.NODE_ENV':'"production"'},
    build:{write:false,lib:{entry,formats:['es']}}});
  const assets = [built].flat().flatMap(b=>b.output);
  assert.equal(assets.length,1);
  const code = assets[0].code;
  const {encodeRequest, decoder} = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
  return {digest:sha(code), async complete(request, stop, calls, record) {
    stop.throwIfAborted();
    assert.ok(calls.length < limits.requests && request.maxOutputTokens <= 8192);
    const body = JSON.stringify({...JSON.parse(encodeRequest({model,protocol:'openai'},request)), ...params});
    const consumed = calls.reduce((n,c)=>n+c.input+c.output,0);
    assert.ok(Buffer.byteLength(body)+consumed+request.maxOutputTokens <= limits.tokens);
    const row = {index:calls.length, started:Date.now(), request:sha(body), max:request.maxOutputTokens};
    calls.push(row);
    record('intent', row);
    try {
      const res = await fetch(endpoint,{method:'POST',redirect:'error',body,signal:stop,
        headers:{'Content-Type':'application/json',authorization:'Bearer '+key}});
      row.http = res.status;
      if (!res.ok) { await res.body?.cancel(); throw Error(); }
      const raw = await res.text();
      const data = JSON.parse(raw);
      row.sameModel = data.model === model;
      row.served = typeof data.model === 'string' ? sha(data.model) : null;
      row.fingerprint = data.system_fingerprint ? sha(data.system_fingerprint) : null;
      row.response = data.id ? sha(data.id) : null;
      row.body = sha(raw);
      const {prompt_tokens:input,completion_tokens:output,prompt_cache_hit_tokens:cached} = data.usage ?? {};
      if (![input, output].every(n=>Number.isSafeInteger(n) && n>=0)) throw Error();
      Object.assign(row,{input,output,...(Number.isSafeInteger(cached) && {cached})});
      if (!row.sameModel || !row.response) throw Error();
      if (input+output+consumed > limits.tokens || output>row.max || data.choices?.[0]?.finish_reason === 'length') {
        row.limit = true;
        throw Error();
      }
      const reader = decoder('openai',new Set(request.tools.map(t=>t.name)),row.max);
      reader.feed(raw,false);
      const parsed = await reader.finish();
      assert.equal(parsed.responseDigest,row.response);
      row.tools = parsed.toolCalls.map(t=>t.name);
      row.decoded = true;
      return parsed;
    } finally {
      row.finished = Date.now();
      record('response',row);
    }
  }};
}
