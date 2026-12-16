// SPDX-License-Identifier: Apache-2.0
import type { StorageDriver } from '@tano.page/kernel';

export interface StoredRecord {
  content: string;
  hash: string;
}

export interface SessionSnapshot {
  openTabs: string[];
  activeTab: string;
}

function contentHash(content: string): string {
  // Deterministic FNV-1a 64-bit hex hash (zero external/Node crypto dependency, works in browser & Node).
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < content.length; i++) {
    const c = content.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Module-scoped application data store with base-hash conditional writes.
 * Stores data in application-data namespace (`modules/<scope>/<key>`) without
 * requiring any filesystem workspace.
 */
export class InMemoryAppDataStore {
  private readonly records = new Map<string, StoredRecord>();

  constructor(initial?: Record<string, string>) {
    if (initial) {
      for (const [key, value] of Object.entries(initial)) {
        this.records.set(key, { content: value, hash: contentHash(value) });
      }
    }
  }

  seed(id: string, content: string): string {
    const hash = contentHash(content);
    this.records.set(id, { content, hash });
    return hash;
  }

  asStorageDriver(): StorageDriver {
    return {
      read: async (id: string) => {
        const record = this.records.get(id);
        if (!record) {
          return { content: '', hash: '' };
        }
        return { content: record.content, hash: record.hash };
      },
      writeIfMatch: async (id: string, content: string, baseHash: string) => {
        const current = this.records.get(id);
        const currentHash = current?.hash ?? '';
        if (currentHash !== baseHash) {
          return { ok: false, reason: 'conflict', currentHash };
        }
        const nextHash = contentHash(content);
        this.records.set(id, { content, hash: nextHash });
        return { ok: true, hash: nextHash };
      },
    };
  }

  keys(): string[] {
    return [...this.records.keys()];
  }
}
