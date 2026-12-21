// SPDX-License-Identifier: Apache-2.0
import { activateAssistantNative } from './native';
import { bindCatalogAdapter } from './catalog-adapter/consumer';
import { isNativeRuntime } from '@tano.page/workbench/platform/native-bridge';
import type { CapabilityCaller } from '@tano.page/kernel';
import type { FactoryContributionDefinition } from '@tano.page/workbench/shell/contributions/types';
import { useWorkbenchRuntime } from '@tano.page/workbench/runtime';
import { nativeAssistantTransport } from '../transport';

export const extensionsContribution: FactoryContributionDefinition = {
  id: 'models-extensions',
  requires: ['models.providers', { name: 'models.provider', optional: true }],
  provides: ['models.catalog'],
  create: () => ({}),
  activate({ pinia, native, mobile }, ctx) {
    if (!ctx) return;
    bindCatalogAdapter(pinia, ctx);
    const lifetime = new AbortController();
    const stop = () => lifetime.abort();
    ctx.signal.addEventListener('abort', stop, { once: true });
    ctx.onDispose(stop);
    if (native && !mobile && isNativeRuntime()) activateAssistantNative(pinia, 'tano.models-extensions', ctx, stop);
    const assistant = useWorkbenchRuntime(pinia).assistant;
    // CLI fallback belongs to the separately restartable harness. Resolve it
    // once per call, only while this catalog instance is still active.
    function transport() {
      lifetime.signal.throwIfAborted();
      return assistant ?? (native && !mobile ? nativeAssistantTransport(pinia) : undefined);
    }
    ctx.provide('models.catalog', {
      forCaller({ manifest }: CapabilityCaller) {
        if (manifest.domain !== 'trusted' || manifest.origin !== 'factory' || manifest.id !== 'tano.assistant') {
          throw new Error('未授权访问服务商目录');
        }
        return {
          models: (id: string) => transport()?.models(id, lifetime.signal) ?? Promise.resolve([]),
          quota: (id: string) => transport()?.quota?.(id),
        };
      },
    }, { writes: ['models', 'quota'] });
  },
};
