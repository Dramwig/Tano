// SPDX-License-Identifier: Apache-2.0
import { parseSpecification } from './evaluation';
import { INSTALL_LOCK } from '../composition/install-lock';
import { packageBytes, type ModuleVersion } from '@tano.page/kernel';
import { createKernelRepository } from '@tano.page/kernel/dom';
import { sha256HexBytes } from '../kernel-host/factory/sandbox-loader';

const keys = { modulesKey: 'tano.seed.v1.modules', bootKey: 'tano.seed.v1.boot' };
export const pendingReviewKey = 'tano.seed.v1.pending-review';
const recoveryKey = 'tano.seed.v1.reset';

/** Serialize the full approval/observation/commit across windows. A second
 * window must refresh its preview instead of replaying a queued approval. */
export async function exclusiveSeed<T>(action: () => Promise<T>): Promise<T> {
  if (!navigator.locks) throw new Error('需要支持 Web Locks 的安全上下文');
  return navigator.locks.request(INSTALL_LOCK, { ifAvailable: true }, lock => {
    if (!lock) throw new Error('另一个窗口正在修改种子，请稍后重试');
    return action();
  });
}

function finishReset(storage: Storage) {
  const marker = storage.getItem(recoveryKey);
  if (!marker) return;
  let commits: string[] = [];
  let pins: unknown;
  try {
    const records = JSON.parse(storage.getItem(keys.modulesKey) ?? '{}');
    commits = records.$commits ?? [];
    pins = records.$regressions;
  }
  catch { /* A malformed repository is preserved in the backup. */ }
  // The backup includes the exact set the user chose to quarantine. Replaying
  // the reset after a crash must not rescan or discard a different set.
  if (marker.startsWith(recoveryKey + '.') && marker.endsWith('.quarantine')) {
    const archived = JSON.parse(storage.getItem(marker) ?? 'null')?.[2];
    if (!Array.isArray(archived)) throw new Error('缺少回归记录隔离备份');
    const excluded = new Set(archived.map(row => row.key));
    commits = commits.filter(key => !excluded.has(key));
    if (pins && typeof pins === 'object') {
      pins = Object.fromEntries(Object.entries(pins).filter(([key]) => !excluded.has(key)));
    }
  }
  storage.setItem(keys.modulesKey, JSON.stringify({ $commits: Array.isArray(commits) ? commits : [], $regressions: pins }));
  storage.removeItem(pendingReviewKey);
  storage.removeItem(keys.bootKey);
  storage.removeItem(recoveryKey);
}

// Evaluation and explicit reset must agree on what constitutes a damaged
// committed receipt. A legacy entry has no checksum until a new commit.
export async function readRegression(raw: string | null, pin?: { id: string; checksum: string }) {
  if (!raw) return;
  let item, plan;
  try {
    item = JSON.parse(raw);
    plan = parseSpecification(JSON.stringify(item.plan));
  } catch { return; }
  if (plan.id !== item.id || !Number.isFinite(item.time) || typeof item.digest !== 'string' ||
      !['approved', 'rollback'].includes(item.decision)) return;
  const hash = await sha256HexBytes(new TextEncoder().encode(raw));
  if (pin !== undefined && (!pin || pin.id !== item.id || hash !== pin.checksum)) return;
  return { item, plan, hash };
}

/** Write the backup before the reset marker. Neither records nor restores a model grant. */
export function resetSeed(storage: Storage, profile?: SeedProfile) {
  return resetWithReview(storage, profile);
}

export function resetWithReview(storage: Storage, profile?: SeedProfile, confirmIsolation?: (count: number) => boolean) {
  return exclusiveSeed(async () => {
    if (profile && (!profile.current() || !await profile.verify() || !profile.current())) throw new Error('档案已失效');
    const raw = storage as Storage & { backupHead?: () => string | null };
    const head = () => typeof raw.backupHead === 'function' ? raw.backupHead() : storage.getItem(keys.modulesKey);
    const original = head();
    const archived: { key: string; receipt: string | null }[] = [];
    if (confirmIsolation) {
      let records;
      try { records = JSON.parse(original ?? '{}'); } catch { /* Preserve malformed head below. */ }
      const commits = new Set<string>(Array.isArray(records?.$commits) ? records.$commits : []);
      const keysToCheck = new Set([...commits, ...Object.keys(records?.$regressions ?? {})]);
      for (const key of keysToCheck) {
        // Corrupt index entries must never redirect a backup to unrelated storage.
        const validKey = typeof key === 'string' && key.startsWith('tano.seed.v1.lineage.');
        const receipt = validKey ? storage.getItem(key) : null;
        const pin = records.$regressions?.[key];
        if (!commits.has(key) || !validKey || !await readRegression(receipt, pin)) {
          archived.push({ key, receipt });
        }
      }
      if (archived.length && !confirmIsolation(archived.length)) throw new Error('已取消恢复，未改变回归记录');
      if (head() !== original || profile && !profile.current() ||
          archived.some(row => typeof row.key === 'string' && row.key.startsWith('tano.seed.v1.lineage.') &&
            storage.getItem(row.key) !== row.receipt)) throw new Error('恢复依据已改变，请重新核对');
    }
    const backup = recoveryKey + '.' + crypto.randomUUID() + (archived.length ? '.quarantine' : '');
    storage.setItem(backup, JSON.stringify([original, storage.getItem(keys.bootKey), ...(archived.length ? [archived] : [])]));
    storage.setItem(recoveryKey, backup);
    finishReset(storage);
  });
}

