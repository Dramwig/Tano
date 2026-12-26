// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sha } from './provider.mjs';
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
  return {
    n: rows.length,
    passed: rows.filter(r => r.outcome === 'pass').length,
    rate: rows.length ? rows.filter(r => r.outcome === 'pass').length / rows.length : 0,
    outcomes,
    requests: total('requests'),
    knownInput: total('input'),
    knownOutput: total('output'),
    missingUsage: total('usageMissing'),
    proposedTools: total('tools'),
    executedTools: rows.some(r => r.executed === null) ? null : total('executed'),
    stageProposed: total('stageProposed'),
    hostStageCalls: rows.reduce((s, r) => s + (r.telemetry?.stageCalls ?? 0), 0),
    localStageInterceptions: rows.reduce((s, r) => s + Math.max(0, (r.stageProposed ?? 0) - (r.telemetry?.stageCalls ?? 0)), 0),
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
      route1: {
        primary: contrastOneSided(groups, 'v1', 'v3-r1'),
        first: contrastOneSided(groups, 'v1', 'v2-r1'),
        second: contrastOneSided(groups, 'v2-r1', 'v3-r1'),
      },
      route2: {
        primary: contrastOneSided(groups, 'v1', 'v3-r2'),
        first: contrastOneSided(groups, 'v1', 'v2-r2'),
        second: contrastOneSided(groups, 'v2-r2', 'v3-r2'),
      },
      crossRoute: {
        v3r2_vs_v3r1: contrastTwoSided(groups, 'v3-r1', 'v3-r2'),
        v2r2_vs_v2r1: contrastTwoSided(groups, 'v2-r1', 'v2-r2'),
      },
    };
  });

  const allGroups = commitments.map(t => {
    const m = {};
    for (const r of rows.filter(x => x.id === t.id)) m[r.arm] = r;
    return m;
  });

  const pooled = {
    route1: {
      primary: contrastOneSided(allGroups, 'v1', 'v3-r1'),
      first: contrastOneSided(allGroups, 'v1', 'v2-r1'),
      second: contrastOneSided(allGroups, 'v2-r1', 'v3-r1'),
    },
    route2: {
      primary: contrastOneSided(allGroups, 'v1', 'v3-r2'),
      first: contrastOneSided(allGroups, 'v1', 'v2-r2'),
      second: contrastOneSided(allGroups, 'v2-r2', 'v3-r2'),
    },
    crossRoute: {
      v3r2_vs_v3r1: contrastTwoSided(allGroups, 'v3-r1', 'v3-r2'),
      v2r2_vs_v2r1: contrastTwoSided(allGroups, 'v2-r1', 'v2-r2'),
    },
  };

  const real = new Set(events.filter(e => e.kind === 'response' && e.value.http === 200 && e.value.response).map(e => e.index)).size;
  const stableModel = responses.every(c => c.sameModel !== false);
  const violations = rows.filter(r => r.violation).length;
  const route1PrimaryPass = violations === 0 && batches.every(b => b.route1.primary.threshold);
  const route1ConsecutivePass = route1PrimaryPass && batches.every(b => b.route1.first.threshold && b.route1.second.threshold);
  const route2PrimaryPass = violations === 0 && batches.every(b => b.route2.primary.threshold);
  const route2ConsecutivePass = route2PrimaryPass && batches.every(b => b.route2.first.threshold && b.route2.second.threshold);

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
    verdicts: {
      route1PrimaryPass,
      route1ConsecutivePass,
      route2PrimaryPass,
      route2ConsecutivePass,
    },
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
  console.log(JSON.stringify(Object.fromEntries(Object.entries(report.arms).map(([k, v]) => [k, `${v.passed}/${v.n} (${(v.rate * 100).toFixed(1)}%)`])), null, 2));
}
