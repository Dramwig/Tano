// SPDX-License-Identifier: Apache-2.0
import {
  parseCompositionSelection, previewComposition,
  type CompositionSelection, type CompositionContext, type CompositionPreview, type ApprovedInstallationReference,
} from '../kernel-host/factory/composition';
import { assertFields, MODULE_ID_RE } from '../kernel-host/factory/composition-schema';
import type { DistroManifest } from '../kernel-host/factory/distro-manifest-schema';
import { isValidDistroDigest } from '../kernel-host/factory/sandbox-loader';
import { profileDigest, type ProfileBackend } from './backend';

export interface CompositionProfile {
  readonly id: string;
  readonly name: string;
  readonly selection: CompositionSelection;
  readonly upgradeSnapshot?: Readonly<Record<string, boolean>>;
}

export interface DeviceProfiles {
  readonly version: 1;
  readonly distroId: string;
  readonly revision: number;
  readonly previousHash: string | null;
  readonly currentId: string;
  readonly profiles: readonly CompositionProfile[];
}

export interface ProfileRevision {
  readonly hash: string;
  readonly document: DeviceProfiles;
  readonly current: CompositionProfile;
}

export type ProfileChange =
  | { readonly op: 'create'; readonly id: string; readonly name: string; readonly selection: CompositionSelection }
  | { readonly op: 'copy'; readonly id: string; readonly name: string; readonly from: string }
  | { readonly op: 'switch'; readonly id: string }
  | { readonly op: 'rename'; readonly id: string; readonly name: string }
  | { readonly op: 'update'; readonly id: string; readonly selection: CompositionSelection; readonly adoptSuites?: boolean }
  | { readonly op: 'rollback'; readonly hash: string };

export interface ProfileTicket {
  readonly target: ProfileRevision;
  readonly manifestDigest: string;
  /** Local approval only. Never part of DeviceProfiles or a portable export. */
  readonly installationDigest?: string;
  readonly composition: CompositionPreview;
}

export interface ProfileEnvironment {
  readonly product: DistroManifest;
  readonly context: Omit<CompositionContext, 'upgradeSnapshot'>;
  /** Trusted host build/manifest digest, including loader identities. */
  readonly manifestDigest: string;
}

export interface ProfileHost {
  inspect(): ProfileEnvironment;
  /** Read the actual installation head, including an empty repository. */
  readInstallations?(): Promise<{ revision: string; records: readonly ApprovedInstallationReference[] }>;
  /** Write only the inactive local snapshot. The profile CAS is the sole publication point. */
  stageInstallations?(target: ProfileRevision): Promise<void>;
  /** Trusted user confirmation, grants and draft/task resolution precede runtime switching. */
  prepare(ticket: ProfileTicket): Promise<boolean>;
  /** Apply under the device lock, honoring dependencies and current grants. */
  activate(ticket: ProfileTicket): Promise<void>;
  /** Also handles partial activation. Must not restore revoked permissions. */
  restore(previous: ProfileRevision | null): Promise<void>;
}

export interface ProfileStore {
  read(hash?: string): Promise<ProfileRevision | null>;
  /** An explicit review belongs to the unpublished baseline only. Background boot remains idempotent. */
  initialize(snapshot?: Readonly<Record<string, boolean>>, startOnboarding?: boolean,
    guard?: { reviewed: boolean; verifySource(): void }): Promise<ProfileRevision | null>;
  preview(change: ProfileChange, host: Pick<ProfileHost, 'inspect' | 'readInstallations'>): Promise<ProfileTicket>;
  commit(ticket: ProfileTicket, host: ProfileHost): Promise<'committed' | 'cancelled' | 'conflict' | 'stale'>;
  subscribe(invalidate: () => void): () => void;
  conflicts(): Promise<readonly string[]>;
}

