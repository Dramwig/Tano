// SPDX-License-Identifier: Apache-2.0
// Offline receipt audit, independent of the product, guest and Python harness.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const root = new URL('../../../../', import.meta.url);
const folder = new URL('docs/architecture/workbench/evidence/review/power/', root);
const sha = data => createHash('sha256').update(data).digest('hex');
const files = {};
function read(path) {
  const bytes = readFileSync(new URL(path, folder));
  files[path] = sha(bytes);
  return bytes.toString('utf8');
}
const lines = path => read(path).trim().split(/\r?\n/).map(line => JSON.parse(line));
const store = sha(readFileSync(new URL('crates/tano-native/src/profiles/mod.rs', root)));
const runner = sha(readFileSync(new URL('run.py', import.meta.url)));
const versions = {
  stable: '6ed145e6dec1a6b156ef77ba261795a64fbb83fda53ae021b2192bf2aeeb7fb1',
  dev: '513b53b620c54570a9e612fdb71a12ba63bc889e55da24a0970319690c470e2a',
};
const baseline = readFileSync(new URL(
  'packages/distro-docs/src/kernel-host/factory/__fixtures__/w35-distro-baseline.json', root
), 'utf8').replaceAll('\r\n', '\n');
assert.equal(sha(baseline), '0b415577aca52d92ecacb1eeb28ac103a977dcb593c11c536bb1b5fa91cc68c6');
const original = JSON.parse(baseline).manifests.workbench.modules.filter(
  m => !m.platforms || m.platforms.includes('web'));
assert.equal(original.length, 39);

function migration(channel) {
  const source = JSON.parse(read(channel + '.json'));
  assert.equal(source.channel, channel);
  assert.equal(source.sourceHash, versions[channel]);
  const scenarios = ['session', 'empty', 'manual', 'disabled', 'domain-change'];
  if (channel === 'dev') scenarios.push('explicit-off', 'explicit-on');
  assert.deepEqual(source.profiles.map(p => p.scenario), scenarios);
  for (const { text, digest, scenario } of source.profiles) {
    assert.equal(sha(text), digest);
    const doc = JSON.parse(text);
    assert.deepEqual([doc.version, doc.distroId, doc.revision, doc.currentId, doc.previousHash],
      [1, 'tano.document-workbench', 1, 'upgrade', null]);
    assert.equal(doc.profiles.length, 1);
    const [p] = doc.profiles;
    assert.equal(p.id, doc.currentId);
    assert.deepEqual(p.selection, { version: 1, distroId: doc.distroId, suites: [], modules: {} });
    const flags = Object.fromEntries(original.map(m => [m.id, m.enabledByDefault]));
    flags['tano.execution'] = channel === 'dev' && scenario !== 'explicit-off';
    if (scenario === 'manual') {
      flags['tano.editor.markdown'] = true;
      for (const key of ['plans','assistant','templates']) flags['tano.' + key] = false;
    }
    if (scenario === 'disabled') flags['tano.editor.chinese-input'] = false;
    if (scenario === 'domain-change') flags['tano.folder-home'] = false;
    flags['tano.models'] = true;
    for (const key of ['agent-harness','session','models-extensions']) flags['tano.' + key] = flags['tano.assistant'];
    assert.deepEqual(p.upgradeSnapshot, flags);
  }
  const [{ builds }, ...events] = lines('session-' + channel + '.jsonl');
  assert.deepEqual(builds, [versions[channel], source.targetHash]);
  assert.equal(events.length, 14);
  for (const lang of ['zh-cn', 'en-us']) {
    const rows = events.filter(e => e.locale === lang);
    assert.equal(rows.length, 7);
    assert.deepEqual(rows.filter(e => e.lateEdit === 'preserved').map(e => e.reviewed), [false, true]);
    assert.deepEqual(rows.filter(e => e.rendererCrash === true).map(e => e.boundary), ['staged', 'published']);
    assert.equal(rows.filter(e => e.conflict === 'reported').length, 1);
    assert.deepEqual(rows.filter(e => e.phase).map(e => e.phase), ['migrated', 'restarted']);
    const expected = rows.find(e => e.phase === 'migrated').expected;
    assert.equal(expected.workspace, 'demo-' + lang);
    assert.ok(expected.file);
    for (const e of rows) {
      if (e.phase || e.rendererCrash) assert.deepEqual(e.expected, expected);
      if (e.phase) assert.deepEqual(e.actual, expected);
      if (e.rendererCrash || e.conflict) assert.equal(e.head, source.profiles[0].digest);
    }
  }
  return source;
}

