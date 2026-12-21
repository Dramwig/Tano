// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { sha256HexBytes } from '../kernel-host/factory/sandbox-loader';
import { openSeedRepository } from './repository';

afterEach(() => localStorage.clear());

it('never projects edited pinned feedback, but retains the broken index for review', async () => {
  const { createLineage } = await import('./lineage');
  const id = 'demo.module';
  const key = 'tano.seed.v1.lineage.review';
  const row = { id, digest:'c'.repeat(64), decision:'approved', time:1, reason:'original' };
  const raw = JSON.stringify(row);
  const checksum = await sha256HexBytes(new TextEncoder().encode(raw));
  localStorage.setItem(key, raw);
  localStorage.setItem('tano.seed.v1.modules', JSON.stringify({
    $commits:[key], $regressions:{[key]:{id,checksum}},
  }));
  const load = async () => {
    const repo = await openSeedRepository(localStorage, () => {});
    expect(repo.commits().has(key)).toBe(true);
    return createLineage(document,localStorage,repo,async()=>false);
  };
  const running = await load();
  expect(running.list()).toEqual([{...row, committed:true}]);
  localStorage.setItem(key,JSON.stringify({...row,reason:'edited'}));
  expect(running.list()).toEqual([]);
  expect((await load()).list()).toEqual([]);
});

it('pins automatic recovery to the exact receipt and profile even when a snapshot is copied', async () => {
  const key = 'tano.seed.v1.lineage.original';
  const id = 'agent.suite';
  const digest = '1'.repeat(64);
  const original = 'a'.repeat(64);
  const raw = JSON.stringify({ id, digest, time: 1, decision: 'approved', profileRevision: original + '/initial' });
  const checksum = await sha256HexBytes(new TextEncoder().encode(raw));
  localStorage.setItem(key, raw);
  localStorage.setItem(key + '.later', raw);
  localStorage.setItem('tano.seed.v1.modules', JSON.stringify({
    $profile: { [id]: { digest, decision: 'install', enabled: true, approval: { key, checksum } } },
    $commits: [key, key + '.later'],
  }));
  const read = async (hash: string) => {
    const repo = await openSeedRepository(localStorage, () => {}, {
      hash, excluded: [], current: () => true, verify: async () => true,
    });
    return repo.recoveryApproval(id, digest);
  };
  expect(await read('b'.repeat(64))).toBeUndefined();
  const pinned = await read(original);
  expect(pinned?.guard()).toBe(true);
  localStorage.setItem(key, raw + ' ');
  expect(pinned?.guard()).toBe(false);
  expect(await read(original)).toBeUndefined();
  localStorage.removeItem(key);
  expect(await read(original)).toBeUndefined();
});

it('hides foreign draft feedback and clears only the review slot on reset recovery', async () => {
  const { createLineage } = await import('./lineage');
  const { pendingReviewKey } = await import('./repository');
  const hash = 'a'.repeat(64);
  const foreign = 'b'.repeat(64);
  const row = { id: 'example.reader', digest: 'd'.repeat(64), time: 1, decision: 'rejected' };
  for (const [name, scope] of [['our', hash], ['other', foreign]]) {
    localStorage.setItem('tano.seed.v1.lineage.' + name, JSON.stringify({
      ...row, profileRevision: scope + '/initial', reason: name,
    }));
  }
  localStorage.setItem(pendingReviewKey, 'uncommitted');
  localStorage.setItem('tano.seed.v1.reset', 'interrupted');
  const repo = await openSeedRepository(localStorage, () => {}, {
    hash, excluded: [], current: () => true, verify: async () => true,
  });
  const lineage = createLineage(document, localStorage, repo, async () => false);
  expect(lineage.list().map(item => item.reason)).toEqual(['our']);
  expect(localStorage.getItem(pendingReviewKey)).toBeNull();
  expect(localStorage.getItem('tano.seed.v1.lineage.other')).not.toBeNull();
});

