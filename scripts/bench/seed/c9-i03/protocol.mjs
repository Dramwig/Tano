// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync, lstatSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { chromium } from '@playwright/test';
import { limits } from '../paired.mjs';
import { buildHost, readFactory, runSafetyCheck } from './host.mjs';
import { connect, endpoint, model, params, sha, guidance } from '../c9-i02/provider.mjs';

export const name = 'c9-i03';
export const root = join(process.env.LOCALAPPDATA || join(homedir(), '.local', 'share'), 'TanoResearch', name);
export const exam = join(root, 'exam');
export const devDir = join(root, 'dev');
export const state = join(root, 'run');
export const transferState = join(root, 'transfer');
export const evidence = resolve('docs/architecture/workbench/evidence/seed/c9-i03');

const shaFile = path => sha(readFileSync(path));
const valid = hash => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash);

export function readBound(path, digest) {
  const info = lstatSync(path);
  assert.ok(info.isFile() && info.size <= 4 * 1024 * 1024);
  const raw = readFileSync(path);
  assert.ok(sha(raw) === digest, `Digest mismatch for ${path}`);
  return JSON.parse(raw);
}

export function validateTasks(tasks) {
  assert.equal(tasks.length, 90);
  for (const field of ['id', 'goalDigest', 'assertionsDigest']) {
    assert.equal(new Set(tasks.map(t => t[field])).size, 90);
  }
  for (const task of tasks) {
    assert.deepEqual(Object.keys(task).sort(), ['assertionsDigest', 'batch', 'category', 'goalDigest', 'id']);
    assert.ok(typeof task.id === 'string' && /^[a-f0-9]{32}$/.test(task.id));
    assert.ok(valid(task.goalDigest) && valid(task.assertionsDigest));
  }
  for (const batch of [1, 2]) {
    for (const category of ['persistence', 'orchestration', 'recovery']) {
      assert.equal(tasks.filter(t => t.batch === batch && t.category === category).length, 15);
    }
  }
}

export function scheduleArms(tasks, arms) {
  const plan = [];
  let index = 0;
  for (const batch of [1, 2]) {
    const batchTasks = tasks.filter(t => t.batch === batch);
    batchTasks.forEach((task, i) => {
      const offset = (i + (batch - 1)) % arms.length;
      for (let pos = 0; pos < arms.length; pos++) {
        const armIdx = (offset + pos) % arms.length;
        const arm = arms[armIdx];
        plan.push({
          index: index++,
          batch,
          id: sha(task.id),
          arm: arm.key,
          route: arm.route,
          generation: arm.generation,
          version: arm.version,
          position: pos,
        });
      }
    });
  }
  return plan;
}

export async function prepare(indexDigest, manifestPath = join(devDir, 'arms.json')) {
  assert.ok(valid(indexDigest), 'Invalid indexDigest');
  const tasks = readBound(join(exam, 'index.json'), indexDigest);
  validateTasks(tasks);
  const provider = await connect();
  const host = await buildHost();
  const factorySource = await readFactory(host.code);
  const factoryHash = sha(factorySource);

  const armSpecs = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(armSpecs.length, 4, 'Expected 4 arms: v1, v3-r2, v2-hybrid, v3-hybrid');

  const sourcesByKey = {};
  const arms = [];
  for (const spec of armSpecs) {
    const src = spec.sourcePath === 'FACTORY' ? factorySource : readFileSync(spec.sourcePath, 'utf8').trim();
    const pkg = JSON.parse(src);
    const version = sha(src);
    if (spec.key === 'v1') assert.equal(version, factoryHash);
    const safety = await runSafetyCheck(host.code, src);
    assert.ok(safety.ok && safety.passed === 5 && safety.digest === version, `Safety failed for ${spec.key}`);
    sourcesByKey[spec.key] = src;
    arms.push({
      key: spec.key,
      route: spec.route,
      generation: spec.generation,
      label: pkg.manifest.version,
      version,
      worker: sha(pkg.worker),
      bytes: Buffer.byteLength(src),
    });
  }
  assert.equal(new Set(arms.map(a => a.worker)).size, 4, 'All 4 arms must have distinct worker code');

  const files = ['host.mjs', 'browser.mjs', 'protocol.mjs', 'run.mjs', 'analysis.mjs', 'audit.py'];
  const locked = {
    name,
    indexDigest,
    arms,
    host: host.digest,
    adapter: provider.digest,
    chromium: shaFile(chromium.executablePath()),
    node: process.version,
    platform: process.platform,
    head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    scripts: Object.fromEntries(files.map(f => [f, sha(readFileSync(new URL(f, import.meta.url), 'utf8').replaceAll('\r\n', '\n'))])),
    model,
    endpoint,
    params,
    guidance: sha(guidance),
    billing: null,
    budget: {
      tokens: limits.tokens,
      outputPerRequest: 8192,
      requests: limits.requests,
      tools: limits.tools,
      elapsedMs: limits.elapsedMs,
      retries: 0,
    },
    delta: 0.20,
    alpha: 0.05 / 3,
    parallelTasks: 2,
    slotsPerTask: arms.length,
    stepMs: 500,
    concurrentGraders: 1,
  };
  const environment = sha(JSON.stringify(locked));
  const byID = new Map(tasks.map(t => [sha(t.id), t]));
  const plan = scheduleArms(tasks, arms);
  const commitments = [...byID].map(([id, t]) => ({ ...t, id }));
  const registration = { locked, environment, commitments, plan };
  return { registration, byID, provider, host, sourcesByKey };
}
