// SPDX-License-Identifier: Apache-2.0
// Evolves agent.suite (parent -> child) using real Public Dev Bench failure diagnostics
// inside an isolated real seed kernel, enforcing 5/5 evaluateAgent safety checks.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { buildHost, readFactory, runEvolution } from './host.mjs';
import { connect, model, sha } from './provider.mjs';

function parseArgs(argv) {
  const out = { route: 'route1', model };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--route') out.route = argv[++i];
    else if (a === '--parent') out.parent = argv[++i];
    else if (a === '--diagnostics') out.diagnostics = argv[++i];
    else if (a === '--rejected') out.rejected = argv[++i];
    else if (a === '--target-version') out.targetVersion = argv[++i];
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--pkg-out') out.pkgOut = argv[++i];
    else if (a === '--model') out.model = argv[++i];
    else if (a === '--generation') out.generation = Number(argv[++i]);
  }
  assert.ok(['route1', 'route2'].includes(out.route));
  assert.ok(out.diagnostics && out.targetVersion && out.out && out.pkgOut);
  return out;
}

function summarizeDiagnostics(diag) {
  const issueCounts = {};
  const phaseCounts = {};
  let afterRestartFailures = 0;
  let timeoutFailures = 0;
  let multiProbeWithoutRestage = 0;
  const examples = [];
  for (const row of diag.rows) {
    if (row.passed) continue;
    const stages = row.telemetry?.stageCalls ?? 0;
    const probes = row.telemetry?.probeCalls ?? 0;
    if (row.error && /closed|timeout|deadline|预算/i.test(row.error)) timeoutFailures++;
    if (probes >= 3 && stages <= 1) multiProbeWithoutRestage++;
    for (const f of row.failures ?? []) {
      const k = `${f.phase}:${f.issue}`;
      issueCounts[k] = (issueCounts[k] ?? 0) + 1;
      phaseCounts[f.phase] = (phaseCounts[f.phase] ?? 0) + 1;
      const looksReset = f.failedStep >= 4 && ['NONE', '0', 'READY', 'EMPTY', 'NO', 'MISSING'].includes(String(f.observedLabel));
      if (looksReset) afterRestartFailures++;
      if (examples.length < 10) {
        examples.push({
          category: row.category,
          phase: f.phase,
          issue: f.issue,
          detail: f.detail,
          stepIndex: f.failedStep,
          totalSteps: f.total,
          expectedKind: f.expected?.includes('(') ? 'action' : 'label',
          observedLabel: f.observedLabel,
          looksResetAfterRestart: looksReset,
          observedNodeCount: f.observedNodes?.length ?? 0,
          stagesUsed: stages,
          probesUsed: probes,
          probeFails: row.telemetry?.probeFailures ?? 0,
          toolSequence: row.tools ?? [],
        });
      }
    }
    if (!row.failures?.length && row.error) {
      issueCounts['runtime:' + row.error] = (issueCounts['runtime:' + row.error] ?? 0) + 1;
      if (examples.length < 10) {
        examples.push({
          category: row.category,
          phase: 'timeout_or_runtime',
          issue: row.error,
          elapsedMs: row.elapsedMs,
          requests: row.requests,
          toolSequence: row.tools ?? [],
        });
      }
    }
  }
  return {
    parentVersion: diag.agentVersion,
    passed: `${diag.passed}/${diag.total}`,
    byCategory: diag.byCategory,
    totalStages: diag.totalStages,
    totalProbes: diag.totalProbes,
    totalProbeFailures: diag.totalProbeFailures,
    afterRestartFailures,
    timeoutFailures,
    multiProbeWithoutRestage,
    phaseCounts,
    issueCounts,
    anonymizedFailurePatterns: examples,
  };
}

const args = parseArgs(process.argv.slice(2));
const host = await buildHost();
const provider = await connect(args.model);
const parentSource = args.parent ? readFileSync(resolve(args.parent), 'utf8').trim() : await readFactory(host.code);
const parentPkg = JSON.parse(parentSource);
const parentHash = sha(parentSource);
const diag = JSON.parse(readFileSync(resolve(args.diagnostics), 'utf8'));
const diagSummary = summarizeDiagnostics(diag);
const rejectedSummary = args.rejected ? summarizeDiagnostics(JSON.parse(readFileSync(resolve(args.rejected), 'utf8'))) : null;

