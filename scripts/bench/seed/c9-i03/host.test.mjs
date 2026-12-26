// SPDX-License-Identifier: Apache-2.0
// End-to-end headless Chromium test of production `packages/workbench/src/seed/probe.ts`
// (including seedData ADR 0008 E7.3 migration dry-run, restart persistence, and Route 1/2 isolation).
import assert from 'node:assert/strict';
import { buildHost, readFactory, runDirectProbe, runSafetyCheck } from './host.mjs';

const run = async () => {
const host = await buildHost();
const factorySource = await readFactory(host.code);
const safety = await runSafetyCheck(host.code, factorySource);
assert.equal(safety.ok, true);
assert.equal(safety.passed, 5);

const counterPkg = {
  manifest: {
    id: 'test.migrated-counter', version: '2.0.0', abi: 1, origin: 'user', domain: 'sandboxed',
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
      if (r.content) {
        const parsed = JSON.parse(r.content);
        // Migrate legacy v1 field "n" -> v2 "count"
        count = typeof parsed.count === 'number' ? parsed.count : (typeof parsed.n === 'number' ? parsed.n : 0);
      }
      await publish();
    }
    async function inc() {
      count += 1;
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
};

// Verify ADR 0008 E7.3 migration dry-run via seedData + action + host/restart!
const res = await runDirectProbe(host.code, counterPkg, {
  id: 'test.migrated-counter',
  seedData: JSON.stringify({ n: 7 }),
  steps: [
    { node: 'count', label: '7' },
    { node: 'add', action: 'press' },
    { node: 'count', label: '8' },
    { node: 'host', action: 'restart' },
    { node: 'count', label: '8' },
  ],
});
assert.equal(res.ok, true, 'Production runIsolatedProbe must pass seedData migration + restart: ' + JSON.stringify(res));
assert.equal(res.semanticPassed, 5);
assert.equal(res.viewPassed, 5);

console.log(JSON.stringify({ ok: true, hostDigest: host.digest, seedDataMigrationMs: res.ms }));
};

if (process.env.VITEST) {
  const { test } = await import('vitest');
  test('seed probe benchmark passes its assertions', run, 30000);
} else {
  await run();
}
