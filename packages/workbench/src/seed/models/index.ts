// SPDX-License-Identifier: Apache-2.0
import type { CapabilityCaller, ModuleContext } from '@tano.page/kernel';
import {
  ensure, SeedModelError, type SeedCompletion, type SeedCompletionRequest, type SeedDesktopTransport,
  type SeedModelConfig,
} from './contract';
import { encodeRequest, normalizeConfig } from './request';
import { decoder } from './response';

export { authorizeNativeModel, forgetNativeModel } from './desktop';
export { SeedModelError } from './contract';
export type {
  SeedCompletion, SeedCompletionRequest, SeedCompletionResult, SeedDesktopTransport, SeedMessage,
  SeedModelConfig, SeedModelErrorCode, SeedToolCall,
} from './contract';

const maxBytes = 8 * 1024 * 1024;

function sessionTransport(key: string): SeedDesktopTransport {
  ensure(typeof key === 'string' && /^[\x21-\x7e]{1,4096}$/.test(key), 'configuration');
  return {
    send({ baseUrl, protocol }, body, signal) {
      const headers = new Headers({ 'Content-Type': 'application/json' });
      if (protocol === 'openai') headers.set('Authorization', 'Bearer ' + key);
      else {
        headers.set('x-api-key', key);
        headers.set('anthropic-version', '2023-06-01');
        headers.set('anthropic-dangerous-direct-browser-access', 'true');
      }
      const endpoint = baseUrl + (protocol === 'openai' ? '/chat/completions' : '/messages');
      return fetch(endpoint, {
        method: 'POST', body, headers, signal, cache: 'no-store', credentials: 'omit',
        redirect: 'error', referrerPolicy: 'no-referrer',
      });
    },
    revoke() { key = ''; },
  };
}

async function receive(
  response: Response, signal: AbortSignal, streaming: boolean, sink: ReturnType<typeof decoder>,
) {
  signal.throwIfAborted();
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    if (response.status === 401 || response.status === 403) throw new SeedModelError('authentication');
    if (response.status === 429) throw new SeedModelError('rate-limit');
    throw new SeedModelError('upstream');
  }
  ensure(response.body, 'incomplete');
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const utf8 = new TextDecoder('utf-8', { fatal: true });
    let size = 0;
    let buffer = '';
    let data: string[] = [];
    const flush = () => {
      if (!data.length) return;
      signal.throwIfAborted();
      sink.feed(data.join('\n'), true);
      data = [];
    };
    for (;;) {
      const chunk = await reader.read();
      signal.throwIfAborted();
      size += chunk.value?.byteLength ?? 0;
      ensure(size <= maxBytes, 'budget');
      buffer += utf8.decode(chunk.value, { stream: !chunk.done });
      if (streaming) {
        const lines = buffer.split(/\r?\n/);
        buffer = chunk.done ? '' : lines.pop()!;
        for (const line of lines) {
          if (!line) flush();
          else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
        }
      }
      if (chunk.done) break;
    }
    if (streaming) flush();
    else sink.feed(buffer, false);
    return sink.finish();
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
  }
}

interface Grant {
  config: Readonly<SeedModelConfig>;
  transport: SeedDesktopTransport;
  controller: AbortController;
}

async function complete(grant: Grant, request: SeedCompletionRequest) {
  const { config, transport, controller } = grant;
  const { timeoutMs, signal: caller, onText, maxOutputTokens } = request;
  ensure(Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 600000, 'budget');
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), timeoutMs);
  const signal = AbortSignal.any([caller, controller.signal, timeout.signal]);
  let aborted!: () => void;
  try {
    signal.throwIfAborted();
    const body = encodeRequest(config, request);
    ensure(new TextEncoder().encode(body).length <= maxBytes, 'budget');
    const sink = decoder(config.protocol, new Set(request.tools.map(tool => tool.name)), maxOutputTokens, onText);
    signal.throwIfAborted();
    const cancellation = new Promise<never>((_, reject) => {
      aborted = () => reject(new SeedModelError('cancelled'));
      signal.addEventListener('abort', aborted, { once: true });
    });
    const response = (async () => {
      let upstream: Response;
      try { upstream = await transport.send(config, body, signal); }
      catch (error) {
        if (error instanceof SeedModelError &&
            ['connection', 'interrupted', 'meter-unverified', 'budget'].includes(error.code)) {
          throw new SeedModelError(error.code);
        }
        throw new SeedModelError('transport');
      }
      return receive(upstream, signal, Boolean(onText), sink);
    })();
    const result = await Promise.race([response, cancellation]);
    signal.throwIfAborted();
    return result;
  } catch (error) {
    if (controller.signal.aborted) throw new SeedModelError('revoked');
    if (caller.aborted) throw new SeedModelError('cancelled');
    if (timeout.signal.aborted) throw new SeedModelError('timeout');
    // Never put raw provider errors, response bodies, tool arguments or credentials in diagnostics.
    if (error instanceof SeedModelError) throw error;
    throw new SeedModelError('protocol');
  } finally {
    clearTimeout(timer);
    if (aborted) signal.removeEventListener('abort', aborted);
  }
}

/** Keep controls in the trusted host. Only completion is a provider capability. */
export function createSeedModelClient() {
  let grant: Grant | undefined;
  function revoke() {
    const old = grant;
    grant = undefined;
    old?.controller.abort();
    try { old?.transport.revoke(); }
    catch { throw new SeedModelError('transport'); }
  }
  function authorize(config: SeedModelConfig, transport: SeedDesktopTransport) {
    const normalized = normalizeConfig(config);
    revoke();
    grant = { config: normalized, transport, controller: new AbortController() };
  }
  const completion: SeedCompletion = Object.freeze({
    async complete(request: SeedCompletionRequest) {
      ensure(grant, 'unavailable');
      return complete(grant, request);
    },
  });
  return Object.freeze({
    completion,
    get enabled() { return !!grant && grant.transport.remainingRequests !== 0; },
    get remainingRequests() { return grant?.transport.remainingRequests; },
    get model() { return grant?.config.model; },
    authorizeBrowser(config: SeedModelConfig, apiKey: string) { authorize(config, sessionTransport(apiKey)); },
    authorizeDesktop: authorize,
    revoke,
  });
}

/** Grants stay in the host. A completion handle cannot reconfigure its destination. */
export function provideModels(ctx: ModuleContext, models: ReturnType<typeof createSeedModelClient>, callers: readonly string[]) {
  ctx.onDispose(models.revoke);
  ctx.provide('models.providers', { enabled: () => models.enabled }, { reads: ['enabled'] });
  ctx.provide('models.completion', {
    forCaller({ manifest }: CapabilityCaller) {
      if (manifest.domain !== 'trusted' || manifest.origin !== 'factory' || !callers.includes(manifest.id)) {
        throw new Error('未授权模型调用');
      }
      return models.completion;
    },
  }, { writes: ['complete'] });
}