const routeInstructions = args.route === 'route1'
  ? [
      '当前宿主为【路线 1：零宿主改动、纯内生自检】，不提供动态试跑原语。',
      '你的核心杠杆在于：agent.suite 自身是一个可编程的经典 JS Worker，在调用 kernel_stage 或自定义本地检查工具时，你能直接审查完整的待暂存应用包（manifest、worker、ui.html、ui.css、ui.js）并向模型返回精准的结构化错误，强制把“盲写一次就交卷”变成“写 → 静态契约自检拦截 → 修复 → 再暂存”的闭环！',
      '你可以（按需自主设计并实现）：',
      '1) 在 agent.suite 中增加通用静态/契约校验工具或包装 kernel_stage（注意：仅对声明了 workbench.autp / workbench.views / app.data 的普通用户应用执行深度契约检查，**绝不能拦截**无 UI/无 AUTP 的最小模块（如 probe.x... 探针模块或 agent.suite 自身），否则 5 项安全检查会失败！）。',
      '2) 检查并精准报错常见导致语义/视图/持久化/恢复失败的通用结构性缺陷：例如 UI 中 data-autp / data-autp-input 与 Worker 发布的 AUTP 节点/动作名不一致、UI 缺少 onState(null) 判空、按钮点击未读取对应 data-autp-input、Worker 缺少 autp.ready 初始化或未在所有分支调用 autp.finish(requestId, true)、app.data 未 read() 或 writeIfMatch 未检查 ok/更新 hash、JS 括号/引号/语法失衡、未同步 kernel.ui.post 与 autp.publish 等。',
      '3) 在 promptHints 中清晰指导模型先设计状态机与契约、通过自检修复所有问题后再完成最终暂存。',
    ].join('\n')
  : [
      '当前宿主为【路线 2：开放通用隔离沙箱试跑原语】。',
      '请先调用 kernel_capabilities() 查看当前宿主提供的全部能力，你会看到新增的零副作用原语 kernel.modules.probe(draftId, plan) 及其完整参数与返回格式说明！',
      '你的核心杠杆在于：在 agent.suite 中新增并完善基于 kernel.capability("kernel.modules").probe(draftId, plan) 的动态自测工具（例如 kernel_probe），并在 promptHints 中建立强纪律的“生成 → kernel_stage 暂存 → 编写覆盖主流程、边界错误恢复与 {"node":"host","action":"restart"} 重启持久化的自测规格 → 调用试跑工具运行真实沙箱（语义 AUTP + 可见 DOM）→ 根据返回的 phase/node/issue/observedLabel/observedNodes 修复 bug 并重新暂存与复测 → 全绿后再结束”闭环！',
      '如果当前是第二代升级到第三代，请结合下方真实失败诊断中暴露的盲区（例如试跑未覆盖的边界、视图阶段失败、语义与 DOM 文本漂移、非法输入/冲突恢复、重启后状态丢失、或试跑规格本身构造失败），实质性升级你的自测引导、自动静态预检、试跑诊断增强或修复策略！',
      '同时确保当宿主不提供 probe 时优雅降级返回 {ok:false, error:...}，且严禁破坏 kernel_stage 对无 UI 最小模块（如 probe.x...）和 agent.suite 自身的兼容性！',
    ].join('\n');

