// SPDX-License-Identifier: Apache-2.0

export const STORAGE_CAPABILITY = 'kernel.storage';

export interface StorageDriver {
  read(id: string): Promise<{ content: string; hash: string }>;
  writeIfMatch(id: string, content: string, baseHash: string): Promise<
    { ok: true; hash: string } | { ok: false; reason: 'conflict' | 'missing'; currentHash?: string }
  >;
}

export type StorageCapability = Readonly<StorageDriver>;

export function createStorageCapability(driver: StorageDriver): StorageCapability {
  return Object.freeze({
    read: (id: string) => driver.read(id),
    writeIfMatch: (id: string, content: string, baseHash: string) =>
      driver.writeIfMatch(id, content, baseHash),
  });
}
