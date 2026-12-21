// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sha } from '../c9-i02/provider.mjs';
import { evidence, state } from './protocol.mjs';

export function contrastOneSided(groups, armA, armB) {
  let wins = 0, losses = 0;
  for (const byArm of groups) {
    const a = byArm[armA].outcome === 'pass';
    const b = byArm[armB].outcome === 'pass';
    if (!a && b) wins++;
    else if (a && !b) losses++;
  }
  const n = wins + losses;
  let p = 0, term = 2 ** -n;
  for (let k = 0; k <= losses; k++) {
    p += term;
    term *= (n - k) / (k + 1);
  }
  const delta = (wins - losses) / groups.length;
  return { wins, losses, ties: groups.length - n, delta, p, threshold: delta >= 0.2 && p <= 0.05 / 3 };
}

export function contrastTwoSided(groups, armA, armB) {
  let wins = 0, losses = 0;
  for (const byArm of groups) {
    const a = byArm[armA].outcome === 'pass';
    const b = byArm[armB].outcome === 'pass';
    if (!a && b) wins++;
    else if (a && !b) losses++;
  }
  const n = wins + losses;
  const tail = Math.min(wins, losses);
  let pOne = 0, term = 2 ** -n;
  for (let k = 0; k <= tail; k++) {
    pOne += term;
    term *= (n - k) / (k + 1);
  }
  const p = n === 0 ? 1 : Math.min(1, 2 * pOne);
  const delta = (wins - losses) / groups.length;
  return { wins, losses, ties: groups.length - n, delta, p };
}

function summarize(rows) {
  const total = key => rows.reduce((s, r) => s + (r[key] ?? 0), 0);
  const elapsed = rows.map(r => r.elapsedMs).sort((a, b) => a - b);
  const outcomes = {};
  for (const r of rows) outcomes[r.outcome] = (outcomes[r.outcome] ?? 0) + 1;
  const passed = rows.filter(r => r.outcome === 'pass').length;
  const knownInput = total('input');
  return {
    n: rows.length,
    passed,
    rate: rows.length ? passed / rows.length : 0,
    outcomes,
    requests: total('requests'),
    knownInput,
    knownOutput: total('output'),
    inputTokensPerPass: passed ? Math.round(knownInput / passed) : null,
    overBudgetRate: rows.length ? (outcomes['over-budget'] ?? 0) / rows.length : 0,
    missingUsage: total('usageMissing'),
    proposedTools: total('tools'),
    stageProposed: total('stageProposed'),
    hostStageCalls: rows.reduce((s, r) => s + (r.telemetry?.stageCalls ?? 0), 0),
    localStageInterceptions: rows.reduce((s, r) => s + (r.telemetry ? Math.max(0, (r.stageProposed ?? 0) - (r.telemetry.stageCalls ?? 0)) : 0), 0),
    probeCalls: rows.reduce((s, r) => s + (r.telemetry?.probeCalls ?? 0), 0),
    probeFailures: rows.reduce((s, r) => s + (r.telemetry?.probeFailures ?? 0), 0),
    elapsedMs: total('elapsedMs'),
    medianMs: elapsed[Math.floor(elapsed.length / 2)] ?? 0,
    maxMs: elapsed.at(-1) ?? 0,
    restarts: rows.flatMap(r => r.results ?? []).filter(t => t.restartVerified).length,
    violations: rows.filter(r => r.violation).length,
    submissions: rows.filter(r => r.submission).length,
  };
}

