// SPDX-License-Identifier: Apache-2.0
import { createPinia } from 'pinia';
import { expect, it, vi } from 'vitest';
import type { FactoryCapabilityContext } from '@tano.page/workbench/shell/contributions/types';
import { extensionsContribution } from './extensions';

let lost: () => void;
const { transport } = vi.hoisted(() => ({ transport: vi.fn() }));
vi.mock('../transport', () => ({ nativeAssistantTransport: transport }));
vi.mock('@tano.page/workbench/runtime', () => ({ useWorkbenchRuntime: () => ({}) }));
vi.mock('@tano.page/workbench/platform/native-bridge', () => ({
  isNativeRuntime: () => true,
  claimNativeActivation: (_id: string, onLost: () => void) => {
    lost = onLost;
    return { ready: Promise.resolve(), release: vi.fn() };
  },
}));

it('resolves CLI fallback at call boundaries and stops resolving it when the catalog loses authority', async () => {
  let generation = 1;
  transport.mockImplementation(() => {
    const captured = generation;
    return { models: async () => [captured] };
  });
  const provide = vi.fn();
  const controller = new AbortController();
  const ctx = { provide, signal: controller.signal, onDispose: vi.fn(), reportFailure: vi.fn(),
    requestDeactivation: vi.fn() } as unknown as FactoryCapabilityContext;
  extensionsContribution.activate!({ pinia: createPinia(), native: true, mobile: false, store: {} }, ctx);
  const api = provide.mock.calls[0]![1].forCaller({
    manifest: { origin: 'factory', domain: 'trusted', id: 'tano.assistant' },
  });
  const pending = api.models('cli');
  generation++;
  expect(await pending).toEqual([1]);
  expect(await api.models('cli')).toEqual([2]);
  lost();
  expect(() => api.models('cli')).toThrow();
  expect(() => api.quota('cli')).toThrow();
  expect(transport).toHaveBeenCalledTimes(2);
  expect(ctx.requestDeactivation).toHaveBeenCalledOnce();
});