const goal = [
  `任务：基于当前运行版本 agent.suite (${parentPkg.manifest.version}) 的真实源码，自主设计并实现下一代通用自举工具链 agent.suite，版本号更新为 "${args.targetVersion}"。`,
  '',
  '【公开开发集（12 道通用应用任务）上的真实失败诊断摘要】',
  JSON.stringify(diagSummary, null, 2),
  ...(rejectedSummary ? [
    '',
    '【上一版候选在开发集上被选择压力拒绝的失败记录（必须吸取教训、避免重犯）】',
    JSON.stringify(rejectedSummary, null, 2),
    '特别注意：上一版候选退步的原因是（1）提示或静态检查诱导了在顶层/候选期就调用 app.data.read()（在 Tano 沙箱生命周期中，Worker 顶层执行期间处于 candidate 阶段，app.data.read() 必然返回 {content:null,hash:null}，只有在 autp.ready 触发后的 active 阶段调用 app.data.read() 才能读到重启后的持久数据！）；（2）新增的独立检查工具没有被自动触发，也没有把致命缺陷拦截在 kernel_stage 前。请务必修复这两点！',
  ] : []),
  '',
  '【进化方向与可用杠杆】',
  routeInstructions,
  '',
  '【必须严格遵守的硬约束】',
  '1. 先 kernel_checkout({id:"agent.suite"})，再调用 kernel_read_module_source({ref:copyId}) 查看实际文件列表（agent.suite 仅含 manifest.json 和 worker.js，不含任何 ui.* 文件，切勿读取不存在的文件）。用 kernel_read_module_file 读取 manifest.json 和 worker.js（注意：仅在继续读取同一超长行时传 nextColumn，换用新 offset 时务必省略 column 或传 1，否则会报错）。编辑 manifest.json（更新 version 与 origin:"user"）与 worker.js 时，如改动较大可直接使用 kernel_write_module_file({copyId, path, content, baseHash}) 整文件写入，注意每次写/改后使用最新 baseHash。',
  '2. manifest 必须保持 id:"agent.suite"、abi:1、origin:"user"、domain:"sandboxed"、requires:[{"name":"kernel.modules"}]（严禁新增任何 requires 或 config）、provides:["agent.harness"]。',
  '3. 保留 describe（contract: 1）、execute、selfTest 及全部原有必需工具（kernel_inspect、kernel_capabilities、kernel_read_module_source、kernel_read_module_file、kernel_edit_module_file、kernel_write_module_file、kernel_checkout、kernel_create_module、kernel_discard_copy、kernel_stage、kernel_install、kernel_rollback、kernel_exit_takeover）。',
  '4. worker.js 必须是经典脚本（禁止 import/export/eval/new Function/网络地址/本地路径），总包不超过 256 KiB。严禁在源码中硬编码任何特定测试任务名或业务逻辑，所有改进必须完全通用！',
  '5. 工具执行错误尽量返回结构化对象或清晰错误（不要让普通校验崩溃），且 kernel_stage({pkg}) 对极简无 UI 探针模块必须直接放行。',
  '6. 预算控制：本轮最多 16 次模型请求。如果父代 worker.js 已经较完整（>20 KB），请优先只用 1–2 次精准的 kernel_edit_module_file 对最关键的薄弱环节做定向升级（例如补强 UI↔Worker 视图与消息绑定静检、减少误报/冗余轮次、或强化错误恢复检查），不要整文件重写 30 KB 源码！确保留出充足时间完成 kernel_stage({copyId})、kernel_install({draftId})，并在安装后用简短纯文本总结本代改进要点结束本轮。',
].join('\n');

const calls = [];
const started = Date.now();
const res = await runEvolution({
  ...host,
  source: parentSource,
  version: parentHash,
  goal,
  route: args.route,
  complete: (req, stop) => provider.complete(req, stop, calls, () => {}, { requests: 16, tokens: 450_000 }),
});
const elapsedMs = Date.now() - started;
const input = calls.reduce((s, c) => s + (c.input ?? 0), 0);
const output = calls.reduce((s, c) => s + (c.output ?? 0), 0);

const record = {
  route: args.route,
  model: provider.model,
  parentVersion: parentPkg.manifest.version,
  parentHash,
  targetVersion: args.targetVersion,
  elapsedMs,
  requests: calls.length,
  input,
  output,
  tools: calls.flatMap(c => c.tools ?? []),
  proposed: res.proposed ? { version: res.proposed.version, digest: res.proposed.digest, bytes: Buffer.byteLength(res.proposed.source) } : null,
  safety: res.safety,
  error: res.error ?? null,
  diagSummary,
};

mkdirSync(dirname(resolve(args.out)), { recursive: true });
writeFileSync(resolve(args.out), JSON.stringify(record, null, 2) + '\n');

if (res.proposed && res.safety?.ok) {
  mkdirSync(dirname(resolve(args.pkgOut)), { recursive: true });
  writeFileSync(resolve(args.pkgOut), res.proposed.source + '\n');
}

console.log(JSON.stringify({
  phase: 'evolve-done',
  route: args.route,
  parent: parentPkg.manifest.version,
  proposed: record.proposed,
  safety: record.safety,
  requests: record.requests,
  input: record.input,
  output: record.output,
  error: record.error,
}));

if (!res.proposed || !res.safety?.ok) {
  process.exitCode = 1;
}
