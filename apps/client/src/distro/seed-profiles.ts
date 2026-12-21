// SPDX-License-Identifier: Apache-2.0
import type { ProfileChange, ProfileRevision, ProfileStore } from '@tano.page/workbench/distro/composition';

const modules = 'tano.seed.v1.modules';
const reset = 'tano.seed.v1.reset';
const key = (hash: string) => modules + '.' + hash;
const branchKey = (hash: string) => 'tano.seed.v1.branch.' + hash;
function branch(storage: Storage, revision: ProfileRevision) {
  const raw = storage.getItem(branchKey(revision.hash));
  // Profiles created before per-revision installations have no attributable
  // package set. Preserve their choices without importing a global approval.
  const refs: Record<string, string> = raw === null
    ? Object.fromEntries(revision.document.profiles.map(p => [p.id, 'empty'])) : JSON.parse(raw);
  if (!refs || Array.isArray(refs) || typeof refs !== 'object' ||
      Object.values(refs).some(hash => typeof hash !== 'string' || (hash !== 'empty' && !/^[a-f0-9]{64}$/.test(hash)))) {
    throw new Error('档案安装索引损坏');
  }
  return { ...refs, [revision.current.id]: revision.hash };
}

// Committed predecessors are immutable. A new revision references the last
// snapshot until its first installation. Only local selection and package
// history are versioned. Application data, approvals and boot guards stay live.
function resolve(storage: Storage, hash: string) {
  const seen = new Set<string>();
  for (;;) {
    if (seen.has(hash)) throw new Error('种子版本链损坏');
    seen.add(hash);
    const raw = storage.getItem(key(hash));
    if (raw === null) {
      if (seen.size > 1 || storage.getItem(branchKey(hash))) throw new Error('缺少种子历史版本');
      return { hash, raw: null };
    }
    if (!raw.startsWith('@')) return { hash, raw };
    hash = raw.slice(1);
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('种子历史引用损坏');
  }
}

export function seedStorage(storage: Storage, hash: string): Storage {
  const local = (name: string) => name === modules || name === reset || name === 'tano.seed.v1.pending-review' ? name + '.' + hash : name;
  return {
    backupHead() {
      try { return resolve(storage, hash).raw; }
      catch { return storage.getItem(key(hash)); }
    },
    get length() { return storage.length; },
    key: index => storage.key(index),
    getItem: name => name === modules ? resolve(storage, hash).raw : storage.getItem(local(name)),
    setItem: (name, value) => storage.setItem(local(name), value),
    removeItem: name => storage.removeItem(local(name)),
    clear() { throw new Error('禁止清空设备存储'); },
  };
}

export function profileInstallations(storage: Storage, profiles: ProfileStore, current: () => ProfileRevision | null) {
  let staged: { base: string; raw: string | null; source: string; refs: Record<string, string>; selected: string | null; value: string } | undefined;
  let review = '';
  return {
    async readInstallations(change: ProfileChange) {
      const base = current();
      if (!base) throw new Error('缺少当前档案');
      const origin = change.op === 'rollback' ? await profiles.read(change.hash) : base;
      if (!origin) throw new Error('缺少回退版本');
      const refs = branch(storage, origin);
      const id = change.op === 'switch' ? change.id : change.op === 'copy' ? change.from : origin.current.id;
      if (!Object.hasOwn(refs, id)) throw new Error('档案缺少安装索引，不能自动选择其他版本');
      const source = refs[id];
      const active = seedStorage(storage, base.hash);
      const target = seedStorage(storage, source);
      if (active.getItem(reset) || target.getItem(reset)) throw new Error('种子正在恢复，请重新加载并预览');
      const raw = active.getItem(modules);
      const selected = change.op === 'create' || source === 'empty' ? null : target.getItem(modules);
      const value = selected && storage.getItem(key(source)) !== null
        ? '@' + resolve(storage, source).hash : selected ?? '{}';
      const read = async (store: Storage) => (await import('@tano.page/workbench/seed')).readSeedInstallations(store);
      const records = selected && selected !== '{}' ? await read(target) : [];
      const previous = raw && raw !== '{}' && selected !== raw ? await read(active) : [];
      if (selected !== null && selected !== target.getItem(modules) || raw !== active.getItem(modules)) {
        throw new Error('安装记录已改变，请刷新预览');
      }
      const describe = (items: typeof records) => items.map(m => [m.id, m.version, m.digest,
        m.enabled ? '启用' : '停用', m.history.find(h => h.digest === m.digest && h.decision === 'approved')?.permissions?.join(' ')].join(' ')).join('\n');
      review = raw !== selected && (records.length || previous.length)
        ? ['确认切换已审批的本机安装版本与能力范围？不恢复外部授权。', '当前', describe(previous), '目标', describe(records)].join('\n') : '';
      staged = { base: base.hash, raw, source, refs, selected, value };
      return { revision: JSON.stringify(staged), records };
    },
    confirm() {
      const text = review;
      review = '';
      return !text || window.confirm(text);
    },
    async stageInstallations(target: ProfileRevision) {
      const plan = staged;
      if (!plan || target.document.previousHash !== plan.base ||
          resolve(storage, plan.base).raw !== plan.raw ||
          (plan.selected !== null && resolve(storage, plan.source).raw !== plan.selected)) throw new Error('安装版本已改变');
      // A failed CAS can leave an unreachable prepared revision. A subsequent
      // attempt always stages the newly approved snapshot before publication.
      const map = JSON.stringify({ ...plan.refs, [target.current.id]: target.hash });
      storage.setItem(branchKey(target.hash), map);
      storage.setItem(key(target.hash), plan.value);
      if (storage.getItem(branchKey(target.hash)) !== map || storage.getItem(key(target.hash)) !== plan.value) throw new Error('种子版本写入失败');
    },
  };
}
