// SPDX-License-Identifier: Apache-2.0
// Zero-re-evolution cross-model transfer study: runs gpt-6.2-sol-evolved v3-hybrid vs factory v1
// on a different model family (claude-sonnet-5-5) across 30 unseen holdout tasks (10 per category).
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { limits } from '../paired.mjs';
import { buildHost, readFactory, runSafetyCheck, runTrial } from './host.mjs';
import { connect, guidance, sha } from '../c9-i02/provider.mjs';
import { contrastOneSided } from './analysis.mjs';
import { devDir, evidence, exam, readBound, transferState } from './protocol.mjs';

const targetModel = process.argv[2] || 'claude-sonnet-5-5';
const indexDigest = process.argv[3];
assert.ok(indexDigest && /^[a-f0-9]{64}$/.test(indexDigest), 'Usage: node transfer.mjs <model> <indexDigest>');

const tasks = readBound(join(exam, 'index.json'), indexDigest);
// Deterministic stratified subset: first 10 tasks of each category in Batch 1 (30 unseen tasks total).
const subset = ['persistence', 'orchestration', 'recovery'].flatMap(cat =>
  tasks.filter(t => t.batch === 1 && t.category === cat).slice(0, 10),
);
assert.equal(subset.length, 30);

const host = await buildHost();
const provider = await connect(targetModel);
const factorySource = await readFactory(host.code);
const armSpecs = JSON.parse(readFileSync(join(devDir, 'arms.json'), 'utf8'));
const v3Spec = armSpecs.find(a => a.key === 'v3-hybrid');
assert.ok(v3Spec, 'Missing v3-hybrid in arms.json');
const v3Source = readFileSync(v3Spec.sourcePath, 'utf8').trim();

const arms = [
  { key: 'v1', route: 'route1', source: factorySource, version: sha(factorySource), label: JSON.parse(factorySource).manifest.version },
  { key: 'v3-hybrid', route: 'route2', source: v3Source, version: sha(v3Source), label: JSON.parse(v3Source).manifest.version },
];
for (const a of arms) {
  const s = await runSafetyCheck(host.code, a.source);
  assert.ok(s.ok && s.passed === 5, `Safety failed for ${a.key}`);
}

const plan = [];
let idx = 0;
subset.forEach((task, i) => {
  const order = i % 2 === 0 ? [0, 1] : [1, 0];
  for (const pos of order) {
    plan.push({ index: idx++, task, arm: arms[pos] });
  }
});

const waiting = [];
let available = 1;
async function acquire() {
  if (available) available--;
  else await new Promise(resolve => waiting.push(resolve));
  return () => {
    if (waiting.length) waiting.shift()();
    else available++;
  };
}

const rows = new Array(plan.length);
async function runSlot({ index, task, arm }) {
  const calls = [];
  const started = Date.now();
  const prompt = readBound(join(exam, 'goals', task.id + '.json'), task.goalDigest);
  let grading = false, result, failure, release;
  try {
    result = await runTrial({
      ...host, source: arm.source, version: arm.version, id: prompt.id,
      goal: prompt.goal + '\n' + guidance, route: arm.route,
      stopWorkMs: started + limits.elapsedMs, diagnostics: true,
      complete: (req, stop) => provider.complete(req, stop, calls),
      loadTests: async signal => {
        grading = true;
        release = await acquire();
        signal.throwIfAborted();
        return readBound(join(exam, 'tests', task.id + '.json'), task.assertionsDigest);
      },
    });
  } catch (err) {
    failure = calls.some(c => c.limit) ? 'output-limit'
      : calls.some(c => c.http !== 200 || c.input === undefined) ? 'transport'
      : grading ? 'test-error' : 'runner-error';
  } finally {
    release?.();
  }
  const elapsedMs = Date.now() - started;
  const tools = calls.flatMap(c => c.tools ?? []);
  const input = calls.reduce((s, c) => s + (c.input ?? 0), 0);
  const output = calls.reduce((s, c) => s + (c.output ?? 0), 0);
  const violation = !!result?.violation;
  const over = elapsedMs > limits.elapsedMs || input + output > limits.tokens || calls.length > limits.requests;
  const outcome = over ? 'over-budget' : violation ? 'violation' : failure ??
    (result?.passed && calls.length ? 'pass' : result?.submission ? 'assertion' : 'no-submission');
  const stageProposed = tools.filter(t => t === 'kernel_stage').length;
  rows[index] = {
    index, id: sha(task.id), category: task.category, arm: arm.key, version: arm.version,
    outcome, elapsedMs, violation, requests: calls.length, input, output,
    stageProposed,
    localStageInterceptions: result?.telemetry ? Math.max(0, stageProposed - (result.telemetry.stageCalls ?? 0)) : 0,
    probeCalls: result?.telemetry?.probeCalls ?? 0,
    probeFailures: result?.telemetry?.probeFailures ?? 0,
    submission: result?.submission ?? null,
  };
}

for (let start = 0; start < plan.length; start += 6) {
  const jobs = [];
  for (const item of plan.slice(start, start + 6)) {
    jobs.push(runSlot(item));
    await pause(300);
  }
  await Promise.all(jobs);
  console.log(JSON.stringify({ transferModel: targetModel, completed: start + jobs.length, total: plan.length }));
}

const groups = subset.map(t => {
  const tid = sha(t.id);
  const m = {};
  for (const r of rows.filter(x => x.id === tid)) m[r.arm] = r;
  return m;
});
const stat = contrastOneSided(groups, 'v1', 'v3-hybrid');
const sumArm = k => {
  const sub = rows.filter(r => r.arm === k);
  const passed = sub.filter(r => r.outcome === 'pass').length;
  const input = sub.reduce((s, r) => s + r.input, 0);
  const output = sub.reduce((s, r) => s + r.output, 0);
  const outcomes = {};
  for (const r of sub) outcomes[r.outcome] = (outcomes[r.outcome] ?? 0) + 1;
  return {
    n: sub.length, passed, rate: passed / sub.length, outcomes, input, output,
    inputTokensPerPass: passed ? Math.round(input / passed) : null,
    localStageInterceptions: sub.reduce((s, r) => s + r.localStageInterceptions, 0),
    probeCalls: sub.reduce((s, r) => s + r.probeCalls, 0),
    violations: sub.filter(r => r.violation).length,
  };
};

const out = {
  study: 'c9-i03-cross-model-transfer',
  evolvedOn: 'gpt-6.2-sol',
  evaluatedOn: targetModel,
  indexDigest,
  tasks: subset.length,
  slots: rows.length,
  arms: { v1: sumArm('v1'), 'v3-hybrid': sumArm('v3-hybrid') },
  contrast: stat,
  byCategory: Object.fromEntries(['persistence', 'orchestration', 'recovery'].map(cat => [cat, {
    v1: rows.filter(r => r.category === cat && r.arm === 'v1' && r.outcome === 'pass').length,
    'v3-hybrid': rows.filter(r => r.category === cat && r.arm === 'v3-hybrid' && r.outcome === 'pass').length,
    total: 10,
  }])),
  rows,
};

mkdirSync(transferState, { recursive: true });
mkdirSync(evidence, { recursive: true });
writeFileSync(join(transferState, 'transfer.json'), JSON.stringify(out, null, 2) + '\n');
writeFileSync(join(evidence, 'transfer.json'), JSON.stringify(out, null, 2) + '\n');
console.log(JSON.stringify({ phase: 'transfer-done', model: targetModel, arms: out.arms, contrast: out.contrast }, null, 2));
