// SPDX-License-Identifier: Apache-2.0
import { hasNativeCommand, nativeInvoke } from '../../platform/native-bridge';

export interface ReadOnlyConfig {
  profile: 'imap.inbox.v1';
  host: string;
  port: 993;
  tls: true;
}
export interface ReadOnlyBinding {
  moduleId: string;
  digest: string;
  scope: string;
  /** Selected by the trusted user, never by the sandbox or generator. */
  uid: number;
  config: ReadOnlyConfig;
}
export type ReadOnlyRequest = { op: 'search' } | { op: 'flags' | 'peek'; uid: number; uidValidity: number };
export interface ReadOnlyReply {
  uidValidity: number;
  uids?: number[];
  uid?: number;
  flags?: string[];
  bodyBase64?: string;
}
export interface ReadOnlySession {
  request(input: ReadOnlyRequest): Promise<ReadOnlyReply>;
  revoke(): Promise<void>;
}
interface Receipt { handle: string; generation: number }

/** Trusted activation only. Derive the binding from the verified caller, never
 * from module input. Expose only request to the isolated consuming sandbox. */
export function createReadOnlyTransport() {
  async function available() {
    return await hasNativeCommand('readonly_configured') && await nativeInvoke<boolean>('readonly_configured');
  }
  async function authorize(binding: ReadOnlyBinding, signal?: AbortSignal): Promise<ReadOnlySession> {
    signal?.throwIfAborted();
    const approved = structuredClone(binding);
    if (!await available()) throw new Error('[tano-host:capability-absent] net.readonly');
    signal?.throwIfAborted();
    const receipt = await nativeInvoke<Receipt>('readonly_authorize', { binding: approved });
    let closed = false;
    const args = { binding: approved, receipt };
    let closing: Promise<void> | undefined;
    function revoke() {
      closed = true;
      signal?.removeEventListener('abort', cancel);
      return closing ??= nativeInvoke<void>('readonly_revoke', args);
    }
    function cancel() { void revoke().catch(() => {}); }
    if (signal?.aborted) {
      await revoke();
      signal.throwIfAborted();
    }
    signal?.addEventListener('abort', cancel, { once: true });
    return Object.freeze({
      async request(input: ReadOnlyRequest) {
        if (closed) throw new Error('net.readonly: revoked');
        const reply = await nativeInvoke<ReadOnlyReply>('readonly_request', { ...args, input });
        if (closed) throw new Error('net.readonly: revoked');
        return reply;
      },
      revoke,
    });
  }
  return Object.freeze({ available, authorize });
}
