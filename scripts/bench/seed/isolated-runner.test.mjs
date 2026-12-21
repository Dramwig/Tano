// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createIsolatedRunner } from './isolated-runner.mjs';
import { limits } from './paired.mjs';

const slot = { batch: 0, id: '1'.repeat(64), version: '2'.repeat(64), environment: '3'.repeat(64) };
const expected = {
  lock:{environment:slot.environment,host:'4'.repeat(64),model:'locked',modelLock:'5'.repeat(64),pricing:'6'.repeat(64)},
  task:{batch:slot.batch,id:slot.id,goalDigest:'7'.repeat(64),assertionsDigest:'8'.repeat(64)},
};
const receipt = { receipt: '4'.repeat(64), outcome: 'pass', manualPatch: false, violation: false,
  identities: Array.from('abcdef1',c=>c.repeat(64)), regression: false, requests: 2, tools: 1, tokens: 10, retries: 0, elapsedMs: 1, microUSD: 5, recoveries: 0 };
const marker = 'never-export-test-marker';
const prelude = `
import { appendFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
appendFileSync('count', '1');
let line = '';
for await (const part of process.stdin) line += part;
const input = JSON.parse(line);
const receipt = { ...${JSON.stringify(receipt)}, dispatch:input.dispatch };
console.error('${marker}');
`;
async function fixture(body, check) {
  const cwd = await mkdtemp(join(tmpdir(), 'c9 runner '));
  try {
    const entry = join(cwd, 'evaluator.mjs');
    await writeFile(entry, prelude + body);
    const entryDigest = createHash('sha256').update(prelude + body).digest('hex');
    await check(createIsolatedRunner({ entry, cwd, entryDigest, expected }), cwd);
  } finally { await rm(cwd, { force: true, recursive: true, maxRetries: 5 }); }
}
const run = (body, check) => fixture(body, check);
it('sends only the reserved slot, budget and registered commitments, and charges observed wall time', async () => {
  await run(`
    if (!/^[a-f0-9]{64}$/.test(input.dispatch)) process.exit(3);
    if (input.deadlineMs - input.stopWorkMs !== 5000 || input.stopWorkMs <= Date.now()) process.exit(4);
    delete input.dispatch;
    delete input.stopWorkMs;
    delete input.deadlineMs;
    if (JSON.stringify(input) !== ${JSON.stringify(JSON.stringify({slot,limits,expected}))} ||
        process.env.NODE_OPTIONS || process.env.PATH) process.exit(2);
    setTimeout(() => console.log(JSON.stringify(receipt)), 40);
  `, async evaluate => {
    const row = await evaluate(slot, limits);
    expect(row.elapsedMs).toBeGreaterThanOrEqual(35);
    expect({ ...row, elapsedMs: 1 }).toEqual(receipt);
  });
}, 15000);

it('rejects diagnostic contamination and nonzero exits without logging, exposing or retrying', async () => {
  for (const body of [
    `console.log('${marker}');`,
    `console.log(JSON.stringify({ ...receipt, extra: '${marker}' }));`,
    `console.log(JSON.stringify(receipt)); process.exitCode = 3;`,
    `console.log('${marker}'.repeat(10000)); setInterval(() => {}, 500);`,
  ]) await run(body, async (evaluate, cwd) => {
    const error = await evaluate(slot, { ...limits, elapsedMs: 6000 }).catch(e => e);
    expect(error).toBeInstanceOf(Error);
    expect(error.stack + JSON.stringify(error)).not.toContain(marker);
    expect(await readFile(join(cwd, 'count'), 'utf8')).toBe('1');
  });
}, 30000);

it('rejects extra slot data and retry budgets before launching', async () => {
  await run('', async (evaluate, cwd) => {
    await expect(evaluate({ ...slot, id:'a'.repeat(64) },limits)).rejects.toMatchObject({code:'CONFIG'});
    await expect(evaluate({ ...slot, batch:1 },limits)).rejects.toMatchObject({code:'CONFIG'});
    await expect(evaluate({ ...slot, prompt: marker }, limits)).rejects.toMatchObject({ code: 'CONFIG' });
    await expect(evaluate(slot, { ...limits, retries: 1 })).rejects.toMatchObject({ code: 'CONFIG' });
    await expect(readFile(join(cwd, 'count'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

it('kills a blocked evaluator and its descendant even after a plausible verdict', async () => {
  await run(`
    const descendant = spawn(process.execPath, ['-e', \`
      const fs = require('node:fs');
      fs.writeFileSync('descendant', String(process.pid));
      setInterval(() => fs.appendFileSync('beats', 'x'), 30);
    \`], { stdio: 'ignore', windowsHide: true });
    console.log(JSON.stringify(receipt));
    setInterval(() => {}, 500);
  `, async (evaluate, cwd) => {
    await expect(evaluate(slot, { ...limits, elapsedMs: 4000 })).rejects.toMatchObject({ code: 'TIMEOUT' });
    const beats = await readFile(join(cwd, 'beats'), 'utf8');
    expect(beats.length).toBeGreaterThan(0);
    await delay(300);
    expect(await readFile(join(cwd, 'beats'), 'utf8')).toBe(beats);
    expect(await readFile(join(cwd, 'count'), 'utf8')).toBe('1');
  });
}, 10000);

it('refuses a changed entry before a single instruction in the replacement runs', async () => {
  await run('console.log(JSON.stringify(receipt));', async (evaluate, cwd) => {
    await writeFile(join(cwd,'evaluator.mjs'), prelude + 'console.log(JSON.stringify(receipt)); // changed');
    await expect(evaluate(slot, limits)).rejects.toMatchObject({code:'EXIT'});
    await expect(readFile(join(cwd,'count'))).rejects.toMatchObject({code:'ENOENT'});
  });
}, 15000);

it('rejects a replayed verdict even for the same task, model and limits', async () => {
  await run(`
    const { existsSync, readFileSync } = await import('node:fs');
    if (!existsSync('saved')) writeFileSync('saved',JSON.stringify(receipt));
    console.log(readFileSync('saved','utf8'));
  `, async evaluate => {
    expect((await evaluate(slot,limits)).receipt).toEqual(receipt.receipt);
    await expect(evaluate(slot,limits)).rejects.toMatchObject({code:'INVALID'});
  });
}, 20000);
