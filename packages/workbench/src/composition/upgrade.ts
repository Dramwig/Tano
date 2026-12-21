// SPDX-License-Identifier: Apache-2.0
import { createKernelRepository } from '@tano.page/kernel/dom';
import {
  distroEntryDomain, distroEntryEnabledByDefault, resolveDistroModules,
  type DistroManifest, type DistroResolutionEnv,
} from '../kernel-host/factory/distro-manifest-schema';

export interface LegacyProfileEvidence {
  /** Session presence is supplied by the old host without leaking its contents to L1. */
  readonly hasSession?: boolean;
  /** Effective preferences only, never settings, grants or workspace recommendations. */
  readonly sandboxStates?: Readonly<Record<string, { readonly enabled: boolean }>>;
}

/** Must be called with the pre-upgrade product, platform and feature gates. No legacy keys are changed. */
export function readUpgradeSnapshot(
  legacyManifest: DistroManifest, env: DistroResolutionEnv, storage: Pick<Storage, 'getItem'>,
  evidence: LegacyProfileEvidence = {},
): Readonly<Record<string, boolean>> | undefined {
  const raw = storage.getItem('tano.distro.trusted-modules.v1');
  const prefs: unknown = JSON.parse(raw ?? '{}');
  if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs) ||
      Object.values(prefs).some(value => typeof value !== 'boolean')) {
    throw new Error('Invalid legacy trusted-module preferences');
  }
  const { moduleStore } = createKernelRepository({
    getItem: key => storage.getItem(key),
    setItem: () => { throw new Error('Migration is read-only'); },
  });
  const persisted = new Set(moduleStore.ids());
  const enabled = new Map<string, boolean>();
  let existing = raw !== null || Boolean(evidence.hasSession || persisted.size ||
    Object.keys(evidence.sandboxStates ?? {}).length);
  for (const entry of resolveDistroModules(legacyManifest, env)) {
    const id = entry.id;
    let value = distroEntryEnabledByDefault(entry);
    if (distroEntryDomain(entry) === 'trusted') {
      if (Object.hasOwn(prefs, id)) value = (prefs as Record<string, boolean>)[id];
    } else if (moduleStore.isDisabled?.(id)) {
      value = false;
      existing = true;
    } else if (moduleStore.selectsFactory?.(id) || (persisted.has(id) && moduleStore.history(id).length)) {
      value = true;
      existing = true;
    } else if (evidence.sandboxStates && Object.hasOwn(evidence.sandboxStates, id)) {
      value = evidence.sandboxStates[id].enabled;
    } else if (Object.hasOwn(prefs, id) && (prefs as Record<string, boolean>)[id] === false) {
      // A module may have moved from trusted to sandboxed. Carry forward
      // a prior opt-out, never an authorization, until the new domain has state.
      value = false;
    }
    enabled.set(id, value);
  }
  return existing ? Object.freeze(Object.fromEntries(enabled)) : undefined;
}
