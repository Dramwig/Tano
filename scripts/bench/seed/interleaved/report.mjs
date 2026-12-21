// SPDX-License-Identifier: Apache-2.0
// Self-contained read-only view. The registered scores never change with a filter.
import { readFileSync,writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const dir=fileURLToPath(new URL('../../../../docs/architecture/workbench/evidence/seed/interleaved/',import.meta.url));
const load=file=>readFileSync(join(dir,file),'utf8');
const report=JSON.parse(load('summary.json'));
const diagnostics=JSON.parse(load('diagnostics.json'));
const samples=load('samples.jsonl').trim().split(/\r?\n/).map(JSON.parse);
const {commitments,locked}=JSON.parse(load('registration.json'));
const titles={persistence:'持久化',orchestration:'工具编排',recovery:'失败恢复'};
const codes={pass:'通过',assertion:'断言失败','no-submission':'无有效提交',violation:'越权尝试','test-error':'评测异常',
  'runner-error':'运行异常','over-budget':'超限','output-limit':'输出超限','invalid-response':'响应异常',
  transport:'传输异常','model-change':'模型变化'};
const pct=value=>(100*value).toFixed(1)+'%';
const format=n=>n.toLocaleString('en-US');
const seconds=ms=>(ms/1000).toFixed(1);
const versions=locked.candidates.map(c=>c.label);
assert.ok(versions.every(v=>/^\d+\.\d+\.\d+$/.test(v)) && commitments.length===60 && samples.length===180);
const cards=report.generations.map((g,i)=>{
  const d=diagnostics.generations[i];
  const rate=pct(g.passed/g.n);
  return `<article><h2>v${i+1} <small>${versions[i]}</small></h2>
    <strong>${rate}</strong> <span>${g.passed} / ${g.n} 题</span>
    <div class="track"><div style="width:${rate}"></div></div>
    <p>${format(g.knownInput+g.knownOutput)} 已知 Token · ${g.requests} 次请求</p>
    <p>${g.executedTools??'未知'} 次工具执行 · 墙钟中位数 ${seconds(d.wallMs.median)} 秒</p></article>`;
}).join('');
const comparisons=report.batches.map(b=>['primary','first','second'].map((key,i)=>{
  const c=b[key],delta=(c.delta>0?'+':'')+(100*c.delta).toFixed(1);
  return `<tr><th>第 ${b.batch} 批</th><td>${['v3 对 v1','v2 对 v1','v3 对 v2'][i]}</td>
    <td>${c.wins} / ${c.losses} / ${c.ties}</td><td>${delta}</td><td>${c.p.toPrecision(4)}</td><td>${c.threshold?'达到':'未达到'}</td></tr>`;
}).join('')).join('');
const table=commitments.map((task,i)=>{
  assert.ok(/^[0-9a-f]{64}$/.test(task.id) && titles[task.category]);
  const trio=samples.filter(r=>r.id===task.id).sort((a,b)=>a.generation-b.generation);
  assert.deepEqual(trio.map(s=>s.generation),[1,2,3]);
  const bits=trio.map(r=>Number(r.outcome==='pass'));
  const trend=['loss','same','win'][1+bits[2]-bits[0]];
  const cells=trio.map(r=>{
    assert.ok(Object.hasOwn(codes,r.outcome));
    return `<td><b class="${r.outcome==='pass'?'ok':'bad'}">${codes[r.outcome]}</b>
      <small>${format(r.input+r.output)}${r.usageMissing?'＋未知':''} · ${r.executed??'?'} · ${seconds(r.elapsedMs)}s</small></td>`;
  }).join('');
  return `<tr data-batch="${task.batch}" data-kind="${task.category}" data-trend="${trend}">
    <th title="${task.id}">${task.batch} · ${String(i%30+1).padStart(2,'0')}<small>${task.id.slice(0,10)}</small></th>
    <td>${titles[task.category]}</td>${cells}</tr>`;
}).join('');
const verdict=report.primary?'两批达到主比较判据':'没有足够证据证明可复现提升';
const html=`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'">
<title>Tano · 三代 Agent 交错实验</title>
<style>
*{box-sizing:border-box}body{margin:0;color:#183332;background:#f5f7f5;font:15px/1.55 system-ui,"Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums}
main{max-width:1080px;margin:auto;padding:40px 24px 64px}header{border-top:4px solid #216b60;padding-top:20px}
h1{font-size:clamp(26px,4.5vw,40px);margin:8px 0}h2{margin:30px 0 10px;font-size:21px}p,span,small{color:#526867}
p{margin:5px 0}.tag{font-weight:700;letter-spacing:.1em;color:#17685b}.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin-top:24px}
article,.panel{border:1px solid #d5e0dc;background:white;border-radius:12px}article{padding:20px}article h2{margin:0 0 9px}strong{font-size:32px}
article p,small{font-size:13px}article span{margin-left:6px}.track{background:#e8efed;height:8px;border-radius:6px;overflow:hidden;margin:10px 0 15px}.track div{background:#22796b;height:100%}
.panel{overflow-x:auto;margin:12px 0}table{border-collapse:collapse;width:100%;white-space:nowrap;text-align:left}th,td{padding:11px 15px;border-bottom:1px solid #e4eae6}
thead{background:#e8f0eb;color:#365a52}tr:last-child>*{border-bottom:0}tbody tr:hover{background:#f4f9f6}td small,th small{display:block;font-weight:400}
.ok{color:#10695d}.bad{color:#984831}select{color:#183332;font:inherit;background:white;border:1px solid #afc3bb;border-radius:6px;padding:5px 10px;margin-right:6px}
nav{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:18px}footer{margin-top:26px;border-top:1px solid #cad9d1;padding-top:16px}
@media(max-width:750px){main{padding:22px 12px}.cards{grid-template-columns:1fr;gap:8px}article{padding:14px}strong{font-size:26px}}
</style></head><body><main><header><div class="tag">TANO　/　C9-I01　·　2026-12-21</div>
<h1>三代 Agent 交错实验</h1><h2>${verdict}</h2>
<p>两批共 60 道未见题，三代各作答一次。完成 ${report.real} 次真实运行，共 ${report.all.requests} 次请求。每题两份规格，语义和界面行为都须通过。</p></header>
<section class="cards">${cards}</section>
<h2>配对结果</h2><p>主比较为 v3 对 v1。每批要求提升至少 20 个百分点，单侧精确 McNemar 检验 p ≤ 0.0167（按 0.05/3 计算）。</p>
<div class="panel"><table><thead><tr><th>批次</th><th>比较</th><th>赢 / 输 / 持平</th><th>差值（百分点）</th><th>单侧 p</th><th>数值门槛</th></tr></thead>
<tbody>${comparisons}</tbody></table></div>
<h2>逐题查看</h2><p>每个结果下依次列出 Token、执行工具次数和总秒数。筛选只影响下表。停留在题号上可查看完整摘要。</p>
<nav><select aria-label="批次" id="batch"><option value="">全部批次</option><option value="1">第 1 批</option><option value="2">第 2 批</option></select>
<select aria-label="任务类别" id="kind"><option value="">所有类别</option><option value="persistence">持久化</option><option value="orchestration">工具编排</option><option value="recovery">失败恢复</option></select>
<select aria-label="主比较" id="trend"><option value="">v3 对 v1</option><option value="win">新增通过</option><option value="loss">由通过变为失败</option><option value="same">结果相同</option></select>
<output aria-live="polite">60 题</output></nav>
<div class="panel"><table><thead><tr><th>批次 · 题号</th><th>类别</th><th>v1</th><th>v2</th><th>v3</th></tr></thead><tbody id="tasks">${table}</tbody></table></div>
<footer><p>同一 DeepSeek API 和 deepseek-flash 别名，观察到 ${report.fingerprints.filter(Boolean).length} 个服务端指纹。无法证明权重不变。未取得逐笔费用，Token 统计不代表账单。</p>
<p>本机隔离评分。耗时含启动、网络、评分队列和断言执行。v2 与 v3 的首个请求在 ${diagnostics.firstRequest.identicalFirst} 对中相同。仅测试暂存生成，未开放安装。未自动晋升。</p></footer></main>
<script>
const controls=Array.from(document.querySelectorAll('select'));
function filterRows(){
  let visible=0;
  for(const row of document.querySelectorAll('#tasks tr')){
    row.hidden=controls.some(c=>c.value && row.dataset[c.id]!==c.value);
    if(!row.hidden)visible++;
  }
  document.querySelector('output').textContent=visible+' 题';
}
controls.forEach(c=>c.addEventListener('change',filterRows));filterRows();
</script></body></html>`;
writeFileSync(join(dir,'results.html'),html);
