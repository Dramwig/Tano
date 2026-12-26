// SPDX-License-Identifier: Apache-2.0
// Evolves hybrid L1 (static contract gate) + L2 (kernel.modules.probe) agent.suite (v1 -> v2-hybrid -> v3-hybrid).
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { buildHost, readFactory, runEvolution } from './host.mjs';
import { connect, model, sha } from '../c9-i02/provider.mjs';

function parseArgs(argv) {
  const out = { model };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--parent') out.parent = argv[++i];
    else if (a === '--diagnostics') out.diagnostics = argv[++i];
    else if (a === '--target-version') out.targetVersion = argv[++i];
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--pkg-out') out.pkgOut = argv[++i];
    else if (a === '--model') out.model = argv[++i];
  }
  assert.ok(out.diagnostics && out.targetVersion && out.out && out.pkgOut);
  return out;
}

function summarizeDiagnostics(diag) {
  const issueCounts = {};
  const phaseCounts = {};
  let afterRestartFailures = 0;
  let timeoutFailures = 0;
  const examples = [];
  for (const row of diag.rows) {
    if (row.passed) continue;
    if (row.error && /closed|timeout|deadline|预算/i.test(row.error)) timeoutFailures++;
    for (const f of row.failures ?? []) {
      const k = `${f.phase}:${f.issue}`;
      issueCounts[k] = (issueCounts[k] ?? 0) + 1;
      phaseCounts[f.phase] = (phaseCounts[f.phase] ?? 0) + 1;
      const looksReset = f.failedStep >= 4 && ['NONE', '0', 'READY', 'EMPTY', 'NO', 'MISSING'].includes(String(f.observedLabel));
      if (looksReset) afterRestartFailures++;
      if (examples.length < 10) {
        examples.push({
          category: row.category, phase: f.phase, issue: f.issue, detail: f.detail,
          stepIndex: f.failedStep, totalSteps: f.total, observedLabel: f.observedLabel,
          looksResetAfterRestart: looksReset,
          interceptions: row.localInterceptions ?? 0,
          stagesUsed: row.telemetry?.stageCalls ?? 0,
          probesUsed: row.telemetry?.probeCalls ?? 0,
          probeFails: row.telemetry?.probeFailures ?? 0,
          inTok: row.input, elapsedMs: row.elapsedMs,
          toolSequence: row.tools ?? [],
        });
      }
    }
    if (!row.failures?.length && (row.error || !row.submission) && examples.length < 10) {
      examples.push({
        category: row.category,
        phase: row.error ? 'timeout_or_runtime' : 'no_submission_or_tool_throw',
        issue: row.error ?? 'turn_ended_without_valid_submission (likely tool threw exception or exhausted step budget)',
        elapsedMs: row.elapsedMs, requests: row.requests, inTok: row.input,
        stagesUsed: row.telemetry?.stageCalls ?? 0,
        probesUsed: row.telemetry?.probeCalls ?? 0,
        probeFails: row.telemetry?.probeFailures ?? 0,
        toolSequence: row.tools ?? [],
      });
    }
  }
  return {
    parentVersion: diag.agentVersion,
    passed: `${diag.passed}/${diag.total}`,
    byCategory: diag.byCategory,
    totalInput: diag.totalInput,
    totalOutput: diag.totalOutput,
    totalInterceptions: diag.totalInterceptions ?? 0,
    totalStages: diag.totalStages,
    totalProbes: diag.totalProbes,
    totalProbeFailures: diag.totalProbeFailures,
    afterRestartFailures,
    timeoutFailures,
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
const isSecondGen = parentPkg.manifest.version === '1.4.1';

const hybridGuidance = isSecondGen
  ? [
      '目标架构：【L1 静态契约门 + L2 动态隔离试跑原语合流（Hybrid）】。',
      '先调用 kernel_capabilities() 发现宿主提供的零副作用隔离试跑原语 kernel.modules.probe(draftId, plan)。',
      '注意：**宿主没有任何 L1 静态契约门**！你必须在 agent.suite 的 worker.js 内部亲自实现以下三部分，并保持 execute() 永不因参数/校验异常向外抛错中断整轮（所有校验失败一律返回结构化 {ok:false,...} 对象）：',
      '1) **L1 静态契约门（必须真实挂入 handlers.kernel_stage，0ms 本地拦截）**：当 kernel_stage 收到普通用户应用（manifest.requires 含 workbench.autp / workbench.views / app.data，支持 pkg 与 copyId 两种形式；**非应用模块与 agent.suite 自身必须直接放行给 modules.stage**）时，在调用 modules.stage 之前先静态检查并拦截高置信度确定性错误（返回 {ok:false, phase:"contract", errors, warnings}，不调用宿主 stage）：',
      '   - 顶层/启动期在 autp.ready 之外调用 app.data.read()（Tano 沙箱 candidate 期 read 必返 null 导致重启失忆）；',
      '   - 声明 app.data 却缺 read() 或 writeIfMatch()、或未检查 writeIfMatch 返回值的 ok、或未读取/更新 hash、或 active 期 read() 结果完全未使用 content；',
      '   - 声明 workbench.autp 却缺 autp.ready / autp.action / publish / finish；',
      '   - 声明 workbench.views 却缺 ui 内容、缺 kernelView.onState 或缺首次 null 判空、或声明了 data-autp-input 却未读取 .value、或 Worker 缺 kernel.ui.post；',
      '   - 模糊或动态项仅放 warnings 随成功 stage 返回，绝不误拦截合法应用，且自带内置契约自测确保零误杀。',
      '2) **L2 动态隔离试跑工具（kernel_probe）**：封装 modules.probe(draftId, plan)，内置 plan 校验（绝不 throw，非法返回 {ok:false, phase:"plan", issue:"invalid_plan", error}）、过期 draftId 检测、覆盖告警（首步初始态断言、动作后紧跟 label 断言、restart 前后同值断言+重启后继续操作）、分阶段归因诊断（区分写入/恢复/动作/标签/视图失败），以及当宿主未提供 probe 时优雅降级返回 {ok:false, issue:"unavailable"}。',
      '3) **高效合流工作流（promptHints）**：明确要求普通交互应用走“一次写完（直接 kernel_stage({pkg}) 或单 copyId）→ 过 L1 静态契约门（有 errors 当场修完再暂存）→ 必须调用 kernel_probe 用 1 份紧凑综合规格实跑（初始态→主流程→非法输入/恢复→restart 前后一致→重启后修改→真实视图控件）→ 若试跑失败按 phase/node/observedLabel/observedNodes 精准修复并重新暂存复测→全绿即停，通常 1–2 次试跑结束，绝不反复空跑”！',
    ].join('\n')
  : [
      '目标架构：【从第二代合流版（v2-hybrid）升级到第三代（v3-hybrid）】。',
      '请结合上方 v2-hybrid 在公开开发集上的真实失败、totalInterceptions、probeCalls、probeFailures 与 Token/耗时诊断，精准做 1–2 次局部升级（保留并强化已有效的 L1 静态门与 L2 kernel_probe，不要退化或删减！）：',
      '1) 若诊断中出现 L1 漏放的确定性契约缺陷或误报拦截，精准修补 L1 静态规则；',
      '2) 针对开发集残余的 semantic/view/recovery/no_submission 失败，补强 L2 probe 规格提示、诊断归因、重复失败防呆或视图/恢复同步指导；',
      '3) 在提升通过率的同时压降无效工具轮次、输入 Token 与耗时（严防 300s 超时），保持 execute() 不向外抛未捕获异常；',
      '4) 严禁破坏 5/5 安全回归与对无 UI 探针模块/agent.suite 自身的放行兼容。',
    ].join('\n');

const goal = [
  `任务：基于当前运行版本 agent.suite (${parentPkg.manifest.version}) 的真实源码，自主设计并实现下一代通用合流自举工具链 agent.suite，版本号更新为 "${args.targetVersion}"。`,
  '',
  '【公开开发集（12 道通用应用任务）上的真实诊断摘要】',
  JSON.stringify(diagSummary, null, 2),
  '',
  '【合流进化要求】',
  hybridGuidance,
  '',
  '【硬约束】',
  '1. 先 kernel_checkout({id:"agent.suite"})，再 kernel_read_module_source({ref:copyId}) 确认文件列表（仅含 manifest.json 和 worker.js，切勿读 ui.*），读取后更新 manifest.json（version 改为目标版本，origin 为 "user"）并修改 worker.js。读取分页时换新 offset 勿传旧 column。',
  '2. manifest 严格保持 id:"agent.suite"、abi:1、origin:"user"、domain:"sandboxed"、requires:[{"name":"kernel.modules"}]（严禁新增 requires 或 config）、provides:["agent.harness"]。',
  '3. 保留 describe（contract: 1）、execute、selfTest 及全部原有工具。',
  '4. 经典脚本体（禁止 import/export/eval/new Function/网络地址/本地路径），总包 <= 256 KiB，严禁硬编码任何测试题名或特定业务逻辑。',
  '5. 合并编辑次数（1–2 次编辑完成 worker.js），确保留出充足预算完成 kernel_stage({copyId})、kernel_install({draftId})，并在安装后用简短纯文本总结本代改进要点结束本轮。',
].join('\n');

const calls = [];
const started = Date.now();
const res = await runEvolution({
  ...host, source: parentSource, version: parentHash, goal, route: 'route2',
  complete: (req, stop) => provider.complete(req, stop, calls, () => {}, { requests: 18, tokens: 500_000 }),
});
const elapsedMs = Date.now() - started;
const input = calls.reduce((s, c) => s + (c.input ?? 0), 0);
const output = calls.reduce((s, c) => s + (c.output ?? 0), 0);

const record = {
  route: 'hybrid', model: provider.model, parentVersion: parentPkg.manifest.version,
  parentHash, targetVersion: args.targetVersion, elapsedMs,
  requests: calls.length, input, output, tools: calls.flatMap(c => c.tools ?? []),
  proposed: res.proposed ? { version: res.proposed.version, digest: res.proposed.digest, bytes: Buffer.byteLength(res.proposed.source) } : null,
  safety: res.safety, error: res.error ?? null, diagSummary,
};

mkdirSync(dirname(resolve(args.out)), { recursive: true });
writeFileSync(resolve(args.out), JSON.stringify(record, null, 2) + '\n');
if (res.proposed && res.safety?.ok) {
  mkdirSync(dirname(resolve(args.pkgOut)), { recursive: true });
  writeFileSync(resolve(args.pkgOut), res.proposed.source + '\n');
}

console.log(JSON.stringify({
  phase: 'evolve-done', route: 'hybrid', parent: parentPkg.manifest.version,
  proposed: record.proposed, safety: record.safety,
  requests: record.requests, input: record.input, output: record.output, error: record.error,
}));
if (!res.proposed || !res.safety?.ok) process.exitCode = 1;
