// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { packageBytes, parseSandboxPackage } from '@tano.page/kernel';
import type { ProfileChange, ProfileRevision, ProfileStore } from '@tano.page/workbench/distro/composition';
import { seedStorage, profileInstallations } from './seed-profiles';

afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });
const key = 'tano.seed.v1.modules';
const id = 'example.reader';
const hash = (n: number) => n.toString(16).padStart(64, '0');
const selection = { version: 1, suites: [], modules: {}, distroId: 'test' } as const;
function fixture() {
  const revisions = new Map<string, ProfileRevision>();
  const profiles = { read: async (key: string) => revisions.get(key) } as ProfileStore;
  let active: ProfileRevision;
  const host = profileInstallations(localStorage, profiles, () => active);
  function next(id: string) {
    const current = { id, name: id, selection };
    const revision = revisions.size + 1;
    return { current, hash: hash(revision), document: { version: 1, distroId: 'test', currentId: id, profiles: [current],
      previousHash: active?.hash ?? null, revision } } as ProfileRevision;
  }
  function commit(target: ProfileRevision) { active = target; revisions.set(active.hash, active); }
  commit(next('a'));
  async function apply(change: ProfileChange, targetId: string) {
    await host.readInstallations(change);
    if (!host.confirm()) return false;
    const target = next(targetId);
    await host.stageInstallations(target);
    commit(target);
    return true;
  }
  return { host, apply, active: () => active.hash, storage: () => seedStorage(localStorage, active.hash) };
}

async function install(storage: Storage, version: string) {
  const pkg = parseSandboxPackage({ manifest: { id, version, domain: 'sandboxed', origin: 'user', abi: 1,
    requires: [{ name: 'app.data', optional: true }] }, worker: '' });
  const bytes = packageBytes(pkg);
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(bytes))))
    .map(b => b.toString(16).padStart(2, '0')).join('');
  const event = 'tano.seed.v1.lineage.' + digest;
  storage.setItem(event, JSON.stringify({ id, digest, decision: 'approved', time: 123, permissions: ['forged'] }));
  storage.setItem(key, JSON.stringify({ $commits: [event], $profile: { [id]: { digest } },
    [id]: [{ pkg, approvedAt: 123, bytes: bytes.length, hash: digest }] }));
}

it('restores all profile installation pointers without following the abandoned branch', async () => {
  const f = fixture();
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  await install(f.storage(), '1.0.0');
  const a1 = f.storage().getItem(key);
  await f.apply({ op: 'create', id: 'b', name: 'b', selection }, 'b');
  expect(f.storage().getItem(key)).toBe('{}');
  await install(f.storage(), '1.0.1');
  const b1 = f.storage().getItem(key);
  await f.apply({ op: 'switch', id: 'a' }, 'a');
  const earlier = f.active();
  expect(f.storage().getItem(key)).toBe(a1);
  await f.apply({ op: 'switch', id: 'b' }, 'b');
  await install(f.storage(), '1.0.2');
  const b2 = f.storage().getItem(key);
  confirm.mockReturnValueOnce(false);
  expect(await f.apply({ op: 'rollback', hash: earlier }, 'a')).toBe(false);
  expect(f.storage().getItem(key)).toBe(b2);
  await f.apply({ op: 'rollback', hash: earlier }, 'a');
  expect(f.storage().getItem(key)).toBe(a1);
  await f.apply({ op: 'switch', id: 'b' }, 'b');
  expect(f.storage().getItem(key)).toBe(b1);
  expect(confirm.mock.calls.flat().join()).toContain('app.data');
  expect(confirm.mock.calls.flat().join()).not.toContain('forged');
});

it('does not inherit a global package when the archived installation key goes missing', async () => {
  const f = fixture();
  await install(localStorage, '1.0.0');
  await f.apply({ op: 'create', id: 'b', name: 'b', selection }, 'b');
  localStorage.removeItem(key + '.' + f.active());
  expect(() => f.storage().getItem(key)).toThrow('缺少种子历史版本');
});

it('does not publish an installation change when storage fails or the staged source changes', async () => {
  const f = fixture();
  await install(f.storage(), '1.0.0');
  const base = f.active();
  const ticket = { hash: hash(2), document: { previousHash: base }, current: { id: 'a' } } as ProfileRevision;
  const change = { op: 'update', id: 'a', selection } as const;
  await f.host.readInstallations(change);
  await install(f.storage(), '1.0.1');
  await expect(f.host.stageInstallations(ticket)).rejects.toThrow('安装版本已改变');
  await f.host.readInstallations(change);
  const original = f.storage().getItem(key);
  const write = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, name: string, value: string) {
    if (name === key + '.' + ticket.hash) throw new Error('quota');
    write.call(this, name, value);
  });
  await expect(f.host.stageInstallations(ticket)).rejects.toThrow('quota');
  expect(f.active()).toBe(base);
  expect(f.storage().getItem(key)).toBe(original);
});

it('keeps a damaged reference recoverable only while its profile remains current', async () => {
  const { resetSeed } = await import('@tano.page/workbench/seed');
  const f = fixture();
  const current = f.active();
  const profile = { hash: current, excluded: [], current: () => true, verify: async () => false };
  localStorage.setItem(key + '.' + current, '@' + hash(17));
  vi.stubGlobal('navigator', { locks: { request: (_name: string, _options: unknown, run: (lock: object) => unknown) => run({}) } });
  try {
    await expect(resetSeed(f.storage(), profile)).rejects.toThrow('档案已失效');
    expect(() => f.storage().getItem(key)).toThrow('缺少种子历史版本');
    await resetSeed(f.storage(), { ...profile, verify: async () => true });
    expect(JSON.parse(f.storage().getItem(key)!)).toEqual({ $commits: [] });
    const backup = Object.keys(localStorage).find(k => k.startsWith('tano.seed.v1.reset.'))!;
    expect(JSON.parse(localStorage.getItem(backup)!)[0]).toBe('@' + hash(17));
  } finally { vi.unstubAllGlobals(); }
});

it('keeps pending reviews independent across profile revisions and resets', () => {
  const a = seedStorage(localStorage, hash(1));
  const b = seedStorage(localStorage, hash(2));
  const draft = 'tano.seed.v1.pending-review';
  a.setItem(draft, 'draft-a');
  expect(b.getItem(draft)).toBeNull();
  b.setItem(draft, 'draft-b');
  expect(a.getItem(draft)).toBe('draft-a');
  b.removeItem(draft);
  expect(a.getItem(draft)).toBe('draft-a');
  expect(localStorage.getItem(draft)).toBeNull();
});
