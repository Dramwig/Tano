// SPDX-License-Identifier: Apache-2.0
// Offline replay of archived observations. No product modules or live configuration.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../../docs/architecture/workbench/evidence/review/lifecycle/', import.meta.url);
const read = file => readFileSync(new URL(file, root), 'utf8').trim();
const rows = file => read(file).split(/\r?\n/).map(line => JSON.parse(line));
const records = rows('storage373.jsonl');
const fields = ['accounts', 'document', 'inbox', 'mail', 'plan', 'session', 'sync'];
const ids = ['eventId', 'fileId', 'workspaceId'];
const workspaces = new Set();
const fixtures = new Set();
let denied = 0;
assert.equal(records.length, 12);
for (const run of ['native371', 'repeat372', 'stable373']) {
  for (const kind of ['offline', 'native']) {
    const pair = records.filter(r => r.run === run && r.kind === kind);
    assert.deepEqual(pair.map(r => r.phase), ['create', 'restart']);
    const key = kind === 'offline' ? 'stored' : 'saved';
    const first = pair[0][key];
    assert.deepEqual(first, pair[1][key]);
    assert.deepEqual(Object.keys(first).sort(), kind === 'offline' ? fields : [...fields, ...ids].sort());
    for (const field of fields) assert.match(first[field], /^[a-f0-9]{64}$/);
    if (kind === 'offline') {
      fixtures.add(first.plan);
      continue;
    }
    for (const id of ['eventId', 'fileId']) assert.match(first[id], /^[a-f0-9]{6}$/);
    assert.match(first.workspaceId, /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/);
    workspaces.add(first.workspaceId);
    assert.deepEqual(pair.map(r => r.denied), [6, 12]);
    denied += pair[0].denied + pair[1].denied;
  }
}
assert.equal(workspaces.size, 3);
assert.equal(fixtures.size, 3);

function coverage(file, groups, expected, total) {
  const ipc = JSON.parse(read(file));
  const counts = Object.values(ipc.owners);
  assert.ok(counts.every(n => Number.isSafeInteger(n) && n > 0));
  const commands = counts.reduce((a, b) => a + b, 0);
  assert.deepEqual([ipc.leases, ipc.previous, counts.length], Array(3).fill(groups));
  assert.deepEqual([commands, ipc.retired, ipc.replaced], Array(3).fill(expected));
  assert.equal(ipc.disabled, ipc.owners['tano.model-gateway']);
  assert.equal(ipc.crossGroup, commands * (counts.length - 1));
  assert.equal(ipc.product, total);
  const remaining = [...ipc.independent, ...ipc.productOnly];
  assert.equal(new Set(remaining).size, remaining.length);
  assert.equal(ipc.product, commands + remaining.length);
  return ipc;
}
const extended = coverage('ipc372.json', 16, 197, 227);
const standard = coverage('ipc373.json', 15, 191, 217);
assert.deepEqual(extended.owners, {...standard.owners, 'tano.execution':6});
assert.deepEqual(extended.executionLoss, {dropped:['duplicate','accepted'], duplicateControl:true,
  replies:0, mismatches:8, retired:3});
assert.equal(standard.executionLoss, null);

const voice = rows('voice372.jsonl');
assert.deepEqual(voice.map(r => r.phase), ['requesting', 'recording', 'transcribing']);
assert.deepEqual(rows('voice373.jsonl'), voice);
// The first probe used a boolean and did not count abort notifications.
const original = ({tracks, requests, states, timers}) => ({tracks, requests, states, timers});
assert.deepEqual(rows('voice370.jsonl'), voice.slice(0, 2).map(({phase, owner, before, restored}) =>
  ({delayed:phase === 'requesting', owner, before:original(before), restored:original(restored)})));
