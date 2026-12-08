// SPDX-License-Identifier: Apache-2.0
import { SANDBOX_HEARTBEAT, SANDBOX_LIMITS, type SandboxInstance } from './index.js';

export function deadline<T>(call: () => Promise<T>, ms: number, message: string, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      finish();
      reject(new Error(message));
    }, ms);
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    }
    function abort() {
      finish();
      reject(signal.reason);
    }
    signal.addEventListener('abort', abort, { once: true });
    void Promise.resolve().then(() => {
      signal.throwIfAborted();
      return call();
    }).then(value => {
      finish();
      resolve(value);
    }, error => {
      finish();
      reject(error);
    });
  });
}

export function watchSandbox(instance: SandboxInstance, signal: AbortSignal, onFailure: (error: Error) => void) {
  const heartbeatError = 'Sandbox heartbeat timed out';
  const ping = () => deadline(() => instance.ping(), SANDBOX_HEARTBEAT.timeoutMs, heartbeatError, signal);
  let misses = 0;
  let timer: ReturnType<typeof setTimeout>;
  function schedule() {
    if (!signal.aborted) timer = setTimeout(() => { void tick(); }, SANDBOX_HEARTBEAT.intervalMs);
  }
  async function tick() {
    try {
      await ping();
      misses = 0;
    } catch {
      if (!signal.aborted && ++misses >= SANDBOX_HEARTBEAT.misses) {
        onFailure(new Error(heartbeatError));
        return;
      }
    }
    schedule();
  }
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  schedule();

  return {
    ready: () => deadline(() => instance.ready, SANDBOX_LIMITS.startupMs, 'Sandbox startup timed out', signal),
    async probe(hasUi: boolean) {
      const result = await deadline(() => instance.probe(), SANDBOX_LIMITS.probeMs, 'Sandbox UI probe timed out', signal);
      if (hasUi && (!result || result.emptyRender || result.rootRect.width <= 0 || result.rootRect.height <= 0)) {
        throw new Error('Sandbox UI did not render a measurable surface');
      }
      await ping();
      return result;
    },
  };
}
