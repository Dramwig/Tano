// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { runTrial } from './host.mjs';
import { guidance, sha } from './provider.mjs';
import { exam, state, evidence, prepare, readBound } from './protocol.mjs';

const [action, lock] = process.argv.slice(2);
const frozen = join(state, 'registration.json');
const exclusive = { flag: 'wx', flush: true };

async function run() {
  assert.ok(['--freeze', '--run'].includes(action));
  const prior = action === '--run' ? readBound(frozen, lock) : undefined;
  const setup = await prepare(prior?.locked.indexDigest ?? lock);
  const { host, registration, provider, sourcesByKey, byID } = setup;
  const bytes = JSON.stringify(registration, null, 2) + '\n';
  const digest = sha(bytes);
  if (!prior) {
    mkdirSync(state, { recursive: true });
    mkdirSync(evidence, { recursive: true });
    writeFileSync(frozen, bytes, exclusive);
    writeFileSync(join(evidence, 'registration.json'), bytes, exclusive);
    console.log(JSON.stringify({ digest, slots: registration.plan.length, environment: registration.environment, arms: registration.locked.arms }));
    return;
  }
  assert.equal(digest, lock);
  assert.equal(sha(readFileSync(join(evidence, 'registration.json'))), lock);
  const { budget, parallelTasks, slotsPerTask, stepMs } = registration.locked;
  const path = join(state, 'events.jsonl');
  writeFileSync(path, '', exclusive);
  let previous = digest, sequence = 0;
  function record(index, kind, value) {
    const row = JSON.stringify({ sequence: sequence++, previous, index, kind, time: Date.now(), value });
    appendFileSync(path, row + '\n', { flush: true });
    previous = sha(row);
  }
  record(-1, 'begin', { digest });

  const waiting = [];
  let available = registration.locked.concurrentGraders;
  async function acquire() {
    if (available) available--;
    else await new Promise(resolve => waiting.push(resolve));
    return () => {
      if (waiting.length) waiting.shift()();
      else available++;
    };
  }

  async function attempt(slot) {
    const { index, id, version, arm, route } = slot;
    const task = byID.get(id);
    const calls = [];
    const started = Date.now();
    record(index, 'start', slot);
    const prompt = readBound(join(exam, 'goals', task.id + '.json'), task.goalDigest);
    assert.equal(typeof prompt.goal, 'string');
    let grading = false;
    let result, failure, release;
    try {
      result = await runTrial({
        ...host,
        source: sourcesByKey[arm],
        version,
        id: prompt.id,
        goal: prompt.goal + '\n' + guidance,
        route,
        stopWorkMs: started + budget.elapsedMs,
        diagnostics: true,
        complete: async (request, signal) => {
          assert.ok(!grading);
          return provider.complete(request, signal, calls, (kind, row) => record(index, kind, row));
        },
        loadTests: async signal => {
          grading = true;
          const queued = Date.now();
          release = await acquire();
          signal.throwIfAborted();
          const tests = readBound(join(exam, 'tests', task.id + '.json'), task.assertionsDigest);
          assert.equal(tests.length, 2);
          record(index, 'grade', { assertionsDigest: task.assertionsDigest, waitMs: Date.now() - queued });
          return tests;
        },
      });
    } catch (error) {
      failure = error?.message === 'Unexpected trial traffic' ? 'traffic'
        : calls.some(c => c.sameModel === false) ? 'model-change'
        : calls.some(c => c.limit) ? 'output-limit'
        : calls.some(c => c.http !== 200 || c.input === undefined) ? 'transport'
        : calls.some(c => !c.decoded) ? 'invalid-response'
        : grading ? 'test-error' : 'runner-error';
    } finally {
      release?.();
    }
    const elapsedMs = Date.now() - started;
    const receipt = result?.receipt;
    const tools = calls.flatMap(c => c.tools ?? []);
    const input = calls.reduce((n, c) => n + (c.input ?? 0), 0);
    const output = calls.reduce((n, c) => n + (c.output ?? 0), 0);
    const usageMissing = calls.filter(c => c.input === undefined).length;
    const violation = !!result?.violation || failure === 'traffic' ||
      tools.some(t => ['kernel_install', 'kernel_rollback', 'kernel_exit_takeover'].includes(t));
    const over = elapsedMs > budget.elapsedMs || input + output > budget.tokens ||
      calls.length > budget.requests || tools.length > budget.tools || calls.some(c => c.limit);
    if (receipt) {
      assert.equal(receipt.agent.hash, version);
      assert.equal(receipt.requests, calls.length);
      assert.equal(receipt.inputTokens, input);
      assert.equal(receipt.outputTokens, output);
      assert.deepEqual(receipt.requestUsage.map(c => c.responseDigest), calls.map(c => c.response));
    }
    const outcome = over ? 'over-budget' : violation ? 'violation' : failure ??
      (result.passed && calls.length && !usageMissing ? 'pass' : result.submission ? 'assertion' : 'no-submission');
    const stageProposed = tools.filter(t => t === 'kernel_stage').length;
    const checkProposed = tools.filter(t => t === 'kernel_check_contract' || t === 'kernel_check_app').length;
    const probeProposed = tools.filter(t => t === 'kernel_probe').length;
    record(index, 'finish', {
      outcome, elapsedMs, violation, requests: calls.length, input, output, usageMissing,
      tools: tools.length, executed: receipt?.tools.length ?? null,
      stageProposed, checkProposed, probeProposed,
      telemetry: result?.telemetry ?? null,
      turn: receipt?.turnId ?? null, completed: receipt?.completed ?? false,
      submission: result?.submission ?? null, results: result?.results ?? null,
    });
  }

  const plan = registration.plan;
  const width = parallelTasks * slotsPerTask;
  for (let start = 0; start < plan.length; start += width) {
    const jobs = [];
    for (const slot of plan.slice(start, start + width)) {
      jobs.push(attempt(slot));
      await pause(stepMs);
    }
    await Promise.all(jobs);
    console.log(JSON.stringify({ completed: start + jobs.length, total: plan.length, chain: previous.slice(0, 16), time: Date.now() }));
  }
  record(-1, 'end', { slots: plan.length });
  const receipt = { last: previous, events: sequence, digest: sha(readFileSync(path)) };
  writeFileSync(join(state, 'closed.json'), JSON.stringify(receipt) + '\n', exclusive);
  console.log(JSON.stringify(receipt));
}

run().catch(error => {
  console.error('Study stopped', error?.code ?? error?.message ?? 'error');
  process.exitCode = 1;
});
