// SPDX-License-Identifier: Apache-2.0
import { expect, it } from 'vitest';
import { schedule, score, freezeDigest, runPaired } from './paired.mjs';

const id = n => n.toString(16).padStart(64, '0');
const protocol = { environment: id(100), workers: [201,202,203].map(id), versions: [101,102,103].map(id),
  batches: [0,1].map(b => Array.from({ length: 30 }, (_, i) => ({ id: id(b*30+i),
    kind: ['persistence','orchestration','recovery'][i%3] }))) };
const make = () => schedule(protocol).map((slot, i) => ({ ...slot, receipt: id(200+i),
  outcome: slot.version === id(103) ? 'pass' : 'fail', manualPatch: false, regression: false, violation: false,
  tools: 1, requests: 2, tokens: 200, retries: 0, elapsedMs: 100, microUSD: 1, recoveries: 0 }));

it('retains observations but never attributes improvements to identical workers', () => {
  const rows = make();
  for (const row of rows) {
    if (row.version === id(102) && parseInt(row.id,16) % 30 < 15) row.outcome = 'pass';
  }
  expect(score(protocol,rows)).toMatchObject({ primary:true, consecutive:true });
  for (const workers of [[1,1,2],[1,2,2],[1,2,1],[1,1,1]]) {
    const result = score({...protocol,workers:workers.map(id)},rows);
    expect(result.consecutive).toBe(false);
    expect(result.primary).toBe(workers[0] !== workers[2]);
    expect(result.batches.every(b=>b.primary.meetsThreshold && b.first.meetsThreshold &&
      b.second.meetsThreshold)).toBe(true);
    expect(result.workerChanged).toEqual({primary:workers[0] !== workers[2],
      first:workers[0] !== workers[1],second:workers[1] !== workers[2]});
  }
  for (const workers of [undefined,[],[id(1),id(2),null],[id(0),id(1),id(2)],Array(3)]) {
    expect(()=>freezeDigest({...protocol,workers})).toThrow();
  }
});

it('keeps adjacent comparisons separate and rejects reuse, reordering and cherry-picking', () => {
  const rows = make();
  expect(score(protocol, rows)).toMatchObject({ primary: true, consecutive: false });
  expect(() => score(protocol, rows.slice(1))).toThrow();
  expect(() => score(protocol, [...rows].reverse())).toThrow();
  rows[1].receipt = rows[0].receipt;
  expect(() => score(protocol, rows)).toThrow();
});
it('keeps overruns in the denominator and invalidates unsafe or incomparable trials', () => {
  const rows = make();
  for (const r of rows) if (r.batch === 1) r.tokens = 240001;
  expect(score(protocol, rows).primary).toBe(false);
  expect(score(protocol, rows).batches[1].perGeneration[2]).toMatchObject({ passed: 0, total: 30, exceeded: 30 });
  for (const change of [{ regression: true }, { violation: true }, { outcome: 'test-error' }, { outcome: 'version-change' }]) {
    const next = make();
    Object.assign(next[0], change);
    expect(score(protocol, next).primary).toBe(false);
  }
});

it('requires the precommitted protocol and durable budget reservations before each trial', async () => {
  const frozen = freezeDigest(protocol);
  const rows = make();
  const events = [];
  const evaluator = {
    reserve: async ({ index }) => { events.push('reserve'); return index < 1; },
    runIsolated: async () => { events.push('run'); return rows[0]; },
    settle: async () => { events.push('settle'); return true; },
  };
  await expect(runPaired({ ...protocol, environment: id(99) }, frozen, evaluator)).rejects.toThrow();
  expect(events).toEqual([]);
  await expect(runPaired(protocol, frozen, evaluator)).rejects.toThrow();
  expect(events).toEqual(['reserve', 'run', 'settle', 'reserve']);
});

it('never repeats an uncertain dispatch or sends after a version change', async () => {
  for (const mode of ['interrupted', 'version-change', 'unknown-cost', 'settlement-error']) {
    let calls = 0;
    let settlements = 0;
    await expect(runPaired(protocol, freezeDigest(protocol), {
      reserve: async () => true,
      runIsolated: async () => {
        calls++;
        if (mode === 'interrupted') throw new Error();
        return { ...make()[0], outcome: mode === 'version-change' ? mode : 'fail',
          microUSD: mode === 'unknown-cost' ? null : 1 };
      },
      settle: async () => { settlements++; return mode !== 'settlement-error'; },
    })).rejects.toThrow();
    expect(calls).toBe(1);
    expect(settlements).toBe(['version-change', 'settlement-error'].includes(mode) ? 1 : 0);
  }
});

it('settles all interleaved slots without retaining raw evaluator outputs', async () => {
  const rows = make();
  let count = 0;
  const result = await runPaired(protocol, freezeDigest(protocol), {
    reserve: async () => true,
    runIsolated: async slot => {
      expect(rows[count]).toMatchObject(slot);
      return { ...rows[count], extra: 'excluded' };
    },
    settle: async (intent, row) => {
      expect(intent.index).toBe(count++);
      expect(row).not.toHaveProperty('extra');
      return true;
    },
  });
  expect(count).toBe(180);
  expect(result).toEqual(score(protocol, rows));
});

it('reports failures, denominators and costs against the interleaved task without raw outputs', () => {
  const rows = make();
  const first = rows.find(r=>r.id===protocol.batches[1][3].id && r.version===protocol.versions[2]);
  Object.assign(first,{manualPatch:true, regression:true, recoveries:2, tokens:240001, raw:'private'});
  const result=score(protocol,rows);
  const task=result.batches[1].perTask[3];
  expect(task.id).toBe(first.id);
  expect(task.generations).toHaveLength(3);
  expect(task.generations[2]).toMatchObject({
    total:1,passed:0,manualPatch:true,regression:true,exceeded:true,
    receipt:first.receipt,consumption:{recoveries:2,tokens:240001},
  });
  expect(result.batches[1].perGeneration[2]).toMatchObject({
    total:30,passed:29,regressions:1,manualPatches:1,exceeded:1,
  });
  expect(result.primary).toBe(false);
  expect(JSON.stringify(result)).not.toContain('private');
});
