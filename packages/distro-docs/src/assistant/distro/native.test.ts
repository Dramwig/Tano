// SPDX-License-Identifier: Apache-2.0
import { createPinia } from 'pinia';
import { describe, expect, it, vi } from 'vitest';
import type { FactoryCapabilityContext } from '@tano.page/workbench/shell/contributions/types';
import { captureCatalog, activateAssistantNative, assistantInvoker, currentAssistantTransport } from './native';

const { claim, raw } = vi.hoisted(() => ({ claim: vi.fn(), raw: vi.fn() }));
vi.mock('@tano.page/workbench/platform/native-bridge', () => ({
  claimNativeActivation: claim, nativeInvoke: raw,
}));

describe('assistant native activation boundaries', () => {
  it('keeps catalogs, CLI execution and cancellation separate across reactivation', async () => {
    const pinia = createPinia();
    const ctx = { waitUntilReady: vi.fn(), onDispose: vi.fn() } as unknown as FactoryCapabilityContext;
    claim.mockImplementation((id: string) => {
      let closed = false;
      return {
        ready: Promise.resolve(),
        invoke: async () => {
          if (closed) throw Error('retired');
          return id;
        },
        release: async () => { closed = true; },
      };
    });
    const catalog = activateAssistantNative(pinia, 'tano.models-extensions', ctx);
    const originalCatalog = captureCatalog(pinia);
    expect(originalCatalog()).toBe(true);
    const invoke = assistantInvoker(pinia);
    const beforeFirst = assistantInvoker(pinia);
    await expect(invoke('assistant_models')).resolves.toBe('tano.models-extensions');
    await expect(invoke('assistant_catalog_cancel')).resolves.toBe('tano.models-extensions');
    await expect(invoke('assistant_cli_models')).rejects.toThrow('capability-absent');
    const harness = activateAssistantNative(pinia, 'tano.agent-harness', ctx);
    await expect(invoke('assistant_cli_models')).resolves.toBe('tano.agent-harness');
    await expect(invoke('assistant_cancel')).resolves.toBe('tano.agent-harness');
    const shared = currentAssistantTransport(pinia, () => ({ request: assistantInvoker(pinia) }));
    const old = shared.request;
    const neverCalled = assistantInvoker(pinia);
    await expect(old('assistant_request')).resolves.toBe('tano.agent-harness');
    await harness();
    await expect(shared.request('assistant_request')).rejects.toThrow('capability-absent');
    const between = assistantInvoker(pinia);
    const next = activateAssistantNative(pinia, 'tano.agent-harness', ctx);
    await expect(beforeFirst('assistant_request')).rejects.toThrow('capability-absent');
    await expect(between('assistant_request')).rejects.toThrow('capability-absent');
    await expect(old('assistant_request')).rejects.toThrow('retired');
    await expect(neverCalled('assistant_request')).rejects.toThrow('retired');
    await expect(shared.request('assistant_request')).resolves.toBe('tano.agent-harness');
    await expect(invoke('assistant_pty_spawn')).rejects.toThrow('retired');
    await expect(assistantInvoker(pinia)('assistant_pty_spawn')).resolves.toBe('tano.agent-harness');
    await expect(invoke('assistant_quota')).resolves.toBe('tano.models-extensions');
    await next();
    await catalog();
    const absent = captureCatalog(pinia);
    expect(absent()).toBe(false);
    await expect(assistantInvoker(pinia)('assistant_connection_key')).rejects.toThrow('capability-absent');
    expect(raw).not.toHaveBeenCalled();
    expect(ctx.waitUntilReady).toHaveBeenCalledTimes(3);
    const replacement = activateAssistantNative(pinia, 'tano.models-extensions', ctx);
    expect(absent()).toBe(false);
    expect(originalCatalog()).toBe(false);
    expect(captureCatalog(pinia)()).toBe(true);
    await replacement();
  });
});
