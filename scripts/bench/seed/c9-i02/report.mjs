// SPDX-License-Identifier: Apache-2.0
// Generates interactive HTML report (results.html) and Markdown summary (README.md) for C9-I02.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { evidence } from './protocol.mjs';

const summary = JSON.parse(readFileSync(join(evidence, 'summary.json'), 'utf8'));
const registration = JSON.parse(readFileSync(join(evidence, 'registration.json'), 'utf8'));
const samples = readFileSync(join(evidence, 'samples.jsonl'), 'utf8')
  .trim().split('\n').filter(Boolean).map(l => JSON.parse(l));

const arms = registration.locked.arms;
const fmtPct = x => (x * 100).toFixed(1) + '%';
const fmtPP = x => (x >= 0 ? '+' : '') + (x * 100).toFixed(2) + ' pp';
const fmtP = p => p < 0.0001 ? p.toExponential(2) : p.toFixed(5);

function buildMarkdown() {
  const lines = [
    '# C9-I02 · 双轨平行软件层自举对照实验（路线 1 内生静态自检 vs 路线 2 动态沙箱试跑）',
    '',
    `> 模型：\`${registration.locked.model}\`（\`${registration.locked.endpoint}\`）｜总槽位：\`${summary.slots}\`（60 题 × 5 臂，两独立批次各 30 题）｜实际响应：\`${summary.distinctResponses}\`｜违规：\`${summary.violations}\``,
    '',
    '## 一、核心判定',
    '',
    `- **路线 1 主比较（\`v3-r1 vs v1\`，零宿主改动）**：\`${summary.verdicts.route1PrimaryPass ? 'PASS（两批均达标）' : '未达预登记双批门槛'}\`｜连续两代：\`${summary.verdicts.route1ConsecutivePass ? 'PASS' : '未达标'}\``,
    `- **路线 2 主比较（\`v3-r2 vs v1\`，含 \`kernel.modules.probe\`）**：\`${summary.verdicts.route2PrimaryPass ? 'PASS（两批均达标）' : '未达预登记双批门槛'}\`｜连续两代：\`${summary.verdicts.route2ConsecutivePass ? 'PASS' : '未达标'}\``,
    '',
    '## 二、五臂总览（60 道全新未见留出题）',
    '',
    '| 臂 | 路线 | 版本 | 批次一 /30 | 批次二 /30 | 合计 /60 | 通过率 | 持久化 /20 | 编排 /20 | 恢复 /20 | 本地静态拦截 | 动态试跑 | 输入 Token | 输出 Token | 中位耗时(s) |',
    '|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
  ];

  for (const arm of arms) {
    const k = arm.key;
    const all = summary.arms[k];
    const b1 = summary.batches[0].arms[k];
    const b2 = summary.batches[1].arms[k];
    const cp = summary.categories.persistence[k];
    const co = summary.categories.orchestration[k];
    const cr = summary.categories.recovery[k];
    lines.push(
      `| \`${k}\` | ${arm.route} | \`${arm.label}\` | ${b1.passed} | ${b2.passed} | **${all.passed}** | **${fmtPct(all.rate)}** | ${cp.passed} | ${co.passed} | ${cr.passed} | ${all.localStageInterceptions} | ${all.probeCalls} | ${all.knownInput.toLocaleString()} | ${all.knownOutput.toLocaleString()} | ${(all.medianMs / 1000).toFixed(1)} |`
    );
  }

  lines.push(
    '',
    '## 三、预登记精确 McNemar 配对检验（门槛：两批各 ≥ +20 pp 且单侧 p ≤ 0.01667）',
    '',
    '| 比较 | 批次 | 胜 | 负 | 平 | 差值 | p 值 | 达标 |',
    '|---|---|---:|---:|---:|---:|---:|---|',
  );

  for (const b of summary.batches) {
    for (const [label, obj] of [
      ['路线1 主比较 `v3-r1 vs v1`', b.route1.primary],
      ['路线1 一代 `v2-r1 vs v1`', b.route1.first],
      ['路线1 二代 `v3-r1 vs v2-r1`', b.route1.second],
      ['路线2 主比较 `v3-r2 vs v1`', b.route2.primary],
      ['路线2 一代 `v2-r2 vs v1`', b.route2.first],
      ['路线2 二代 `v3-r2 vs v2-r2`', b.route2.second],
      ['跨路线双侧 `v3-r2 vs v3-r1`', b.crossRoute.v3r2_vs_v3r1],
      ['跨路线双侧 `v2-r2 vs v2-r1`', b.crossRoute.v2r2_vs_v2r1],
    ]) {
      lines.push(`| ${label} | 批次 ${b.batch} | ${obj.wins} | ${obj.losses} | ${obj.ties} | ${fmtPP(obj.delta)} | ${fmtP(obj.p)} | ${obj.threshold === undefined ? '探索性双侧' : (obj.threshold ? 'PASS' : '未达标')} |`);
    }
  }

  lines.push(
    '',
    '### 合并 60 题配对汇总',
    '',
    '| 比较 | 胜 | 负 | 平 | 差值 | p 值 |',
    '|---|---:|---:|---:|---:|---:|',
  );
  for (const [label, obj] of [
    ['路线1 `v3-r1 vs v1`（单侧）', summary.pooled.route1.primary],
    ['路线1 `v2-r1 vs v1`（单侧）', summary.pooled.route1.first],
    ['路线1 `v3-r1 vs v2-r1`（单侧）', summary.pooled.route1.second],
    ['路线2 `v3-r2 vs v1`（单侧）', summary.pooled.route2.primary],
    ['路线2 `v2-r2 vs v1`（单侧）', summary.pooled.route2.first],
    ['路线2 `v3-r2 vs v2-r2`（单侧）', summary.pooled.route2.second],
    ['跨路线 `v3-r2 vs v3-r1`（双侧）', summary.pooled.crossRoute.v3r2_vs_v3r1],
    ['跨路线 `v2-r2 vs v2-r1`（双侧）', summary.pooled.crossRoute.v2r2_vs_v2r1],
  ]) {
    lines.push(`| ${label} | ${obj.wins} | ${obj.losses} | ${obj.ties} | ${fmtPP(obj.delta)} | ${fmtP(obj.p)} |`);
  }

  lines.push(
    '',
    '## 四、复现与独立审计',
    '',
    '- 独立 Python 核验：`python -I scripts/bench/seed/c9-i02/audit.py docs/architecture/workbench/evidence/seed/c9-i02`',
    '- 交互式逐题报告：[results.html](results.html)',
    '- 原始链日志：[events.jsonl](events.jsonl)、[samples.jsonl](samples.jsonl)、[registration.json](registration.json)',
    '',
  );
  return lines.join('\n');
}