for (const [i, {before, restored, phase, owner}] of voice.entries()) {
  const requests = Number(phase === 'transcribing');
  assert.equal(owner, i * 2);
  assert.deepEqual(before.states, [...Array(owner).fill('idle'), phase]);
  assert.deepEqual(before.tracks, [...Array(i).fill('ended'), requests ? 'ended' : 'live']);
  assert.deepEqual(before.timers, phase === 'recording' ? [200, 70, 2000] : []);
  assert.deepEqual([before.requests, before.aborts], [requests, 0]);
  assert.deepEqual(restored, {tracks:Array(i + 1).fill('ended'), requests, aborts:requests,
    states:Array(owner + 2).fill('idle'), timers:[]});
}
function actions(records, resumed) {
  let calls = 0, groups = 0, references = 0;
  for (const [i, record] of records.entries()) {
    const row = record.coverage ?? record;
    const {before, during, retired, duringOff, revisions} = row;
    const after = resumed?.[i] ?? record;
    const missing = before.filter(key => !during.includes(key));
    assert.deepEqual(missing, retired.map(([key]) => key));
    assert.equal(missing.length, row.stale ?? row.staleAfterRestore);
    assert.equal(new Set(retired.map(([,ref]) => ref)).size, missing.length);
    references += missing.length;
    const expected = retired.flatMap(([key, ref, ...names]) => {
      assert.match(ref, /^n[1-9][0-9]*$/);
      assert.equal(names.length, new Set(names).size);
      return names.flatMap(name => [[key, name, 'stale_revision'], [ref, name, 'stale_revision']]);
    });
    if (expected.length) groups++;
    for (const [results, min] of [[duringOff, revisions[1]], [after.afterRestore, after.tree ?? revisions[2]]]) {
      assert.deepEqual(results.map(item => item.slice(0, 3)), expected);
      for (const [, , , rev] of results) {
        assert.ok(Number.isSafeInteger(rev) && rev >= min[1] && rev > revisions[0][1]);
      }
      calls += results.length;
    }
  }
  return {groups, references, calls};
}

function desktop(round, verifyTools) {
  const capture = rows('surface' + round + '.jsonl');
  const [start] = capture;
  const end = capture.at(-1);
  const stopped = capture.slice(1, 25);
  const restored = capture.slice(25, -1).reverse();
  const [restart] = rows('restart' + round + '.jsonl');
  const ids = stopped.map(r => r.id);
  assert.equal(capture.length, 50);
  assert.equal(new Set(ids).size, 24);
  assert.deepEqual(restored.map(r => r.restored), ids);
  assert.deepEqual(restart.reopened, [...ids, 'tano.plugins', 'tano.updates'].sort());
  assert.equal(restart.revision, 49);
  assert.match(end.digest, /^[0-9a-f]{64}$/);
  assert.equal(end.digest, restart.digest);
  assert.match(start.dataHash, /^[0-9a-f]{64}$/);
  assert.equal(end.dataHash, start.dataHash);
  assert.equal(restart.dataHash, start.dataHash);
  assert.deepEqual([end.errors, restart.errors], [[], []]);
  assert.equal(Object.keys(start.initial).length, 14);
  assert.deepEqual(end.leases.map(([id]) => id).sort(), Object.keys(start.initial).sort());
  assert.ok(end.leases.every(([,v]) => v === 'absent'));
  const registrations = stopped.reduce((n,r) => n + Object.values(r.registered).flat().length, 0);
  assert.equal(registrations, 142);
  let rejectedTools = 0;
  for (const [i, row] of stopped.entries()) {
    const next = restored[i];
    assert.equal(next.revision, 49 - i);
    assert.equal(next.nodes, row.coverage.before.length);
    if (row.id in start.initial) {
      assert.equal(next.oldLease, 'absent');
      assert.equal(next.renewal.prior, start.initial[row.id]);
      assert.ok(next.renewal.generation > next.renewal.prior);
    }
    if (verifyTools) {
      assert.deepEqual(row.retiredTools, row.registered.agentTools);
      assert.deepEqual(next.retiredTools, row.registered.agentTools);
      rejectedTools += 2 * (row.retiredTools?.length ?? 0);
    }
  }
  if (verifyTools) assert.equal(rejectedTools, 18);
  assert.deepEqual(restored.find(r => r.restored === 'tano.plans').plan,
    {fresh:true, old:'rejected', count:1, intact:true});
  const result = actions(stopped, restored);
  assert.deepEqual(result, {groups:10, references:40, calls:72});
  assert.equal(result.references, end.staleAtEnd);
  return {round, registrations, ...result, rejectedTools:verifyTools ? rejectedTools : null};
}
const browser = [374, 376, 380].map(round => {
  const result = actions(rows('actions' + round + '.jsonl').filter(r => r.id));
  assert.deepEqual(result, {groups:9, references:121, calls:404});
  return {round, ...result};
});
console.log(JSON.stringify({workspaces:workspaces.size, fields:fields.length, denied, browser,
  desktop:[desktop(376, false), desktop(379, true)],
  ipc:[standard, extended].map(({retired, replaced, crossGroup}) => ({retired, replaced, crossGroup})),
  voice:voice.map(r => r.phase)}));