function parseDocument(text: string, distroId: string): DeviceProfiles {
  const doc = JSON.parse(text) as DeviceProfiles;
  assertFields(doc, ['version', 'distroId', 'revision', 'previousHash', 'currentId', 'profiles'], 'device profiles');
  if (doc.version !== 1 || doc.distroId !== distroId || !Number.isSafeInteger(doc.revision) || doc.revision < 1 ||
      (doc.revision === 1 ? doc.previousHash !== null : !isValidDistroDigest(doc.previousHash)) ||
      !Array.isArray(doc.profiles)) throw new Error('Invalid device profiles');
  const ids = new Set<string>();
  const profiles = doc.profiles.map((profile: CompositionProfile) => {
    assertFields(profile, ['id', 'name', 'selection', 'upgradeSnapshot'], 'profile');
    if (typeof profile.id !== 'string' || !MODULE_ID_RE.test(profile.id) || ids.has(profile.id) ||
        typeof profile.name !== 'string' || !profile.name.trim()) throw new Error('Invalid profile identity');
    ids.add(profile.id);
    const selection = parseCompositionSelection(profile.selection, distroId);
    const legacy = profile.upgradeSnapshot;
    return Object.freeze({
      id: profile.id, name: profile.name, selection,
      ...(legacy !== undefined && {
        upgradeSnapshot: parseCompositionSelection({ version: 1, distroId, suites: [], modules: legacy }, distroId).modules,
      }),
    });
  });
  if (!ids.has(doc.currentId)) throw new Error('Current profile missing');
  return Object.freeze({ ...doc, profiles: Object.freeze(profiles) });
}

function frozenCopy<T>(value: T): T {
  // Preview records are JSON data. Copy before freezing to avoid freezing live host state.
  return JSON.parse(JSON.stringify(value), (_key, item) =>
    item && typeof item === 'object' ? Object.freeze(item) : item);
}

async function installationSnapshot(host: Pick<ProfileHost, 'readInstallations'>) {
  if (!host.readInstallations) return;
  const { revision, records } = await host.readInstallations();
  const installations = records.map(({ id, version, digest, enabled }) => ({ id, version, digest, enabled }));
  const digest = await profileDigest(JSON.stringify([revision, installations]));
  return { installations, digest };
}

async function inspectTarget(target: ProfileRevision, host: Pick<ProfileHost, 'inspect' | 'readInstallations'>): Promise<ProfileTicket> {
  const snapshot = await installationSnapshot(host);
  const env = host.inspect();
  if (!isValidDistroDigest(env.manifestDigest)) throw new Error('Invalid manifest digest');
  const composition = previewComposition(env.product, target.current.selection, {
    ...env.context, ...(snapshot && { installations: snapshot.installations }), upgradeSnapshot: target.current.upgradeSnapshot,
  });
  return Object.freeze({ target, manifestDigest: env.manifestDigest, composition: frozenCopy(composition),
    ...(snapshot && { installationDigest: snapshot.digest }) });
}

