// SPDX-License-Identifier: Apache-2.0
import { INSTALL_LOCK } from './install-lock';
import { isValidDistroDigest, sha256HexBytes } from '../kernel-host/factory/sandbox-loader';
import { MODULE_ID_RE } from '../kernel-host/factory/composition-schema';

export const profileDigest = (text: string) => sha256HexBytes(new TextEncoder().encode(text));

/** Device-local immutable revisions with a single atomic, conditional publication point.
 * publish must leave the old head in place on failure. Unpublished revisions never boot. */
export interface ProfileBackend {
  exclusive<T>(operation: () => Promise<T>): Promise<T>;
  head(): Promise<string | null>;
  read(hash: string): Promise<string | null>;
  stage(hash: string, text: string): Promise<void>;
  publish(baseHash: string | null, hash: string, verifySource?: () => void): Promise<boolean>;
  preserveConflict(hash: string): Promise<void>;
  conflicts(): Promise<readonly string[]>;
  subscribe(invalidate: () => void): () => void;
}

export interface BrowserProfileServices {
  readonly storage: Storage;
  readonly locks: Pick<LockManager, 'request'>;
  readonly events: Pick<Window, 'addEventListener' | 'removeEventListener'>;
}

/** Browser demo scope: this origin only. Never substitute unlocked writes or workspace storage. */
export function createBrowserProfileBackend(
  distroId: string,
  services: BrowserProfileServices = { storage: localStorage, locks: navigator.locks, events: window },
): ProfileBackend {
  if (!MODULE_ID_RE.test(distroId)) throw new Error('Invalid profile namespace');
  const { storage, locks, events } = services;
  const prefix = `tano.profiles.v1:${distroId}:`;
  const headKey = prefix + 'current';
  const conflictPrefix = prefix + 'conflict:';
  const revision = (hash: string) => {
    if (!isValidDistroDigest(hash)) throw new Error('Invalid revision digest');
    return prefix + 'revision:' + hash;
  };
  return {
    async exclusive<T>(operation: () => Promise<T>) {
      if (!locks) throw new Error('此浏览器缺少 Web Locks，无法安全保存档案');
      return locks.request(INSTALL_LOCK, operation);
    },
    async head() { return storage.getItem(headKey); },
    async read(hash) { return storage.getItem(revision(hash)); },
    async stage(hash, text) {
      const key = revision(hash);
      const existing = storage.getItem(key);
      if (existing === null) storage.setItem(key, text);
      else if (existing !== text) throw new Error('Conflicting content for immutable profile revision');
    },
    async publish(baseHash, hash, verifySource) {
      const key = revision(hash);
      const text = storage.getItem(key);
      if (!text || await profileDigest(text) !== hash || storage.getItem(key) !== text) {
        throw new Error('Missing or damaged profile revision');
      }
      // Legacy tabs do not participate in the installation lock. Recheck after hashing.
      verifySource?.();
      if (storage.getItem(headKey) !== baseHash) return false;
      storage.setItem(headKey, hash);
      return true;
    },
    async preserveConflict(hash) {
      if (storage.getItem(revision(hash)) === null) throw new Error('Missing conflicting revision');
      storage.setItem(conflictPrefix + hash, hash);
    },
    async conflicts() {
      const hashes: string[] = [];
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (key?.startsWith(conflictPrefix)) hashes.push(key.slice(conflictPrefix.length));
      }
      return hashes;
    },
    subscribe(invalidate) {
      const changed = (event: StorageEvent) => {
        if (event.storageArea === storage && (event.key === headKey || event.key === null)) invalidate();
      };
      events.addEventListener('storage', changed);
      return () => events.removeEventListener('storage', changed);
    },
  };
}
