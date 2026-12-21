// SPDX-License-Identifier: Apache-2.0
import { claimNativeActivation, nativeInvoke, type InvokeArgs } from '@tano.page/workbench/platform/native-bridge';

// One workspace adapter per native WebView. The token never leaves the lease.
// Mobile and products without activation use their linked command table.
let current: ReturnType<typeof claimNativeActivation> | undefined;
export function activateNativeWorkspace(lost: () => void) {
  if (current) throw new Error('文件工作区已经激活');
  const lease = claimNativeActivation('tano.workspace', lost);
  current = lease;
  return {
    ready: lease.ready,
    release() {
      if (current === lease) current = undefined;
      return lease.release();
    },
  };
}

export function workspaceInvoke<T>(command: string, args?: InvokeArgs): Promise<T> {
  if (current) return current.invoke<T>(command, args);
  return args === undefined ? nativeInvoke<T>(command) : nativeInvoke<T>(command, args);
}
