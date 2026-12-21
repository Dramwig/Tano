// SPDX-License-Identifier: Apache-2.0
// Verify the recorded A4 series. This is not a substitute for running the desktop fixture.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const evidence = new URL('../../../docs/architecture/workbench/evidence/native/regression/resources.json', import.meta.url);
const report = JSON.parse(await readFile(evidence, 'utf8'));
const points = ['agentTools', 'commands', 'resources', 'views'];
const baseline = ['tano.models', 'tano.plugins', 'tano.updates'];

function verify({ runs }) {
  for (const [name, run] of Object.entries(runs)) {
    assert.match(run.digest, /^[0-9a-f]{64}$/);
    assert.deepEqual(run.errors, [], name);
  }
  for (const n of [3, 4, 5, 6, 7, 9, 10]) {
    const name = 'resources' + n;
    const run = runs[name];
    if (n !== 3) {
      const reboot = runs[name + 'restart'];
      assert.equal(reboot.digest, run.digest, name);
      assert.equal(reboot.disabledAfterRestart, true);
      assert.deepEqual(reboot.initial.active.toSorted(), baseline);
      assert.deepEqual(reboot.initial.problems, []);
      assert.deepEqual(reboot.initial.terminal, []);
      assert.deepEqual(reboot.initial.browser, []);
      assert.equal(reboot.terminalChildren, 0);
      assert.equal(reboot.childViews, 0);
    }
    if (n === 9) {
      assert.equal(run.digest, runs.resources6.digest);
      assert.equal(run.revision, 3);
      assert.equal(run.nativeReauthorization, true);
      assert.equal(run.terminalChildren, 0);
      continue;
    }
    assert.deepEqual(run.initial.active.toSorted(), [...baseline, 'tano.browser', 'tano.terminal'].sort());
    assert.deepEqual(run.initial.problems, []);
    assert.equal(run.childViews, 1);
    assert.equal(run.terminalChildren, 1);
    if (n >= 6) {
      assert.equal(run.races.rejected, 3);
      assert.equal(run.releasedBeforeUI, n === 7 || n === 10);
    }
    const order = ['browser', 'terminal'];
    if (n === 4 || n === 7) order.reverse();
    assert.equal(run.steps.length, 2);
    for (const [i, key] of order.entries()) {
      const step = run.steps[i];
      assert.equal(step.revision, i + 2);
      assert.equal(step.moduleId, 'tano.' + key);
      assert.deepEqual(run.initial[key], points);
      assert.deepEqual(step.pointsBefore, points);
      assert.deepEqual(step.pointsAfter, []);
      assert.equal(step.renewal, 'absent');
      if (n >= 4) assert.equal(step.deniedCommand, key + '_list');
      assert.equal(step.terminalAlive, i === 0 && key === 'browser');
      assert.equal(step.terminalChildren, Number(step.terminalAlive));
      assert.equal(step.childViews, Number(i === 0 && key === 'terminal'));
    }
  }
}

verify(report);
for (const mutate of [
  r => { r.resources7.steps[0].terminalAlive = true; },
  r => { r.resources10.steps[0].childViews = 1; },
  r => { r.resources9restart.digest = r.resources4.digest; },
  r => { r.resources6.steps[1].deniedCommand = 'browser_list'; },
]) {
  const copy = structuredClone(report);
  mutate(copy.runs);
  assert.throws(() => verify(copy), assert.AssertionError);
}

const logDir = process.argv[2];
if (logDir) {
  for (const [name, record] of Object.entries(report.logs)) {
    assert.match(name, /^(resources|native|full)[0-9]+(restart|[b-d])?$/);
    const raw = await readFile(join(logDir, name + '.log'));
    assert.equal(createHash('sha256').update(raw).digest('hex'), record.sha256, name);
    if (report.runs[name]) {
      const text = raw.toString(raw[0] === 0xff ? 'utf16le' : 'utf8');
      assert.deepEqual(JSON.parse(text.trim().split('\n').at(-1)), report.runs[name], name);
    }
  }
}
console.log('A4 receipts verified, 4 negative controls rejected. Local logs checked:', Boolean(logDir));