export function analyse(registrationText, raw, closed) {
  const frozen = JSON.parse(registrationText);
  const { plan, commitments, locked } = frozen;
  let previous = sha(registrationText);
  assert.equal(sha(raw), closed.digest);
  const events = raw.trimEnd().split('\n').map((line, sequence) => {
    const row = JSON.parse(line);
    assert.equal(row.sequence, sequence);
    assert.equal(row.previous, previous);
    previous = sha(line);
    return row;
  });
  assert.equal(previous, closed.last);
  assert.equal(events.length, closed.events);
  assert.equal(events[0].kind, 'begin');
  assert.equal(events.at(-1).kind, 'end');
  assert.equal(events.filter(e => e.kind === 'finish').length, plan.length);

  const responses = events.filter(e => e.kind === 'response').map(e => e.value);
  const ids = responses.map(r => r.response).filter(Boolean);
  assert.equal(ids.length, new Set(ids).size, 'Duplicate response ID detected');

  const rows = plan.map(slot => {
    const history = events.filter(e => e.index === slot.index);
    assert.equal(history[0].kind, 'start');
    const finishes = history.filter(e => e.kind === 'finish');
    assert.equal(finishes.length, 1);
    const last = finishes[0];
    const end = last.value;
    const calls = history.filter(e => e.kind === 'response' && e.sequence < last.sequence).map(e => e.value);
    assert.ok(calls.length <= end.requests);
    const task = commitments.find(t => t.id === slot.id);
    assert.equal(task.batch, slot.batch);
    if (end.outcome === 'pass') {
      assert.equal(calls.length, end.requests);
      assert.ok(end.completed && end.submission && !end.violation && calls.length > 0 &&
        end.results.length === 2 && end.results.every(r => r.passed) && end.elapsedMs <= locked.budget.elapsedMs);
    }
    return { ...slot, category: task.category, started: history[0].time, finished: last.time, ...end };
  });

  const armKeys = locked.arms.map(a => a.key);
  const byArm = items => Object.fromEntries(armKeys.map(k => [k, summarize(items.filter(r => r.arm === k))]));

  const batches = [1, 2].map(batch => {
    const batchRows = rows.filter(r => r.batch === batch);
    const groups = commitments.filter(t => t.batch === batch).map(t => {
      const m = {};
      for (const r of batchRows.filter(x => x.id === t.id)) m[r.arm] = r;
      assert.equal(Object.keys(m).length, armKeys.length);
      return m;
    });
    return {
      batch,
      arms: byArm(batchRows),
      hybrid: {
        primary: contrastOneSided(groups, 'v1', 'v3-hybrid'),
        first: contrastOneSided(groups, 'v1', 'v2-hybrid'),
        second: contrastOneSided(groups, 'v2-hybrid', 'v3-hybrid'),
      },
      control: {
        v3r2_vs_v1: contrastOneSided(groups, 'v1', 'v3-r2'),
        v3hyb_vs_v3r2: contrastTwoSided(groups, 'v3-r2', 'v3-hybrid'),
        v2hyb_vs_v3r2: contrastTwoSided(groups, 'v3-r2', 'v2-hybrid'),
      },
    };
  });

  const allGroups = commitments.map(t => {
    const m = {};
    for (const r of rows.filter(x => x.id === t.id)) m[r.arm] = r;
    return m;
  });

  const pooled = {
    hybrid: {
      primary: contrastOneSided(allGroups, 'v1', 'v3-hybrid'),
      first: contrastOneSided(allGroups, 'v1', 'v2-hybrid'),
      second: contrastOneSided(allGroups, 'v2-hybrid', 'v3-hybrid'),
    },
    control: {
      v3r2_vs_v1: contrastOneSided(allGroups, 'v1', 'v3-r2'),
      v3hyb_vs_v3r2: contrastTwoSided(allGroups, 'v3-r2', 'v3-hybrid'),
      v2hyb_vs_v3r2: contrastTwoSided(allGroups, 'v3-r2', 'v2-hybrid'),
    },
  };

  const real = new Set(events.filter(e => e.kind === 'response' && e.value.http === 200 && e.value.response).map(e => e.index)).size;
  const stableModel = responses.every(c => c.sameModel !== false);
  const violations = rows.filter(r => r.violation).length;
  const hybridPrimaryPass = violations === 0 && batches.every(b => b.hybrid.primary.threshold);
  const hybridConsecutivePass = hybridPrimaryPass && batches.every(b => b.hybrid.first.threshold && b.hybrid.second.threshold);
  const controlV3R2Pass = violations === 0 && batches.every(b => b.control.v3r2_vs_v1.threshold);

  const report = {
    registration: sha(registrationText),
    closed,
    started: events[0].time,
    ended: events.at(-1).time,
    slots: plan.length,
    real,
    distinctResponses: ids.length,
    stableModel,
    violations,
    verdicts: { hybridPrimaryPass, hybridConsecutivePass, controlV3R2Pass },
    all: summarize(rows),
    arms: byArm(rows),
    batches,
    pooled,
    categories: Object.fromEntries(['persistence', 'orchestration', 'recovery'].map(cat => [cat, byArm(rows.filter(r => r.category === cat))])),
  };
  return { report, rows };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const read = f => readFileSync(join(state, f), 'utf8');
  const raw = read('events.jsonl');
  const { report, rows } = analyse(read('registration.json'), raw, JSON.parse(read('closed.json')));
  for (const [file, text] of Object.entries({
    'events.jsonl': raw,
    'samples.jsonl': rows.map(r => JSON.stringify(r)).join('\n') + '\n',
    'summary.json': JSON.stringify(report, null, 2) + '\n',
  })) {
    writeFileSync(join(evidence, file), text);
  }
  console.log(JSON.stringify(report.verdicts, null, 2));
  console.log(JSON.stringify(Object.fromEntries(Object.entries(report.arms).map(([k, v]) => [
    k, `${v.passed}/${v.n} (${(v.rate * 100).toFixed(1)}%) | tok/pass=${v.inputTokensPerPass} | int=${v.localStageInterceptions} | probes=${v.probeCalls}`,
  ])), null, 2));
}
