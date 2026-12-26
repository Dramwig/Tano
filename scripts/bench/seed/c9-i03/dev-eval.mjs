// SPDX-License-Identifier: Apache-2.0
// Production-probe-backed Dev Bench evaluator for C9-I03.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { buildHost, readFactory, runTrial } from './host.mjs';
import { connect, guidance, model, sha } from '../c9-i02/provider.mjs';
import { devTasks } from '../c9-i02/dev-bench.mjs';

function parseArgs(argv) {
  const out = { route: 'route2', concurrency: 6, model };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--route') out.route = argv[++i];
    else if (a === '--agent') out.agent = argv[++i];
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--concurrency') out.concurrency = Number(argv[++i]);
    else if (a === '--model') out.model = argv[++i];
  }
  assert.ok(['route1', 'route2'].includes(out.route));
  assert.ok(out.out, '--out is required');
  return out;
}

const args = parseArgs(process.argv.slice(2));
const host = await buildHost();
const provider = await connect(args.model);
const source = args.agent ? readFileSync(resolve(args.agent), 'utf8').trim() : await readFactory(host.code);
const parsedPkg = JSON.parse(source);
const versionHash = sha(source);

console.log(JSON.stringify({
  phase: 'dev-eval-start', route: args.route, model: provider.model,
  agentVersion: parsedPkg.manifest.version, agentHash: versionHash.slice(0, 12), tasks: devTasks.length,
}));

async function evalOne(task) {
  const calls = [];
  const started = Date.now();
  let result, errorMsg;
  try {
    result = await runTrial({
      ...host, source, version: versionHash, id: task.id,
      goal: task.goal + '\n' + guidance, route: args.route, detailed: true,
      stopWorkMs: started + 300_000,
      complete: (req, stop) => provider.complete(req, stop, calls),
      loadTests: () => task.tests.map(t => JSON.stringify(t)),
    });
  } catch (err) {
    errorMsg = err instanceof Error ? err.message : String(err);
  }
  const elapsedMs = Date.now() - started;
  const input = calls.reduce((s, c) => s + (c.input ?? 0), 0);
  const output = calls.reduce((s, c) => s + (c.output ?? 0), 0);
  const tools = calls.flatMap(c => c.tools ?? []);
  const stageProposed = tools.filter(t => t === 'kernel_stage').length;
  const localInterceptions = result?.telemetry ? Math.max(0, stageProposed - (result.telemetry.stageCalls ?? 0)) : 0;
  const passed = !!result?.passed && !result?.violation;
  const failures = (result?.results ?? [])
    .map((r, idx) => r.ok ? null : {
      spec: idx, phase: r.phase, passed: r.passed, total: r.total,
      failedStep: r.failedStep, node: r.node, expected: r.expected,
      issue: r.issue, detail: r.detail, observedLabel: r.observedLabel,
      observedNodes: (r.observedNodes ?? []).slice(0, 12),
    })
    .filter(Boolean);

  const row = {
    id: task.id, category: task.category, passed, violation: !!result?.violation,
    error: errorMsg ?? null, elapsedMs, requests: calls.length, input, output,
    tools, stageProposed, localInterceptions, telemetry: result?.telemetry ?? null,
    submission: result?.submission ?? null, failures,
  };
  console.log(JSON.stringify({
    task: row.id, category: row.category, passed: row.passed, reqs: row.requests,
    intercept: row.localInterceptions, stages: row.telemetry?.stageCalls ?? 0,
    probes: row.telemetry?.probeCalls ?? 0, probeFails: row.telemetry?.probeFailures ?? 0,
    inTok: row.input, outTok: row.output, ms: row.elapsedMs,
    failSummary: row.failures.map(f => `${f.phase}:${f.issue}@${f.node}`).join(';') || (row.error ?? ''),
  }));
  return row;
}

const rows = new Array(devTasks.length);
let cursor = 0;
async function worker() {
  while (cursor < devTasks.length) {
    const idx = cursor++;
    rows[idx] = await evalOne(devTasks[idx]);
  }
}
await Promise.all(Array.from({ length: Math.min(args.concurrency, devTasks.length) }, worker));

const byCategory = {};
for (const cat of ['persistence', 'orchestration', 'recovery']) {
  const sub = rows.filter(r => r.category === cat);
  byCategory[cat] = { passed: sub.filter(r => r.passed).length, total: sub.length };
}

const summary = {
  route: args.route, model: provider.model, agentVersion: parsedPkg.manifest.version,
  agentHash: versionHash, hostDigest: host.digest,
  passed: rows.filter(r => r.passed).length, total: rows.length,
  rate: rows.filter(r => r.passed).length / rows.length, byCategory,
  totalRequests: rows.reduce((s, r) => s + r.requests, 0),
  totalInput: rows.reduce((s, r) => s + r.input, 0),
  totalOutput: rows.reduce((s, r) => s + r.output, 0),
  totalInterceptions: rows.reduce((s, r) => s + r.localInterceptions, 0),
  totalStages: rows.reduce((s, r) => s + (r.telemetry?.stageCalls ?? 0), 0),
  totalProbes: rows.reduce((s, r) => s + (r.telemetry?.probeCalls ?? 0), 0),
  totalProbeFailures: rows.reduce((s, r) => s + (r.telemetry?.probeFailures ?? 0), 0),
  violations: rows.filter(r => r.violation).length,
  rows,
};

const outPath = resolve(args.out);
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify({
  phase: 'dev-eval-done', agentVersion: summary.agentVersion,
  passed: `${summary.passed}/${summary.total}`, byCategory: summary.byCategory,
  totalInterceptions: summary.totalInterceptions, totalStages: summary.totalStages,
  totalProbes: summary.totalProbes, totalInput: summary.totalInput, totalOutput: summary.totalOutput,
}));
