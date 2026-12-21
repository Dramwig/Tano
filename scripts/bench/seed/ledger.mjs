// SPDX-License-Identifier: Apache-2.0
// Trusted evaluator only. Keep this single file in evaluator-owned application
// data, inaccessible to the candidate. Never derive the path from task data.
import { createHash } from 'node:crypto';
import { closeSync, lstatSync, openSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { freezeDigest, limits, schedule } from './paired.mjs';

const hash = obj => createHash('sha256').update(JSON.stringify(obj)).digest('hex');
const valid = value => Number.isSafeInteger(value) && value >= 0;
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const fits = (sample, expected) => Object.entries(expected).every(([k, v]) => sample?.[k] === v);
const metrics = [...Object.keys(limits), 'recoveries'];
const flags = ['manualPatch', 'regression', 'violation'];
const outcomes = ['pass', 'fail', 'over-budget', 'version-change', 'test-error'];

function check(ok) {
  if (!ok) throw new Error('Ledger rejected inconsistent or uncertain evidence');
}

// Only these primitive values are written. The receipt must be the digest of
// independently retained evidence. This ledger does not authenticate invoices.
function verdict(row, identities) {
  const data = Object.fromEntries(['receipt', 'outcome', ...flags, ...metrics].map(k => [k, row[k]]));
  check(digest(data.receipt) && !/^0+$/.test(data.receipt) && outcomes.includes(data.outcome) &&
    flags.every(k => typeof data[k] === 'boolean') && metrics.every(k => valid(data[k])) &&
    (data.outcome !== 'pass' || (data.tokens > 0 && data.requests > 0 && data.elapsedMs > 0)));
  if (identities) {
    check(Array.isArray(row.identities) && row.identities.length === 1 + 3 * data.requests &&
      (data.outcome !== 'pass' || (data.requests >= 2 && data.tools > 0)));
    data.identities = row.identities.map(key=>{
      check(digest(key) && !/^0+$/.test(key) && !identities.has(key));
      identities.add(key);
      return key;
    });
  }
  return data;
}

export function createLedger(path, protocol, frozen, budget) {
  return connect(path, protocol, frozen, budget, true);
}

export function openLedger(path, protocol, frozen, budget) {
  return connect(path, protocol, frozen, budget, false);
}

function connect(path, protocol, frozen, { capMicroUSD, priorMicroUSD }, create) {
  const snapshot = structuredClone(protocol);
  check(isAbsolute(path) && digest(frozen) && freezeDigest(snapshot) === frozen);
  check(valid(capMicroUSD) && capMicroUSD > 0 && capMicroUSD <= 1_000_000_000 &&
    valid(priorMicroUSD) && priorMicroUSD <= capMicroUSD);
  const slots = schedule(snapshot);
  const root = hash(['tano.paired-ledger/1', frozen, capMicroUSD, priorMicroUSD]);
  const slotHashes = slots.map((slot, index) => hash([root, index, slot]));
  // Separate creation from reopening. A missing or truncated file cannot
  // silently initialize a fresh budget after a crash.
  if (create) closeSync(openSync(path, 'wx', 0o600));
  const file = lstatSync(path);
  check(file.isFile() && file.nlink === 1 && (create || file.size > 0));
  const db = new DatabaseSync(path);
  let own;
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      db.exec('COMMIT');
      return value;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }

  // Reconcile the entire bounded schedule before authorizing another slot.
  // A chain detects accidental edits, not malicious replacement of the database.
  function inspect(collect = false) {
    const header = db.prepare('SELECT root, head FROM binding').all();
    check(header.length === 1 && header[0].root === root);
    let head = root, spent = priorMicroUSD, settled = 0, pending = false, halted = false;
    const receipts = new Set();
    const identities = snapshot.reservedIdentities && new Set(snapshot.reservedIdentities);
    const entries = [];
    for (const item of db.prepare('SELECT * FROM dispatch ORDER BY idx').all()) {
      check(!pending && !halted && item.idx === settled && item.slot === slotHashes[settled] &&
        item.reserved === limits.microUSD && spent + item.reserved <= capMicroUSD);
      head = hash([head, item.slot, item.reserved]);
      if (item.data === null) {
        check(item.receipt === null);
        pending = true;
        continue;
      }
      const row = verdict(JSON.parse(item.data),identities);
      check(item.receipt === row.receipt && !receipts.has(row.receipt) && JSON.stringify(row) === item.data);
      receipts.add(row.receipt);
      head = hash([head, row]);
      if (collect) entries.push(Object.freeze({ index: item.idx, slotHash: item.slot, ...row }));
      settled++;
      spent += row.microUSD;
      check(valid(spent));
      halted = row.violation || ['version-change', 'test-error'].includes(row.outcome) ||
        row.microUSD > limits.microUSD;
    }
    check(header[0].head === head);
    return { head, spent, settled, pending, halted, receipts, identities, entries };
  }

  try {
    db.exec('PRAGMA busy_timeout=3000; PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL;');
    if (create) transaction(() => {
      db.exec('CREATE TABLE binding(root TEXT NOT NULL, head TEXT NOT NULL) STRICT;' +
        'CREATE TABLE dispatch(idx INTEGER PRIMARY KEY, slot TEXT NOT NULL UNIQUE, ' +
        'reserved INTEGER NOT NULL, receipt TEXT UNIQUE, data TEXT) STRICT;');
      db.prepare('INSERT INTO binding VALUES (?, ?)').run(root, root);
    });
    transaction(inspect);
  } catch (error) {
    db.close();
    throw error;
  }

  function verify(intent, index) {
    check(index < slots.length && fits(intent, { ...slots[index], index, frozen }) &&
      fits(intent.limits, limits));
  }

  function reserve(intent) {
    const index = transaction(() => {
      const { settled, pending, halted, spent, head } = inspect();
      check(!pending && !halted && own === undefined);
      verify(intent, settled);
      check(spent + limits.microUSD <= capMicroUSD);
      const slot = slotHashes[settled];
      db.prepare('INSERT INTO dispatch(idx, slot, reserved) VALUES (?, ?, ?)').run(settled, slot, limits.microUSD);
      db.prepare('UPDATE binding SET head=?').run(hash([head, slot, limits.microUSD]));
      return settled;
    });
    // Only the live owner can settle. A reopened handle can inspect a pending
    // reservation but cannot infer whether execution occurred or clear the hold.
    own = index;
    return true;
  }

  function settle(intent, row) {
    const owner = own;
    own = undefined; // A failed settlement is uncertain too. Never auto-retry.
    return transaction(() => {
      const { settled, pending, head, receipts, identities, spent } = inspect();
      check(pending && owner === settled);
      verify(intent, settled);
      check(fits(row, slots[settled]));
      const data = verdict(row,identities);
      check(!receipts.has(data.receipt) && valid(spent + data.microUSD));
      const result = db.prepare('UPDATE dispatch SET receipt=?, data=? WHERE idx=? AND data IS NULL')
        .run(data.receipt, JSON.stringify(data), settled);
      check(result.changes === 1);
      db.prepare('UPDATE binding SET head=?').run(hash([head, data]));
      return true;
    });
  }

  function status() {
    return transaction(() => {
      const { settled, pending, halted, spent, head } = inspect();
      const reservedMicroUSD = pending ? limits.microUSD : 0;
      return Object.freeze({ frozen, head, capMicroUSD, priorMicroUSD, settled, pending, halted,
        spentMicroUSD: spent, reservedMicroUSD, remainingMicroUSD: capMicroUSD - spent - reservedMicroUSD });
    });
  }
  // For independent receipt reconciliation only. No dispatch/retry authority.
  function settlements() {
    return transaction(() => Object.freeze(inspect(true).entries));
  }
  return Object.freeze({ reserve, settle, status, settlements, close: () => db.close() });
}
