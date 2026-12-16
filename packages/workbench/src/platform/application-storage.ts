// SPDX-License-Identifier: Apache-2.0

/**
 * Returns browser `localStorage` when available, otherwise an isolated in-memory fallback.
 * Used by kernel-host and plugin application-data persistence (never written to `.tano/`).
 */
export function createApplicationStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  if (typeof localStorage !== 'undefined') return localStorage;
  const memory = new Map<string, string>();
  return {
    getItem: (key) => memory.get(key) ?? null,
    setItem: (key, value) => {
      memory.set(key, value);
    },
  };
}
