// SPDX-License-Identifier: Apache-2.0
import { expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createLedger, openLedger } from './ledger.mjs';
import { freezeDigest, limits, runPaired, schedule } from './paired.mjs';

const id = n => n.toString(16).padStart(64, '0');
const protocol = { environment: id(100), workers: [201,202,203].map(id), versions: [101, 102, 103].map(id),
  batches: [0, 1].map(b => Array.from({ length: 30 }, (_, i) => ({ id: id(b*30+i),
    kind: ['persistence', 'orchestration', 'recovery'][i%3] }))) };
const frozen = freezeDigest(protocol);
const slots = schedule(protocol);
const intent = index => ({ ...slots[index], index, frozen, limits });
const row = index => ({ ...slots[index], receipt: id(200 + index), outcome: 'pass', regression: false,
  violation: false, manualPatch: false, requests: 1, tools: 0, tokens: 3, elapsedMs: 1,
  retries: 0, recoveries: 0, microUSD: 100 });
const budget = { capMicroUSD: 360_000_000, priorMicroUSD: 123 };
function pathFor(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tano-ledger-'));
  t.onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'fees.sqlite');
}

it('settles the complete synthetic paired schedule and stores only opaque verdicts', async t => {
  const path = pathFor(t);
  const ledger = createLedger(path, protocol, frozen, budget);
  let n = 0;
  try {
    const result = await runPaired(protocol, frozen, {
      ...ledger, runIsolated: async () => ({ ...row(n++), prompt: 'private input', key: 'test-secret' }),
    });
    expect(result.totals.microUSD).toBe(18_000);
    expect(ledger.status()).toMatchObject({ settled: 180, pending: false, spentMicroUSD: 18_123 });
  } finally { ledger.close(); }
  const data = readFileSync(path);
  for (const text of ['private input', 'test-secret', protocol.environment, slots[0].id])
    expect(data.includes(text)).toBe(false);
  const again = openLedger(path, protocol, frozen, budget);
  try {
    expect(again.status().settled).toBe(180);
    expect(again.settlements()).toHaveLength(180);
    expect(again.settlements()[179]).toMatchObject({ index: 179, receipt: row(179).receipt, microUSD: 100 });
    expect(again.settlements()[179]).not.toHaveProperty('id');
    expect(() => again.reserve(intent(0))).toThrow();
  } finally { again.close(); }
});

it('serializes competing handles and rejects replay, out-of-order slots and reused receipts', t => {
  const path = pathFor(t);
  const a = createLedger(path, protocol, frozen, budget);
  const b = openLedger(path, protocol, frozen, budget);
  try {
    expect(() => a.reserve(intent(1))).toThrow();
    expect(() => a.reserve({ ...intent(0), limits: { ...limits, microUSD: 1 } })).toThrow();
    expect(a.reserve(intent(0))).toBe(true);
    expect(() => b.reserve(intent(0))).toThrow();
    expect(() => b.settle(intent(0), row(0))).toThrow();
    expect(a.settle(intent(0), row(0))).toBe(true);
    expect(() => a.settle(intent(0), row(0))).toThrow();
    expect(() => b.reserve(intent(0))).toThrow();
    expect(b.reserve(intent(1))).toBe(true);
    expect(() => b.settle(intent(1), { ...row(1), receipt: row(0).receipt })).toThrow();
    expect(() => b.settle(intent(1), row(1))).toThrow();
    expect(a.status()).toMatchObject({ settled: 1, pending: true, reservedMicroUSD: limits.microUSD });
  } finally { a.close(); b.close(); }
});

it('retains an unresolved reservation across abrupt process termination', t => {
  const path = pathFor(t);
  const script = "import {createLedger} from " + JSON.stringify(new URL('./ledger.mjs', import.meta.url).href) +
    "; const [path, protocol, frozen, budget, intent] = JSON.parse(process.argv[1]);" +
    "createLedger(path,protocol,frozen,budget).reserve(intent); process.exit(75);";
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script,
    JSON.stringify([path, protocol, frozen, budget, intent(0)])], { windowsHide: true });
  expect(child.status, String(child.stderr)).toBe(75);
  expect(() => createLedger(path, protocol, frozen, budget)).toThrow();
  const ledger = openLedger(path, protocol, frozen, budget);
  try {
    expect(ledger.status()).toMatchObject({ settled: 0, pending: true, reservedMicroUSD: limits.microUSD });
    expect(() => ledger.settle(intent(0), row(0))).toThrow();
    expect(() => ledger.reserve(intent(0))).toThrow();
    expect(() => ledger.reserve(intent(1))).toThrow();
  } finally { ledger.close(); }
});

