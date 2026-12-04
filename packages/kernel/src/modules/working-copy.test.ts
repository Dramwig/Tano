// SPDX-License-Identifier: Apache-2.0
import { expect, it } from 'vitest';
import { SANDBOX_LIMITS, type SandboxedModulePackage } from '../sandbox/index';
import { createWorkingCopies } from './working-copies';
import { applyEdit, encoder, filesPackage, packageFiles, readLines, textHash } from './working-copy';

const pkg: SandboxedModulePackage = {
  manifest: { id: 'test.copy', abi: 1, version: '1', origin: 'factory', domain: 'sandboxed' },
  worker: 'before\n  old value\nafter',
};

it('round-trips headless and UI source and supplies empty UI siblings', () => {
  expect(Object.keys(packageFiles(pkg))).toEqual(['manifest.json', 'worker.js']);
  expect(packageFiles(pkg)['manifest.json']).toContain('\n  "id": "test.copy",\n');
  expect(filesPackage(packageFiles(pkg))).toEqual(pkg);
  const ui = { html: '<main></main>', css: '', source: '// example' };
  expect(filesPackage(packageFiles({ ...pkg, ui }))).toEqual({ ...pkg, ui });
  expect(filesPackage({ ...packageFiles(pkg), 'ui.js': ui.source }).ui)
    .toEqual({ html: '', css: '', source: ui.source });
});

it('requires a single exact match and includes nearby numbered source when missing', async () => {
  const hash = await textHash(pkg.worker);
  expect(applyEdit(pkg.worker, 'old', 'new', hash, hash)).toMatchObject({
    ok: true, content: 'before\n  new value\nafter', context: '1\tbefore\n2\t  new value\n3\tafter',
  });
  expect(applyEdit(pkg.worker, '  old text', 'new', hash, hash)).toMatchObject({
    code: 'no_match', closest: expect.stringContaining('2\t  old value'),
  });
  expect(applyEdit('aaa', 'aa', 'b', hash, hash)).toMatchObject({ code: 'ambiguous_match' });
  expect(applyEdit(pkg.worker, 'old', 'new', 'older', hash)).toMatchObject({ code: 'base_hash_conflict', hash });
});

it('paginates by line and preserves access to extremely long lines within the byte ceiling', () => {
  const lines = Array.from({ length: 1200 }, (_, i) => `line ${i + 1}`).join('\n');
  expect(readLines(lines, 'hash')).toMatchObject({ endLine: 400, totalLines: 1200, baseHash: 'hash', nextOffset: 401 });
  expect(readLines(lines, 'hash', 100, 2000)).toMatchObject({ endLine: 1099, nextOffset: 1100 });
  expect(readLines(lines, 'hash', 1199)).toMatchObject({ text: '1199\tline 1199\n1200\tline 1200' });
  const long = '🙂\t"'.repeat(20_000);
  let column = 1;
  let rebuilt = '';
  do {
    const read = readLines(long, 'hash', 1, 1, column);
    expect(encoder.encode(JSON.stringify(read)).length).toBeLessThanOrEqual(24_000);
    rebuilt += read.text.slice(2);
    if (!read.nextColumn) break;
    expect(read.nextColumn).toBeGreaterThan(column);
    column = read.nextColumn;
  } while (column <= long.length);
  expect(rebuilt).toBe(long);
});

it('isolates private copies, evicts the least recently used and drops them when the scope aborts', async () => {
  const owner = new AbortController();
  const left = createWorkingCopies(() => pkg, owner.signal);
  const right = createWorkingCopies(() => pkg, new AbortController().signal);
  const first = left.checkout(pkg.manifest.id).copyId;
  const evicted = left.checkout(pkg.manifest.id).copyId;
  for (let count = 0; count < 6; count++) left.checkout(pkg.manifest.id);
  await left.outline(first);
  left.checkout(pkg.manifest.id);
  expect(() => left.outline(evicted)).toThrow(/evicted/);
  expect(() => right.outline(first)).toThrow(/Working cop/i);
  owner.abort();
  expect(() => left.outline(first)).toThrow(/Working cop/i);
});

it('checks size and base hash, updates identity hashes and keeps valid data after a rejected mutation', async () => {
  const copies = createWorkingCopies(() => pkg, new AbortController().signal);
  const { copyId } = copies.checkout(pkg.manifest.id);
  const first = await copies.outline(copyId);
  const { hash } = await copies.readFile(copyId, 'worker.js');
  await expect(copies.writeFile(copyId, 'worker.js', 'x')).rejects.toThrow(/baseHash/);
  await expect(copies.writeFile(copyId, 'worker.js', 'x'.repeat(SANDBOX_LIMITS.sourceBytes), hash)).rejects.toThrow(/exceeds/);
  expect(await copies.outline(copyId)).toEqual(first);
  const races = await Promise.all([
    copies.editFile(copyId, 'worker.js', 'old', 'one', hash),
    copies.editFile(copyId, 'worker.js', 'old', 'two', hash),
  ]);
  expect(races.filter(result => result.ok)).toHaveLength(1);
  expect(races).toContainEqual(expect.objectContaining({ code: 'base_hash_conflict' }));
  expect((await copies.outline(copyId)).hash).not.toBe(first.hash);
  await expect(copies.writeFile(copyId, 'ui.js', 'render()')).resolves.toMatchObject({ ok: true });
  await expect(copies.readFile(copyId, 'ui.html')).resolves.toMatchObject({ text: '1\t' });
});
