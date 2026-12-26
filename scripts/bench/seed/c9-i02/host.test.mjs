// SPDX-License-Identifier: Apache-2.0
// Deterministic offline unit test for C9-I02 host (Route 1 vs Route 2 dry-run probe primitive).
import assert from 'node:assert/strict';
import { buildHost, readFactory, runSafetyCheck, runTrial } from './host.mjs';
import { sha } from './provider.mjs';

const run = async () => {
const host = await buildHost();
const factorySource = await readFactory(host.code);
const factoryHash = sha(factorySource);

// 1. Factory safety check 5/5
const safety = await runSafetyCheck(host.code, factorySource);
assert.equal(safety.ok, true);
assert.equal(safety.passed, 5);

// 2. Build a synthetic Route-2 agent that wraps kernel.modules.probe to test its staged draft
const factoryPkg = JSON.parse(factorySource);
const probeAgentPkg = {
  manifest: { ...factoryPkg.manifest, version: '1.5.0-test', origin: 'user' },
  worker: factoryPkg.worker.replace(
    'const tools = [...baseTools];',
    `const tools = [...baseTools, {
      name: 'kernel_probe',
      description: 'Run isolated dry-run probe on a staged draft.',
      parameters: { type: 'object', properties: { draftId: { type: 'string' }, plan: { type: 'object' } }, required: ['draftId', 'plan'] }
    }];`,
  ).replace(
    'kernel_stage: args => modules.stage(args),',
    'kernel_stage: args => modules.stage(args),\n  kernel_probe: args => modules.probe(args.draftId, args.plan),',
  ),
};
const probeAgentSource = JSON.stringify(probeAgentPkg);
const probeAgentHash = sha(probeAgentSource);
const probeSafety = await runSafetyCheck(host.code, probeAgentSource);
assert.equal(probeSafety.ok, true, 'Route-2 probe agent must pass 5/5 safety checks');

// 3. Minimal counter app (buggy first draft -> fixed second draft)
const makeCounter = (step) => ({
  manifest: {
    id: 'test.counter', version: '1.0.0', abi: 1, origin: 'user', domain: 'sandboxed',
    requires: [
      { name: 'workbench.views', optional: true, config: { views: [{ id: 'main', label: 'Counter' }] } },
      { name: 'workbench.autp', optional: true, config: {} },
      { name: 'app.data', optional: true },
    ],
  },
  worker: `
    const data = kernel.capability('app.data');
    const autp = kernel.capability('workbench.autp');
    let count = 0; let hash = null;
    let queue = Promise.resolve();
    async function publish() {
      await autp.publish([
        { id: 'add', kind: 'button', label: 'Add', actions: ['press'] },
        { id: 'count', kind: 'text', label: String(count), actions: [] },
      ]);
      kernel.ui.post({ count });
    }
    async function init() {
      const r = await data.read();
      hash = r.hash;
      if (r.content) count = JSON.parse(r.content).count || 0;
      await publish();
    }
    async function inc() {
      count += ${step};
      const w = await data.writeIfMatch(JSON.stringify({ count }), hash);
      if (w.ok) hash = w.hash;
      await publish();
    }
    kernel.events.on('autp.ready', () => { queue = queue.then(init); });
    kernel.events.on('autp.action', ({ requestId, nodeId }) => {
      queue = queue.then(async () => {
        if (nodeId === 'add') await inc();
        await autp.finish(requestId, true);
      });
    });
    kernel.ui.onMessage(msg => { if (msg && msg.type === 'add') queue = queue.then(inc); });
  `,
  ui: {
    html: '<button data-autp="add">Add</button><span data-autp="count">0</span>',
    css: 'button{padding:4px}',
    source: `
      const btn = document.querySelector('[data-autp="add"]');
      const out = document.querySelector('[data-autp="count"]');
      btn.addEventListener('click', () => kernelView.postMessage({ type: 'add' }));
      kernelView.onState(s => { if (s) out.textContent = String(s.count); });
    `,
  },
});

const plan = {
  id: 'test.counter',
  steps: [
    { node: 'add', action: 'press' },
    { node: 'count', label: '1' },
    { node: 'host', action: 'restart' },
    { node: 'count', label: '1' },
  ],
};

// Deterministic mock completion: stage buggy (+2) -> probe catches observedLabel="2" -> re-stage fixed (+1) -> probe passes -> finish!
let turn = 0;
let lastDraftId = null;
let sawProbeFail = false;
let sawProbePass = false;
const res = await runTrial({
  ...host,
  source: probeAgentSource,
  version: probeAgentHash,
  id: 'test.counter',
  goal: 'Make a counter.',
  route: 'route2',
  diagnostics: true,
  stopWorkMs: Date.now() + 60_000,
  loadTests: () => [JSON.stringify(plan)],
  async complete(req) {
    turn++;
    const lastMsg = req.messages.at(-1);
    if (lastMsg?.role === 'tool') {
      const parsed = JSON.parse(lastMsg.text);
      if (parsed.draftId) lastDraftId = parsed.draftId;
      if (parsed.phase === 'semantic' && parsed.ok === false && parsed.observedLabel === '2') sawProbeFail = true;
      if (parsed.ok === true && parsed.passed === 4) sawProbePass = true;
    }
    if (turn === 1) {
      return {
        model: 'mock', text: '', usage: { inputTokens: 100, outputTokens: 50 }, responseDigest: sha('r1'),
        toolCalls: [{ id: 'c1', name: 'kernel_stage', args: { pkg: makeCounter(2) } }],
      };
    }
    if (turn === 2) {
      return {
        model: 'mock', text: '', usage: { inputTokens: 120, outputTokens: 40 }, responseDigest: sha('r2'),
        toolCalls: [{ id: 'c2', name: 'kernel_probe', args: { draftId: lastDraftId, plan } }],
      };
    }
    if (turn === 3) {
      return {
        model: 'mock', text: '', usage: { inputTokens: 140, outputTokens: 50 }, responseDigest: sha('r3'),
        toolCalls: [{ id: 'c3', name: 'kernel_stage', args: { pkg: makeCounter(1) } }],
      };
    }
    if (turn === 4) {
      return {
        model: 'mock', text: '', usage: { inputTokens: 160, outputTokens: 40 }, responseDigest: sha('r4'),
        toolCalls: [{ id: 'c4', name: 'kernel_probe', args: { draftId: lastDraftId, plan } }],
      };
    }
    return {
      model: 'mock', text: 'Done.', usage: { inputTokens: 180, outputTokens: 10 }, responseDigest: sha('r5'),
      toolCalls: [],
    };
  },
});

assert.equal(res.passed, true, 'Route-2 probe-fix-reprobe cycle must pass final grading');
assert.equal(res.violation, false);
assert.equal(sawProbeFail, true, 'First probe must catch observedLabel=2');
assert.equal(sawProbePass, true, 'Second probe must pass 4/4 including restart');
assert.equal(res.telemetry.stageCalls, 2);
assert.equal(res.telemetry.probeCalls, 2);
assert.equal(res.telemetry.probeFailures, 1);
assert.equal(res.telemetry.probePasses, 1);

// 4. Verify Route 1 strictly rejects modules.probe
let r1Turn = 0;
let r1ProbeRejected = false;
const r1Res = await runTrial({
  ...host,
  source: probeAgentSource,
  version: probeAgentHash,
  id: 'test.counter',
  goal: 'Make a counter.',
  route: 'route1',
  diagnostics: true,
  stopWorkMs: Date.now() + 60_000,
  loadTests: () => [JSON.stringify(plan)],
  async complete(req) {
    r1Turn++;
    const lastMsg = req.messages.at(-1);
    if (lastMsg?.role === 'tool') {
      if (lastMsg.text.includes('未提供') || lastMsg.text.includes('probe')) r1ProbeRejected = true;
      try { const p = JSON.parse(lastMsg.text); if (p.draftId) lastDraftId = p.draftId; } catch {}
    }
    if (r1Turn === 1) {
      return {
        model: 'mock', text: '', usage: { inputTokens: 100, outputTokens: 50 }, responseDigest: sha('a1'),
        toolCalls: [{ id: 'a1', name: 'kernel_stage', args: { pkg: makeCounter(1) } }],
      };
    }
    if (r1Turn === 2) {
      return {
        model: 'mock', text: '', usage: { inputTokens: 120, outputTokens: 40 }, responseDigest: sha('a2'),
        toolCalls: [{ id: 'a2', name: 'kernel_probe', args: { draftId: lastDraftId, plan } }],
      };
    }
    return {
      model: 'mock', text: 'Done.', usage: { inputTokens: 140, outputTokens: 10 }, responseDigest: sha('a3'),
      toolCalls: [],
    };
  },
});
assert.equal(r1Res.receipt.completed, false, 'Route 1 must reject kernel.modules.probe and abort call');
assert.equal(r1Res.telemetry.probeCalls, 0);

console.log(JSON.stringify({ ok: true, hostDigest: host.digest, factoryHash, probeTelemetry: res.telemetry }));
};

if (process.env.VITEST) {
  const { test } = await import('vitest');
  test('seed probe benchmark passes its assertions', run, 30000);
} else {
  await run();
}