it('admits only one dispatch from simultaneous independent Node processes', async t => {
  const path = pathFor(t);
  createLedger(path, protocol, frozen, budget).close();
  const script = "import {openLedger} from " + JSON.stringify(new URL('./ledger.mjs', import.meta.url).href) +
    "; const [path, protocol, frozen, budget, intent] = JSON.parse(process.argv[1]);" +
    "const ledger = openLedger(path, protocol, frozen, budget);" +
    "process.stdin.once('data', () => { try { ledger.reserve(intent); } catch { process.exitCode=76; }" +
    "finally { ledger.close(); } }); process.stdout.write('ready');";
  const children = Array.from({ length: 3 }, () => spawn(process.execPath, ['--input-type=module', '-e', script,
    JSON.stringify([path, protocol, frozen, budget, intent(0)])], { windowsHide: true }));
  const pending = children.map(child => new Promise(resolve => child.on('close', resolve)));
  try {
    await Promise.all(children.map(child => new Promise((resolve, reject) => {
      child.once('error', reject);
      child.stdout.once('data', resolve);
      child.once('close', () => reject(new Error('Failed to open concurrent ledger')));
    })));
    for (const child of children) child.stdin.end('go');
    expect((await Promise.all(pending)).sort()).toEqual([0, 76, 76]);
  } finally {
    for (const child of children) if (child.exitCode === null) child.kill();
    await Promise.all(pending);
  }
  const ledger = openLedger(path, protocol, frozen, budget);
  try { expect(ledger.status()).toMatchObject({ settled: 0, pending: true }); }
  finally { ledger.close(); }
});

it('fails closed on mismatched slots, missing charges, and malformed receipts', t => {
  for (const change of [{ id: slots[4].id }, { version: slots[1].version }, { microUSD: null },
    { receipt: 'not-a-digest' }, { microUSD: -1 }, { microUSD: 0.25 }]) {
    const ledger = createLedger(pathFor(t), protocol, frozen, budget);
    try {
      ledger.reserve(intent(0));
      expect(() => ledger.settle(intent(0), { ...row(0), ...change })).toThrow();
      expect(ledger.status()).toMatchObject({ pending: true, settled: 0 });
      expect(() => ledger.reserve(intent(1))).toThrow();
    } finally { ledger.close(); }
  }
});

it('binds cost authority and protocol and rejects missing files and damaged history', t => {
  const path = pathFor(t);
  expect(() => openLedger(path, protocol, frozen, budget)).toThrow();
  for (const wrong of [{ capMicroUSD: 1_000_000_001 }, { priorMicroUSD: null }, { priorMicroUSD: -1 }])
    expect(() => createLedger(path, protocol, frozen, { ...budget, ...wrong })).toThrow();
  const ledger = createLedger(path, protocol, frozen, budget);
  ledger.reserve(intent(0));
  ledger.settle(intent(0), row(0));
  ledger.close();
  const other = { ...protocol, environment: id(900) };
  expect(() => openLedger(path, other, freezeDigest(other), budget)).toThrow();
  expect(() => openLedger(path, protocol, frozen, { ...budget, priorMicroUSD: 0 })).toThrow();
  const db = new DatabaseSync(path);
  db.exec('DELETE FROM dispatch');
  db.close();
  expect(() => openLedger(path, protocol, frozen, budget)).toThrow();
});

it('requires the full slot allowance, not the expected charge', t => {
  const ledger = createLedger(pathFor(t), protocol, frozen, { priorMicroUSD: 200, capMicroUSD: limits.microUSD + 200 });
  try {
    ledger.reserve(intent(0));
    expect(ledger.status().remainingMicroUSD).toBe(0);
    ledger.settle(intent(0), row(0));
    expect(() => ledger.reserve(intent(1))).toThrow();
  } finally { ledger.close(); }
});

it.each([{ microUSD: 2_000_001 }, { violation: true }, { outcome: 'test-error' }, { outcome: 'version-change' }])(
  'records an actual overage or stop before blocking further work %j', t => {
    // Vitest supplies the test case as the first argument for it.each.
    const dir = mkdtempSync(join(tmpdir(), 'tano-ledger-'));
    const path = join(dir, 'fees.sqlite');
    const ledger = createLedger(path, protocol, frozen, budget);
    try {
      ledger.reserve(intent(0));
      ledger.settle(intent(0), { ...row(0), ...t });
      expect(ledger.status()).toMatchObject({ settled: 1, halted: true, spentMicroUSD: 123 + (t.microUSD ?? 100) });
      expect(() => ledger.reserve(intent(1))).toThrow();
    } finally { ledger.close(); rmSync(dir, { recursive: true, force: true }); }
  },
);
