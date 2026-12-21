// SPDX-License-Identifier: Apache-2.0
import { createNativeChannel, nativeInvoke, type InvokeArgs } from '../../platform/native-bridge';
import type { SeedDesktopTransport, SeedModelConfig } from './contract';
import { SeedModelError } from './contract';
import { normalizeConfig } from './request';

// Only exact trusted native diagnostics may cross into generation receipts.
export function nativeFailure(reason: unknown) {
  switch (reason) {
    case '模型连接失败': return new SeedModelError('connection');
    case '上游响应中断': return new SeedModelError('interrupted');
    case 'DeepSeek 回执无法核实，保留全额预留': return new SeedModelError('meter-unverified');
    case '本地 DeepSeek 预算不足、账本忙或未通过校验，未发送请求': return new SeedModelError('budget');
    default: return new SeedModelError('transport');
  }
}

type Dispatch = <T>(command: string, args?: InvokeArgs) => Promise<T>;
export async function authorizeNativeModel(raw: SeedModelConfig, key?: string, invoke: Dispatch = nativeInvoke): Promise<SeedDesktopTransport> {
  const config = normalizeConfig(raw);
  const token = await invoke<string>('models_authorize', { config, key: key || null });
  const delegated = token.startsWith('review-budget:');
  let revoked = false;
  // Mirror the native grant across turns, never reset it when a new Agent
  // takes over. Account for suspend as well as backwards wall-clock changes.
  const wall = Date.now(), start = performance.now();
  let remaining = 12;
  function available() {
    if (revoked || Math.max(Date.now() - wall, performance.now() - start) >= 1800000) remaining = 0;
    return remaining;
  }
  function cancel(requestId: string | null) {
    void invoke('models_cancel', { token, requestId }).catch(() => {});
  }
  return {
    get remainingRequests() { return delegated && !revoked ? undefined : available(); },
    revoke() { revoked = true; cancel(null); },
    async send(target, body, signal) {
      if (revoked || (!delegated && !available()) || target.baseUrl !== config.baseUrl || target.model !== config.model ||
          target.protocol !== config.protocol) throw new Error('模型绑定已失效');
      signal.throwIfAborted();
      const requestId = crypto.randomUUID();
      const channel = createNativeChannel<number[]>();
      const abort = () => cancel(requestId);
      signal.addEventListener('abort', abort, { once: true });
      // Channel packets and the command result travel separately. Wait for the
      // ordered end marker before closing the stream, even if invoke resolves first.
      return new Promise<Response>((resolve, reject) => {
        let ended = false;
        let status: number | undefined;
        let opened = false;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            let settled = false;
            function fail(reason?: unknown) {
              if (settled) return;
              settled = true;
              signal.removeEventListener('abort', abort);
              signal.removeEventListener('abort', fail);
              const error = nativeFailure(reason);
              controller.error(error);
              reject(error);
            }
            function close() {
              if (!ended || status === undefined || settled) return;
              settled = true;
              signal.removeEventListener('abort', abort);
              signal.removeEventListener('abort', fail);
              controller.close();
              if (!opened) resolve(new Response(null, { status }));
            }
            signal.addEventListener('abort', fail, { once: true });
            channel.onmessage = bytes => {
              if (settled) return;
              if (!bytes.length) { ended = true; close(); return; }
              if (!opened) { opened = true; resolve(new Response(stream)); }
              controller.enqueue(new Uint8Array(bytes));
            };
            if (!delegated) remaining--;
            void invoke<number>('models_complete', { token, requestId, body, channel })
              .then(code => { status = code; close(); }).catch(fail);
          },
          cancel: abort,
        });
      });
    },
  };
}

export async function forgetNativeModel(raw: SeedModelConfig, invoke: Dispatch = nativeInvoke) {
  await invoke('models_forget', { config: normalizeConfig(raw) });
}