// A matching package digest alone does not authenticate a damaged approval.
// Keep legacy unpinned records readable, and never retry a failed pin as legacy.
async function installationReceipts(storage: Storage, records: Record<string, any>) {
  const observed = new Map<string, string | null>();
  const verified = new Map<string, string>();
  const valid = [];
  for (const key of new Set<string>(records.$commits ?? [])) {
    if (typeof key !== 'string' || !key.startsWith('tano.seed.v1.lineage.')) continue;
    const raw = storage.getItem(key);
    observed.set(key, raw);
    if (!raw) continue;
    let event;
    try { event = JSON.parse(raw); } catch { continue; }
    if (!Number.isFinite(event?.time) || !['approved', 'rollback'].includes(event.decision)) continue;
    const pin = records.$regressions?.[key];
    if (pin !== undefined && (!pin || pin.id !== event.id ||
        await sha256HexBytes(new TextEncoder().encode(raw)) !== pin.checksum)) continue;
    verified.set(key, raw);
    valid.push(event);
  }
  return { valid, verified, check() {
    for (const [key, raw] of observed) {
      if (storage.getItem(key) !== raw) throw new Error('审批记录已改变，请重新预览');
    }
  } };
}

/** Kernel history is one atomic value. Validate each version separately so a malformed
 * head cannot obscure the previous approved version. Never synthesize an approval. */