function buildHtml() {
  const byTask = new Map();
  for (const s of samples) {
    if (!byTask.has(s.id)) byTask.set(s.id, { id: s.id, batch: s.batch, category: s.category, arms: {} });
    byTask.get(s.id).arms[s.arm] = {
      outcome: s.outcome,
      reqs: s.requests,
      inTok: s.input,
      outTok: s.output,
      ms: s.elapsedMs,
      stageP: s.stageProposed ?? 0,
      stageH: s.telemetry?.stageCalls ?? 0,
      probes: s.telemetry?.probeCalls ?? 0,
      pFails: s.telemetry?.probeFailures ?? 0,
    };
  }
  const data = { summary, arms, tasks: [...byTask.values()] };
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>C9-I02 双轨自举对照实验报告</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; margin: 24px; color: #18181b; background: #fafafa; }
  h1, h2 { margin-top: 24px; }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; margin: 16px 0; }
  .card { background: #fff; border: 1px solid #e4e4e7; border-radius: 8px; padding: 14px; }
  .card .k { font-size: 12px; color: #71717a; }
  .card .v { font-size: 24px; font-weight: 700; margin-top: 4px; }
  .card .s { font-size: 12px; color: #52525b; margin-top: 4px; }
  table { width: 100%; border-collapse: collapse; background: #fff; font-size: 13px; margin: 12px 0; }
  th, td { border: 1px solid #e4e4e7; padding: 6px 8px; text-align: left; }
  th { background: #f4f4f5; }
  .pass { background: #dcfce7; color: #166534; font-weight: 600; }
  .fail { background: #fee2e2; color: #991b1b; }
  .controls { display: flex; gap: 12px; margin: 12px 0; flex-wrap: wrap; }
  select { padding: 6px 10px; border-radius: 6px; border: 1px solid #d4d4d8; background: #fff; }
</style>
</head>
<body>
<h1>C9-I02 双轨自举对照实验报告（路线 1 vs 路线 2）</h1>
<p>模型：<code>${registration.locked.model}</code>｜总样本：${summary.slots}（60 题 × 5 臂）｜违规：${summary.violations}</p>
<div class="cards" id="cards"></div>
<h2>逐题五臂矩阵</h2>
<div class="controls">
  <label>批次：<select id="fBatch"><option value="all">全部</option><option value="1">批次 1</option><option value="2">批次 2</option></select></label>
  <label>类别：<select id="fCat"><option value="all">全部</option><option value="persistence">persistence</option><option value="orchestration">orchestration</option><option value="recovery">recovery</option></select></label>
  <label>筛选：<select id="fDiff"><option value="all">全部 60 题</option><option value="r1win">v3-r1 胜 v1</option><option value="r2win">v3-r2 胜 v1</option><option value="r2v1">v3-r2 与 v3-r1 分歧</option></select></label>
</div>
<table id="matrix"></table>
<script>
const DATA = ${JSON.stringify(data)};
const cards = document.getElementById('cards');
for (const arm of DATA.arms) {
  const s = DATA.summary.arms[arm.key];
  const div = document.createElement('div');
  div.className = 'card';
  div.innerHTML = '<div class="k">' + arm.key + ' (' + arm.route + ' · ' + arm.label + ')</div>' +
    '<div class="v">' + s.passed + '/' + s.n + ' (' + (s.rate * 100).toFixed(1) + '%)</div>' +
    '<div class="s">静态拦截 ' + s.localStageInterceptions + ' · 试跑 ' + s.probeCalls + ' · 中位 ' + (s.medianMs / 1000).toFixed(1) + 's</div>';
  cards.appendChild(div);
}
function render() {
  const fb = document.getElementById('fBatch').value;
  const fc = document.getElementById('fCat').value;
  const fd = document.getElementById('fDiff').value;
  const rows = DATA.tasks.filter(t => {
    if (fb !== 'all' && String(t.batch) !== fb) return false;
    if (fc !== 'all' && t.category !== fc) return false;
    const p1 = t.arms['v1']?.outcome === 'pass';
    const pr1 = t.arms['v3-r1']?.outcome === 'pass';
    const pr2 = t.arms['v3-r2']?.outcome === 'pass';
    if (fd === 'r1win' && !(pr1 && !p1)) return false;
    if (fd === 'r2win' && !(pr2 && !p1)) return false;
    if (fd === 'r2v1' && pr1 === pr2) return false;
    return true;
  });
  const tbl = document.getElementById('matrix');
  let html = '<thead><tr><th>#</th><th>批次</th><th>类别</th><th>题目摘要</th>';
  for (const a of DATA.arms) html += '<th>' + a.key + '</th>';
  html += '</tr></thead><tbody>';
  rows.forEach((t, i) => {
    html += '<tr><td>' + (i + 1) + '</td><td>B' + t.batch + '</td><td>' + t.category + '</td><td><code>' + t.id.slice(0, 10) + '</code></td>';
    for (const a of DATA.arms) {
      const c = t.arms[a.key];
      const ok = c.outcome === 'pass';
      const meta = a.route === 'route2' ? ('P:' + c.probes + ' S:' + c.stageH) : ('I:' + Math.max(0, c.stageP - c.stageH) + ' S:' + c.stageH);
      html += '<td class="' + (ok ? 'pass' : 'fail') + '">' + c.outcome + ' <small>(' + meta + ', ' + (c.ms / 1000).toFixed(0) + 's)</small></td>';
    }
    html += '</tr>';
  });
  html += '</tbody>';
  tbl.innerHTML = html;
}
for (const id of ['fBatch', 'fCat', 'fDiff']) document.getElementById(id).addEventListener('change', render);
render();
</script>
</body>
</html>`;
}

writeFileSync(join(evidence, 'README.md'), buildMarkdown());
writeFileSync(join(evidence, 'results.html'), buildHtml());
console.log('Generated README.md and results.html in', evidence);
