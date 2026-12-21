// SPDX-License-Identifier: Apache-2.0
// Generates interactive HTML report (results.html) and Markdown summary (README.md) for C9-I03.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { evidence } from './protocol.mjs';

const summary = JSON.parse(readFileSync(join(evidence, 'summary.json'), 'utf8'));
const registration = JSON.parse(readFileSync(join(evidence, 'registration.json'), 'utf8'));
const samples = readFileSync(join(evidence, 'samples.jsonl'), 'utf8')
  .trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
const transferPath = join(evidence, 'transfer.json');
const transfer = existsSync(transferPath) ? JSON.parse(readFileSync(transferPath, 'utf8')) : null;

const arms = registration.locked.arms;
const fmtPct = x => (x * 100).toFixed(1) + '%';
const fmtPP = x => (x >= 0 ? '+' : '') + (x * 100).toFixed(2) + ' pp';
const fmtP = p => p < 0.0001 ? p.toExponential(2) : p.toFixed(5);

function buildMarkdown() {
  const lines = [
    '# C9-I03 · L1 静态契约门控 + L2 生产级 `kernel.modules.probe` 混合自举与跨模型迁移实验',
    '',
    `> 模型：\`${registration.locked.model}\`（\`${registration.locked.endpoint}\`）｜总槽位：\`${summary.slots}\`（90 题 × 4 臂，两独立批次各 45 题，180 份隐藏规格）｜实际响应：\`${summary.distinctResponses}\`｜违规：\`${summary.violations}\``,
    '',
    '## 一、核心判定',
    '',
    `- **混合路线主比较（\`v3-hybrid vs v1\`）**：\`${summary.verdicts.hybridPrimaryPass ? 'PASS（两批均达标）' : '未达预登记双批门槛'}\`｜连续两代：\`${summary.verdicts.hybridConsecutivePass ? 'PASS' : '未达标'}\``,
    `- **C9-I02 对照臂复现（\`v3-r2 vs v1\`）**：\`${summary.verdicts.controlV3R2Pass ? 'PASS（两批均达标）' : '未达预登记双批门槛'}\``,
    '',
    '## 二、四臂总览（90 道全新未见留出题）',
    '',
    '| 臂 | 路线 | 版本 | 批次一 /45 | 批次二 /45 | 合计 /90 | 通过率 | 持久化 /30 | 编排 /30 | 恢复 /30 | 本地拦截 | 动态试跑 | 单题通过输入 Token | 越预算率 | 中位耗时(s) |',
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
      `| \`${k}\` | ${arm.route} | \`${arm.label}\` | ${b1.passed} | ${b2.passed} | **${all.passed}** | **${fmtPct(all.rate)}** | ${cp.passed} | ${co.passed} | ${cr.passed} | ${all.localStageInterceptions} | ${all.probeCalls} | ${all.inputTokensPerPass?.toLocaleString() ?? 'N/A'} | ${fmtPct(all.overBudgetRate)} | ${(all.medianMs / 1000).toFixed(1)} |`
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
      ['混合主比较 `v3-hybrid vs v1`', b.hybrid.primary],
      ['混合一代 `v2-hybrid vs v1`', b.hybrid.first],
      ['混合二代 `v3-hybrid vs v2-hybrid`', b.hybrid.second],
      ['对照复现 `v3-r2 vs v1`', b.control.v3r2_vs_v1],
      ['对照双侧 `v3-hybrid vs v3-r2`', b.control.v3hyb_vs_v3r2],
      ['对照双侧 `v2-hybrid vs v3-r2`', b.control.v2hyb_vs_v3r2],
    ]) {
      lines.push(`| ${label} | 批次 ${b.batch} | ${obj.wins} | ${obj.losses} | ${obj.ties} | ${fmtPP(obj.delta)} | ${fmtP(obj.p)} | ${obj.threshold === undefined ? '探索性双侧' : (obj.threshold ? 'PASS' : '未达标')} |`);
    }
  }

  lines.push(
    '',
    '### 合并 90 题配对汇总',
    '',
    '| 比较 | 胜 | 负 | 平 | 差值 | p 值 |',
    '|---|---:|---:|---:|---:|---:|',
  );
  for (const [label, obj] of [
    ['混合 `v3-hybrid vs v1`（单侧）', summary.pooled.hybrid.primary],
    ['混合 `v2-hybrid vs v1`（单侧）', summary.pooled.hybrid.first],
    ['混合 `v3-hybrid vs v2-hybrid`（单侧）', summary.pooled.hybrid.second],
    ['对照 `v3-r2 vs v1`（单侧）', summary.pooled.control.v3r2_vs_v1],
    ['双侧 `v3-hybrid vs v3-r2`', summary.pooled.control.v3hyb_vs_v3r2],
    ['双侧 `v2-hybrid vs v3-r2`', summary.pooled.control.v2hyb_vs_v3r2],
  ]) {
    lines.push(`| ${label} | ${obj.wins} | ${obj.losses} | ${obj.ties} | ${fmtPP(obj.delta)} | ${fmtP(obj.p)} |`);
  }

  if (transfer) {
    const tv1 = transfer.arms.v1;
    const tv3 = transfer.arms['v3-hybrid'];
    const c = transfer.contrast;
    lines.push(
      '',
      `## 四、零重演化跨模型迁移（\`${transfer.evolvedOn}\` 演化产物 → \`${transfer.evaluatedOn}\`，30 题分层子集）`,
      '',
      '| 臂 | 通过 /30 | 通过率 | 持久化 /10 | 编排 /10 | 恢复 /10 | 本地拦截 | 动态试跑 | 单题通过输入 Token | 违规 |',
      '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
      `| \`v1\` | ${tv1.passed} | ${fmtPct(tv1.rate)} | ${transfer.byCategory.persistence.v1} | ${transfer.byCategory.orchestration.v1} | ${transfer.byCategory.recovery.v1} | ${tv1.localStageInterceptions} | ${tv1.probeCalls} | ${tv1.inputTokensPerPass?.toLocaleString() ?? 'N/A'} | ${tv1.violations} |`,
      `| \`v3-hybrid\` | **${tv3.passed}** | **${fmtPct(tv3.rate)}** | ${transfer.byCategory.persistence['v3-hybrid']} | ${transfer.byCategory.orchestration['v3-hybrid']} | ${transfer.byCategory.recovery['v3-hybrid']} | ${tv3.localStageInterceptions} | ${tv3.probeCalls} | ${tv3.inputTokensPerPass?.toLocaleString() ?? 'N/A'} | ${tv3.violations} |`,
      '',
      `- 精确 McNemar（单侧）：胜 ${c.wins} / 负 ${c.losses} / 平 ${c.ties}，净差值 **${fmtPP(c.delta)}**，单侧 \`p = ${fmtP(c.p)}\`（门槛达标：\`${c.threshold ? 'PASS' : '未达标'}\`）。`,
    );
  }

  lines.push(
    '',
    '## 五、复现与独立审计',
    '',
    '- 独立 Python 核验：`python -I scripts/bench/seed/c9-i03/audit.py docs/architecture/workbench/evidence/seed/c9-i03`',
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
  const data = { summary, arms, transfer, tasks: [...byTask.values()] };
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>C9-I03 混合自举与跨模型迁移实验报告</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; margin: 24px; color: #18181b; background: #fafafa; }
  h1, h2 { margin-top: 24px; }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; margin: 16px 0; }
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
<h1>C9-I03 · L1+L2 混合自举与跨模型迁移实验报告</h1>
<p>模型：<code>${registration.locked.model}</code>｜总样本：${summary.slots}（90 题 × 4 臂）｜违规：${summary.violations}</p>
<div class="cards" id="cards"></div>
<div id="transferBox"></div>
<h2>逐题四臂矩阵</h2>
<div class="controls">
  <label>批次：<select id="fBatch"><option value="all">全部</option><option value="1">批次 1</option><option value="2">批次 2</option></select></label>
  <label>类别：<select id="fCat"><option value="all">全部</option><option value="persistence">persistence</option><option value="orchestration">orchestration</option><option value="recovery">recovery</option></select></label>
  <label>筛选：<select id="fDiff"><option value="all">全部 90 题</option><option value="hybwin">v3-hybrid 胜 v1</option><option value="hybvsr2">v3-hybrid 与 v3-r2 分歧</option></select></label>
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
    '<div class="s">拦截 ' + s.localStageInterceptions + ' · 试跑 ' + s.probeCalls + ' · ' + (s.inputTokensPerPass ?? 'N/A') + ' tok/pass</div>';
  cards.appendChild(div);
}
if (DATA.transfer) {
  const t = DATA.transfer;
  const box = document.getElementById('transferBox');
  box.innerHTML = '<h2>跨模型零重演化迁移 (' + t.evaluatedOn + ')</h2><p>v1: ' +
    t.arms.v1.passed + '/' + t.arms.v1.n + ' (' + (t.arms.v1.rate * 100).toFixed(1) + '%) vs v3-hybrid: <b>' +
    t.arms['v3-hybrid'].passed + '/' + t.arms['v3-hybrid'].n + ' (' + (t.arms['v3-hybrid'].rate * 100).toFixed(1) + '%)</b>' +
    ' · Δ=' + (t.contrast.delta * 100).toFixed(1) + ' pp · p=' + t.contrast.p.toExponential(2) + '</p>';
}
function render() {
  const fb = document.getElementById('fBatch').value;
  const fc = document.getElementById('fCat').value;
  const fd = document.getElementById('fDiff').value;
  const rows = DATA.tasks.filter(t => {
    if (fb !== 'all' && String(t.batch) !== fb) return false;
    if (fc !== 'all' && t.category !== fc) return false;
    const p1 = t.arms['v1']?.outcome === 'pass';
    const pr2 = t.arms['v3-r2']?.outcome === 'pass';
    const ph = t.arms['v3-hybrid']?.outcome === 'pass';
    if (fd === 'hybwin' && !(ph && !p1)) return false;
    if (fd === 'hybvsr2' && ph === pr2) return false;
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
      const meta = 'I:' + Math.max(0, c.stageP - c.stageH) + ' P:' + c.probes + ' S:' + c.stageH;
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
