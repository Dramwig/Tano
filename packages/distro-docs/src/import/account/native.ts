import type { WorkbenchRuntime } from '@tano.page/workbench/runtime';
import { claimNativeActivation, nativeInvoke } from '@tano.page/workbench/platform/native-bridge';
import type { ImportAccountHost, ImportAccount, ImportCapability, ImportResponse } from './types';

const leases = new WeakMap<WorkbenchRuntime, ReturnType<typeof claimNativeActivation>>();
export function activateImportHost(runtime: WorkbenchRuntime, lost: () => void) {
  const lease = claimNativeActivation('tano.import', lost);
  leases.set(runtime, lease);
  return {
    ready: lease.ready,
    release() {
      if (leases.get(runtime) === lease) leases.delete(runtime);
      return lease.release();
    },
  };
}

export function nativeImportHost(runtime: WorkbenchRuntime): ImportAccountHost {
  const invoke = leases.get(runtime)?.invoke ?? nativeInvoke;
  return {
    capabilities: () => invoke<ImportCapability[]>('import_capabilities'),
    accounts: () => invoke<ImportAccount[]>('import_accounts'),
    connect: input => invoke<ImportAccount>('import_connect', { input }),
    cancel: flowId => invoke('import_cancel', { flowId }),
    disconnect: accountId => invoke('import_disconnect', { accountId }),
    async request(account, request, signal) {
      signal.throwIfAborted();
      const result = await invoke<ImportResponse>('import_request', { accountId: account.id, request });
      signal.throwIfAborted();
      return result;
    },
  };
}