export function createProfileStore(distroId: string, backend: ProfileBackend): ProfileStore {
  const pending = new WeakSet<ProfileTicket>();

  async function read(hash?: string): Promise<ProfileRevision | null> {
    const id = hash ?? await backend.head();
    if (id === null) return null;
    if (!isValidDistroDigest(id)) throw new Error('Invalid profile pointer');
    const text = await backend.read(id);
    if (!text || await profileDigest(text) !== id) throw new Error('Profile revision missing or damaged');
    const document = parseDocument(text, distroId);
    return Object.freeze({ hash: id, document, current: document.profiles.find(p => p.id === document.currentId)! });
  }

  async function revision(
    base: ProfileRevision | null, currentId: string, profiles: readonly CompositionProfile[],
  ): Promise<ProfileRevision> {
    const document = parseDocument(JSON.stringify({
      version: 1, distroId, revision: (base?.document.revision ?? 0) + 1,
      previousHash: base?.hash ?? null, currentId, profiles,
    }), distroId);
    const hash = await profileDigest(JSON.stringify(document));
    return Object.freeze({ hash, document, current: document.profiles.find(p => p.id === currentId)! });
  }

  async function stage(target: ProfileRevision) {
    await backend.stage(target.hash, JSON.stringify(target.document));
    await read(target.hash); // digest and schema must survive storage before publishing the pointer
  }

  return {
    read,
    conflicts: () => backend.conflicts(),
    subscribe: invalidate => backend.subscribe(invalidate),
    initialize(snapshot, startOnboarding, guard) {
      return backend.exclusive(async () => {
        const existing = await read();
        if (existing && guard?.reviewed) throw new Error('Profile changed during upgrade review');
        if (existing || (!snapshot && !startOnboarding)) return existing;
        // Commit a fresh baseline before the first switch. Crash residue is not a legacy session.
        const id = snapshot ? 'upgrade' : 'initial';
        const target = await revision(null, id, [{
          id, name: snapshot ? '由升级保留' : '我的工作台', selection: { version: 1, distroId, suites: [], modules: {} },
          upgradeSnapshot: snapshot,
        }]);
        await stage(target);
        guard?.verifySource();
        const published = await backend.publish(null, target.hash, guard?.verifySource);
        if (!published) await backend.preserveConflict(target.hash);
        const current = await read();
        if (guard?.reviewed && (!published || current?.hash !== target.hash)) {
          throw new Error('Profile changed during upgrade review');
        }
        return current;
      });
    },
    async preview(change, host) {
      const base = await read();
      let profiles = [...(base?.document.profiles ?? [])];
      let currentId = base?.document.currentId;
      const find = (id: string) => {
        const profile = profiles.find(item => item.id === id);
        if (!profile) throw new Error(`Unknown profile ${id}`);
        return profile;
      };
      switch (change.op) {
        case 'create':
        case 'copy':
          profiles.push({
            ...(change.op === 'create' ? { selection: change.selection } : find(change.from)),
            id: change.id, name: change.name,
          });
          currentId = change.id;
          break;
        case 'rename':
        case 'update': {
          const old = find(change.id);
          profiles[profiles.indexOf(old)] = change.op === 'rename' ? { ...old, name: change.name } : {
            ...old, selection: change.selection, ...(change.adoptSuites && { upgradeSnapshot: undefined }),
          };
          break;
        }
        case 'switch':
          currentId = find(change.id).id;
          break;
        case 'rollback': {
          // Unpublished, conflicted and interrupted candidates are never rollback targets.
          let hash = base?.document.previousHash;
          while (hash && hash !== change.hash) hash = (await read(hash))?.document.previousHash;
          if (!hash) throw new Error('Unknown committed profile revision');
          const previous = (await read(hash))!;
          currentId = previous.document.currentId;
          profiles = [...previous.document.profiles];
          break;
        }
        default:
          throw new Error('Unknown profile change');
      }
      if (!currentId) throw new Error('Missing profile selection');
      const ticket = await inspectTarget(await revision(base, currentId, profiles), host);
      pending.add(ticket);
      return ticket;
    },
    async commit(ticket, host) {
      if (!pending.delete(ticket)) throw new Error('Unknown or consumed profile preview');
      if (!await host.prepare(ticket)) return 'cancelled';
      return backend.exclusive(async () => {
        const { target } = ticket;
        const previous = await read();
        await stage(target);
        if ((previous?.hash ?? null) !== target.document.previousHash) {
          await backend.preserveConflict(target.hash);
          return 'conflict';
        }
        const current = await inspectTarget(target, host);
        if (JSON.stringify(current) !== JSON.stringify(ticket)) return 'stale';
        let outcome: 'stale' | 'conflict';
        try {
          await host.activate(ticket);
          // Activation changes the runtime list by design. Revalidate only
          // the fixed inputs, never the transient post-activation statuses.
          const snapshot = await installationSnapshot(host);
          if (host.inspect().manifestDigest !== ticket.manifestDigest || snapshot?.digest !== ticket.installationDigest) {
            outcome = 'stale';
          } else {
            await host.stageInstallations?.(target);
            if (await backend.publish(target.document.previousHash, target.hash)) return 'committed';
            await backend.preserveConflict(target.hash);
            outcome = 'conflict';
          }
        } catch (error) {
          try { await host.restore(previous); }
          catch (recovery) { throw new AggregateError([error, recovery], `档案切换失败，恢复未完成 · ${String(recovery)}`); }
          throw error;
        }
        await host.restore(previous);
        return outcome;
      });
    },
  };
}