export async function openSeedRepository(storage: Storage, notice: (text: string) => void, profile?: SeedProfile) {
  finishReset(storage);
  const { modulesKey } = keys;
  let current = storage.getItem(modulesKey);
  function assertCurrent() {
    if (profile && !profile.current()) throw new Error('组合档案已改变，请重新加载并预览');
    if (storage.getItem(modulesKey) !== current || storage.getItem(recoveryKey)) {
      throw new Error('安装记录已改变，请重新加载并预览');
    }
  }
  const repository = createKernelRepository({
    getItem(key) { return key === modulesKey ? current : storage.getItem(key); },
    setItem(key, value) {
      assertCurrent();
      storage.setItem(key, value);
      if (key === modulesKey) current = value;
    },
  }, keys);
  const entries = JSON.parse(current ?? '{}');
  repository.bootGuard.read();
  repository.moduleStore.selectsFactory?.('agent.suite');
  repository.moduleStore.isDisabled?.('agent.suite');
  if ((entries.$commits !== undefined && (!Array.isArray(entries.$commits) ||
      entries.$commits.some((key: unknown) => typeof key !== 'string' || !key.startsWith('tano.seed.v1.lineage.')))) ||
      (entries.$changes !== undefined && !Array.isArray(entries.$changes))) throw new Error('安装元数据损坏');
  const approvals = new Map<string, Set<string>>();
  const approvalsAtBoot = await installationReceipts(storage, entries);
  const verified = approvalsAtBoot.verified;
  for (const event of approvalsAtBoot.valid) {
    if (event.decision !== 'approved') continue;
    if (!approvals.has(event.id)) approvals.set(event.id, new Set());
    approvals.get(event.id)!.add(event.digest);
  }
  const damaged: string[] = [];
  for (const id of repository.moduleStore.ids()) {
    const versions: ModuleVersion[] = [];
    if (!Array.isArray(entries[id])) throw new Error('无法解析安装记录：' + id);
    if (entries[id].length && !entries.$profile?.[id]?.digest) throw new Error('缺少安装选择记录：' + id);
    for (const entry of entries[id]) {
      try {
        const one = createKernelRepository({
          getItem: () => JSON.stringify({ [id]: [entry] }),
          setItem() { throw new Error('只读检查'); },
        });
        const [version] = one.moduleStore.history(id);
        const bytes = packageBytes(version.pkg);
        if (bytes.length !== version.bytes || await sha256HexBytes(bytes) !== version.hash) throw new Error();
        if (version.pkg.manifest.origin !== 'user' || !approvals.get(id)?.has(version.hash)) throw new Error();
        versions.push(version);
      } catch { damaged.push(id); }
    }
    entries[id] = versions;
    if (entries.$profile?.[id] && entries.$profile[id].digest !== versions[0]?.hash) {
      if (!damaged.includes(id)) throw new Error('应用档案与安装记录不一致');
      if (versions.length) select(entries, id, versions[0].hash, !repository.moduleStore.isDisabled?.(id), 'recover');
      else delete entries.$profile[id];
    }
  }
  approvalsAtBoot.check();
  if (damaged.length && current) {
    assertCurrent();
    storage.setItem(modulesKey + '.damaged.' + crypto.randomUUID(), current);
    const repaired = JSON.stringify(entries);
    storage.setItem(modulesKey, repaired);
    current = repaired;
    for (const id of new Set(damaged)) notice('已隔离损坏版本，尝试恢复已批准版本或出厂镜像：' + id);
  }
  assertCurrent();
  let intent: { id: string; hash: string; key: string; receipt: string | null; checksum: string; guard?: () => boolean } | undefined;
  function select(records: Record<string, any>, id: string, digest: string, enabled: boolean, decision: string) {
    const revision = crypto.randomUUID();
    const event = { id, digest, enabled, revision, decision, time: Date.now() };
    records.$profile = { ...records.$profile, [id]: event };
    records.$changes = [...(records.$changes ?? []), event].slice(-256);
  }
  const disabled = repository.moduleStore.isDisabled;
  // Profile choices may narrow an existing approval, never create or revive a grant.
  repository.moduleStore.isDisabled = id => !!disabled?.(id) || !!profile?.excluded.includes(id);
  function revision(): string {
    return [profile?.hash ?? 'standalone', JSON.parse(current ?? '{}').$changes?.at(-1)?.revision ?? 'initial'].join('/');
  }
  const save = repository.moduleStore.save;
  repository.moduleStore.save = (id, versions, selected) => {
    if (selected !== 'history' && selected !== 'factory') return save(id, versions, selected);
    if (selected === 'history' && (!intent || intent.id !== id || intent.hash !== versions[0]?.hash)) throw new Error('安装记录与审批不一致');
    if (selected === 'history' && profile?.excluded.includes(id)) throw new Error('当前档案已停用此模块');
    const records = JSON.parse(current ?? '{}');
    // Kernel history preserves host metadata. The commit marker and head
    // therefore become visible in exactly the same localStorage write.
    if (selected === 'factory') {
      const digest = records.$profile?.[id]?.digest;
      if (digest) select(records, id, digest, false, 'restore-factory');
    } else {
      if (intent!.receipt !== storage.getItem(intent!.key) || intent!.guard?.() === false) throw new Error('审批记录已改变，请重新预览');
      const evidence = JSON.parse(intent!.receipt ?? 'null');
      if (!intent!.key.startsWith('tano.seed.v1.lineage.') || evidence?.id !== id ||
          evidence.digest !== intent!.hash || !Number.isFinite(evidence.time) ||
          !['approved', 'rollback'].includes(evidence.decision) ||
          ((profile || evidence.profileRevision !== undefined) && evidence.profileRevision !== revision())) {
        throw new Error('审批记录已改变，请重新预览');
      }
      select(records, id, intent!.hash, true, 'install');
      records.$regressions = { ...records.$regressions, [intent!.key]: { id, checksum: intent!.checksum } };
      if (evidence.decision === 'approved' && evidence.firstCallFallback) records.$profile[id].approval = { key: intent!.key, checksum: intent!.checksum };
      records.$commits = [...(records.$commits ?? []), intent!.key];
    }
    assertCurrent();
    const next = createKernelRepository({
      getItem: () => JSON.stringify(records),
      setItem(key, value) {
        assertCurrent();
        storage.setItem(key, value);
        current = value;
      },
    }, keys);
    next.moduleStore.save(id, versions, selected);
    if (selected === 'history' && intent?.receipt) verified.set(intent.key, intent.receipt);
    intent = undefined;
  };
  return {
    ...repository, assertCurrent,
    async toggle(id: string, digest: string, confirm: (enabled: boolean) => boolean) {
      assertCurrent();
      const records = JSON.parse(current ?? '{}');
      const head = repository.moduleStore.history(id)[0];
      if (!head || head.hash !== digest || head.pkg.manifest.origin !== 'user' || head.privileged ||
          records.$profile?.[id]?.digest !== digest) throw new Error('此版本不可切换，请刷新预览');
      const disabled = new Set<string>(records.$disabledSeeds ?? []);
      const enabled = disabled.has(id);
      if (enabled && profile?.excluded.includes(id)) throw new Error('当前档案已停用此模块，请先更新组合');
      if (!confirm(enabled)) return false;
      if (enabled) disabled.delete(id);
      else disabled.add(id);
      records.$disabledSeeds = [...disabled];
      select(records, id, digest, enabled, enabled ? 'enable' : 'disable');
      const value = JSON.stringify(records);
      assertCurrent();
      storage.setItem(modulesKey, value);
      current = value;
      return true;
    },
    revision,
    regressionPins(): Record<string, { id: string; checksum: string }> {
      return JSON.parse(current ?? '{}').$regressions ?? {};
    },
    prepare(id: string, hash: string, key: string, checksum: string, guard?: () => boolean) {
      intent = { id, hash, key, receipt: storage.getItem(key), checksum, guard };
    },
    async recoveryApproval(id: string, digest: string) {
      assertCurrent();
      const records = JSON.parse(current ?? '{}');
      const head = records.$profile?.[id];
      const pin = head?.approval;
      if (head?.digest !== digest || !head.enabled || head.decision !== 'install' ||
          typeof pin?.key !== 'string' || !pin.key.startsWith('tano.seed.v1.lineage.') ||
          !records.$commits?.includes(pin.key)) return;
      const receipt = storage.getItem(pin.key);
      if (!receipt || await sha256HexBytes(new TextEncoder().encode(receipt)) !== pin.checksum) return;
      // A copied installation is visible on its new branch, but its recovery
      // consent only applies to the profile revision shown at approval time.
      const scope = profile?.hash ?? 'standalone';
      const evidence = JSON.parse(receipt);
      if (typeof evidence?.profileRevision !== 'string' || !evidence.profileRevision.startsWith(scope + '/')) return;
      const guard = () => storage.getItem(pin.key) === receipt;
      assertCurrent();
      if (guard()) return { receipt, guard };
    },
    // Keep the full index for regression checks, but never project modified
    // feedback as an approval through the synchronous UI or generation history.
    matchesCommit(key: string, raw: string) { return verified.get(key) === raw; },
    commits(): Set<string> { return new Set(JSON.parse(current ?? '{}').$commits ?? []); },
  };
}