const dev = migration('dev'), stable = migration('stable');
assert.equal(dev.targetHash, stable.targetHash);
const switches = lines('switch363.jsonl');
assert.equal(switches.length, dev.profiles.length + stable.profiles.length);
for (const source of [dev, stable]) {
  const cases = switches.filter(row => row.channel === source.channel);
  assert.deepEqual(cases.map(row => row.scenario), source.profiles.map(p => p.scenario));
  for (const [index, row] of cases.entries()) {
    assert.equal(row.initial, source.profiles[index].digest);
    assert.equal(row.cancelled, true);
    assert.equal(row.reloaded, true);
    assert.equal(row.states.length, 3);
    assert.equal(new Set(row.states).size, 1);
    assert.match(row.states[0], /^[a-f0-9]{64}$/);
    assert.ok(row.declined.every(id => ['tano.folder-home', 'tano.editor.chinese-input'].includes(id)));
    assert.equal(row.rollback, row.scenario === 'session');
    if (row.rollback) assert.ok(row.declined.includes('tano.folder-home'));
    assert.deepEqual(row.revisions, [3, 4, 5]);
    const pointers=[row.initial, row.prepared, row.copy, row.edited, row.switched];
    assert.equal(new Set(pointers).size, 5);
    for (const hash of [...pointers, row.original]) assert.match(hash, /^[a-f0-9]{64}$/);
  }
}
const matrix = {};
const fixed = ['1f958eb008f89e2ce7022a8bd20b8e06e13f72d5a979d452e9cd640e13daaee7',
  '77e09c0c4dbeb40e5437af03795a1cc9c13afb9c31157636fdd1c96e30a48b49'];
for (const [name, source] of Object.entries({ run355: null, pair356: null, dev356: dev, stable356: stable })) {
  const [meta, ...rows] = lines(name + '.jsonl');
  assert.equal(meta.store, store);
  assert.equal(meta.runner, name === 'run355' ?
    'd8257df0e9164d2784b7a4d4b51778450cd0f220ddd12af1657f2a41d9e9c4a1' : runner);
  if (source) assert.equal(meta.profiles, files[source.channel + '.json']);
  const heads = source ? source.profiles.map(p => p.digest) : fixed;
  const width = source ? 12 : 16;
  assert.equal(rows.length, width * heads.length);
  for (const [i, row] of rows.entries()) {
    assert.equal(row.case, i);
    assert.equal(row.head, heads[Math.floor(i / width)]);
    assert.equal(row.dirtyAfterKill, true);
    assert.equal(row.cleanAfterRecovery, true);
    assert.equal(typeof row.committed, 'boolean');
    if (i % width !== 6) assert.equal(row.committed, i % width > 6);
  }
  const committed = rows.filter(row => row.committed).length;
  matrix[name] = { total: rows.length, committed, retried: rows.length - committed,
    renamePending: rows.filter(row => row.case % width === 6 && !row.committed).length };
}
console.log(JSON.stringify({ scope: 'offline receipt consistency', files, store, runner,
  cancelledAndReopened: switches.length, deniedAndRolledBack: switches.filter(r => r.rollback).length,
  target: dev.targetHash, flags: (dev.profiles.length + stable.profiles.length) * 43, matrix }, null, 2));
