// SPDX-License-Identifier: Apache-2.0
// One-time initialization only. Never recreate or overwrite an existing ledger.
import { createHash } from 'node:crypto';
import { lstat, open } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import assert from 'node:assert/strict';

const args = process.argv.slice(2);
assert.equal(process.platform, 'win32');
assert.equal(args.length, 2, 'Expected approved cap and prior charges including holds in micro-CNY');
assert.ok(args.every(v => /^(0|[1-9][0-9]*)$/.test(v) && Number.isSafeInteger(Number(v))));
const [cap, prior] = args.map(Number);
assert.ok(cap > 0 && prior <= cap);
assert.ok(process.env.LOCALAPPDATA && isAbsolute(process.env.LOCALAPPDATA));
const root = join(process.env.LOCALAPPDATA, 'app.tano.seed.review');
assert.ok((await lstat(root)).isDirectory(), 'Run the isolated desktop reviewer first');
const base = join(root, 'deepseek-budget-v1.');
const data = JSON.stringify({ event: 'Open', cap, prior }) + '\n';
const digest = createHash('sha256').update(data).digest();
async function createOnce(path, bytes) {
  const file = await open(path, 'wx', 0o600);
  try {
    await file.writeFile(bytes);
    await file.sync();
  } finally {
    await file.close();
  }
}
for (const ext of ['jsonl', 'head']) {
  await lstat(base + ext).then(() => { throw Error('Existing budget file. Refusing to initialize.'); },
    error => { if (error.code !== 'ENOENT') throw error; });
}
await createOnce(base + 'jsonl', data);
await createOnce(base + 'head', digest);
console.log(JSON.stringify({ cap, prior, sha256: digest.toString('hex') }));