export interface SeedProfile {
  hash: string;
  excluded: readonly string[];
  current(): boolean;
  verify(): Promise<boolean>;
}

export interface SeedReview {
  id: string;
  digest: string;
  operation: 'toggle' | 'rollback' | 'open';
}

export interface SeedInstallation {
  id: string;
  version: string;
  digest: string;
  enabled: boolean;
  canRollback: boolean;
  history: readonly { time: number; digest: string; decision: string; reason: string; committed: boolean; permissions?: readonly string[] }[];
}

/** Preview only. Never interpret a profile as code, restore a grant, or repair storage here. */
export async function readSeedInstallations(storage: Storage): Promise<readonly SeedInstallation[]> {
  const raw = storage.getItem(keys.modulesKey);
  if (!raw || storage.getItem(recoveryKey)) return [];
  const records = JSON.parse(raw);
  const { moduleStore } = createKernelRepository({ getItem: () => raw, setItem() { throw new Error('只读预览'); } }, keys);
  const receipts = await installationReceipts(storage, records);
  const result: SeedInstallation[] = [];
  for (const id of moduleStore.ids()) {
    const versions = moduleStore.history(id);
    const head = versions[0];
    if (!head) continue;
    if (head.pkg.manifest.origin !== 'user' || records.$profile?.[id]?.digest !== head.hash) throw new Error('安装头无法核验');
    const bytes = packageBytes(head.pkg);
    if (bytes.length !== head.bytes || await sha256HexBytes(bytes) !== head.hash) throw new Error('安装摘要错误');
    const history: SeedInstallation['history'][number][] = [];
    for (const event of receipts.valid) {
      if (event.id !== id) continue;
      history.push({ time: event.time, digest: event.digest, decision: event.decision, reason: event.reason ?? '',
        permissions: event.digest === head.hash ? (head.pkg.manifest.requires ?? []).map(r => JSON.stringify(r))
          : event.permissions, committed: true });
    }
    if (!history.some(entry => entry.digest === head.hash && entry.decision === 'approved' && Number.isFinite(entry.time))) throw new Error('缺少安装审批记录');
    for (const change of records.$changes ?? []) {
      if (change.id === id && change.decision !== 'install') history.push({ time: change.time, digest: change.digest,
        decision: change.decision, reason: '', committed: true });
    }
    result.push({ id, version: head.pkg.manifest.version, digest: head.hash, enabled: !moduleStore.isDisabled?.(id) && !moduleStore.selectsFactory?.(id),
      canRollback: versions.length > 1, history: history.sort((a,b) => a.time - b.time) });
  }
  receipts.check();
  if (storage.getItem(keys.modulesKey) !== raw || storage.getItem(recoveryKey)) throw new Error('安装记录已改变，请刷新预览');
  return result;
}
