// SPDX-License-Identifier: Apache-2.0
import { INSTALL_LOCK } from './install-lock';
import { nativeInvoke, nativeListen } from '../platform/native-bridge';
import { MODULE_ID_RE } from '../kernel-host/factory/composition-schema';
import type { ProfileBackend } from './backend';

/** Serialize the complete prepare-after-approval transaction across WebViews.
 * Rust also locks and compares the head on each publication, including when
 * distinct OS processes cannot share a Web Locks manager. */
export function createDesktopProfileBackend(distroId: string): ProfileBackend {
  if (!MODULE_ID_RE.test(distroId)) throw new Error('Invalid profile namespace');
  const request = <T>(op: string, args: Record<string, unknown> = {}) =>
    nativeInvoke<T>('host_profile_store', { distroId, operation: { op, ...args } });
  return {
    async exclusive<T>(operation: () => Promise<T>) {
      if (!navigator.locks) throw new Error('当前 WebView 缺少跨窗口锁，无法安全保存档案');
      return navigator.locks.request(INSTALL_LOCK, operation);
    },
    head: () => request<string | null>('head'),
    read: hash => request<string | null>('read', { hash }),
    stage: (hash, text) => request<void>('stage', { hash, text }),
    async publish(baseHash, hash, verifySource) {
      verifySource?.();
      return request<boolean>('publish', { baseHash, hash });
    },
    preserveConflict: hash => request<void>('preserveConflict', { hash }),
    conflicts: () => request<string[]>('conflicts'),
    subscribe(invalidate) {
      let disposed = false;
      const subscription = nativeListen<string>('tano:profile-changed', event => {
        if (!disposed && event.payload === distroId) invalidate();
      });
      // Re-read after registering. This also covers a publication that raced
      // the asynchronous listener installation.
      void subscription.then(() => {
        if (!disposed) invalidate();
      }, () => { if (!disposed) console.warn('无法订阅设备档案变更'); });
      return () => {
        if (disposed) return;
        disposed = true;
        void subscription.then(unlisten => unlisten(), () => {});
      };
    },
  };
}