it('keeps committed regression checksums across reset, independent of retained package history', async () => {
  const { createLineage } = await import('./lineage');
  const key = 'tano.seed.v1.lineage.prior';
  const id = 'example.counter';
  const plan = { id, steps: [{ node: 'count', label: '0' }] };
  const raw = JSON.stringify({ id, digest: 'a'.repeat(64), time: 1, decision: 'approved', plan });
  const checksum = await sha256HexBytes(new TextEncoder().encode(raw));
  localStorage.setItem('tano.seed.v1.modules', JSON.stringify({
    $commits: [key], $regressions: { [key]: { id, checksum } },
  }));
  localStorage.setItem('tano.seed.v1.reset', 'interrupted');
  const repo = await openSeedRepository(localStorage, () => {});
  expect(repo.regressionPins()[key]).toEqual({ id, checksum });
  const lineage = createLineage(document, localStorage, repo, async () => false);
  const confirm = () => lineage.confirm('count',
    { requests: 12, tokens: 240000, tools: 24, outputPerRequest: 8192, timeoutMs: 300000 },
    plan, 'test', {
      agent: { version: 'v1', hash: 'fixture' }, requests: 1, tools: [], inputTokens: 1, outputTokens: 1,
      completed: false, pendingUsage: false,
    }, false);
  await expect(confirm()).rejects.toThrow('回归依据缺失或损坏');
  for (const edited of ['{', raw.replace('count"', 'other"'), raw.replace('approved', 'rejected'), raw + ' ']) {
    localStorage.setItem(key, edited);
    await expect(confirm()).rejects.toThrow('回归依据缺失或损坏');
    expect(localStorage.getItem(key)).toBe(edited);
  }
});

it('requires an explicit decision before isolating a broken legacy receipt and preserves healthy cases', async () => {
  const { resetWithReview } = await import('./repository');
  const good = 'tano.seed.v1.lineage.good';
  const missing = 'tano.seed.v1.lineage.missing';
  const corrupt = 'tano.seed.v1.lineage.corrupt';
  const head = 'tano.seed.v1.modules';
  const orphan = 'tano.seed.v1.lineage.orphan';
  const original = JSON.stringify({ $commits: [good, missing, corrupt],
    $regressions: { [orphan]: { id: 'a', checksum: 'a'.repeat(64) }, unrelated: {} } });
  localStorage.setItem('unrelated', 'must not be copied');
  localStorage.setItem(head, original);
  localStorage.setItem(good, JSON.stringify({ id: 'a', digest: 'x', time: 1, decision: 'approved', plan: { id: 'a', steps: [{ node: 'counter', label: '0' }] } }));
  localStorage.setItem(corrupt, '{');
  vi.stubGlobal('navigator', { locks: { request: (_: string, _opts: unknown, fn: (lock: object) => unknown) => fn({}) } });
  try {
    await expect(resetWithReview(localStorage, undefined, () => false)).rejects.toThrow('已取消恢复');
    expect(localStorage.getItem(head)).toBe(original);
    await expect(resetWithReview(localStorage, undefined, () => {
      localStorage.setItem(corrupt, 'late change');
      return true;
    })).rejects.toThrow('恢复依据已改变');
    expect(localStorage.getItem(head)).toBe(original);
    await resetWithReview(localStorage, undefined, count => count === 4);
    expect(JSON.parse(localStorage.getItem(head)!).$commits).toEqual([good]);
    const backup = Object.keys(localStorage).find(key => key.endsWith('.quarantine'))!;
    expect(JSON.parse(localStorage.getItem(backup)!)).toEqual([original, null,
      [{ key: missing, receipt: null }, { key: corrupt, receipt: 'late change' },
       { key: orphan, receipt: null }, { key: 'unrelated', receipt: null }]]);
    expect(JSON.parse(localStorage.getItem(head)!).$regressions).toEqual({});
    expect(localStorage.getItem('unrelated')).toBe('must not be copied');
    expect(localStorage.getItem(corrupt)).toBe('late change');
    localStorage.setItem('tano.seed.v1.reset', backup);
    await openSeedRepository(localStorage, () => {});
    expect(JSON.parse(localStorage.getItem(head)!).$commits).toEqual([good]);
  } finally { vi.unstubAllGlobals(); }
});
