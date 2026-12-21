// SPDX-License-Identifier: Apache-2.0
import type { CapabilityCaller, CapabilityConfig, ModuleContext, ModuleManifest } from '@tano.page/kernel';
import { shallowReactive, watch } from 'vue';

/** A collection recipe is a one-way proposal. Only the owning trusted renderer
 * can subscribe. Rows, identifiers, selection and actions never cross this port. */
export function provideCollections(ctx: ModuleContext) {
  const slots = shallowReactive(new Map<string, { owner: string; signal: AbortSignal }>());
  const slotOf = (config: CapabilityConfig, manifest: ModuleManifest) => {
    const slot = (config as { slot?: unknown })?.slot;
    if (typeof slot !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/.test(slot)
      || Object.keys(config as object).length !== 1 || manifest.domain !== 'sandboxed'
      || !manifest.provides?.includes('collection.' + slot)) throw new Error('Expected one matching collection slot and provider');
    return slot;
  };
  ctx.provide('workbench.collections', {
    forCaller(caller: CapabilityCaller) {
      if (caller.manifest.domain !== 'trusted') return {};
      return {
        observe(slot: string, callback: (owner?: string) => void) {
          caller.signal.throwIfAborted();
          if (!caller.manifest.requires?.some(item => item.name === 'collection.' + slot)) {
            throw new Error('Undeclared collection subscription');
          }
          const stop = watch(() => slots.get(slot), entry => callback(entry?.owner), { immediate: true });
          caller.signal.addEventListener('abort', stop, { once: true });
          return () => { caller.signal.removeEventListener('abort', stop); stop(); };
        },
      };
    },
  }, {
    documentation: {
      description: '向宿主列表提交声明式布局。提供 collection.<slot>.describe()，不读取列表数据，不能执行操作。',
      configSchema: { type: 'object', required: ['slot'], additionalProperties: false,
        properties: { slot: { type: 'string', pattern: '^[a-z][a-z0-9-]{0,47}$' } } },
    },
    binding: {
      validate(config, manifest) { slotOf(config, manifest); },
      describe: (config, manifest) => ['提供列表布局 · ' + slotOf(config, manifest) + ' · 不读取条目或内容'],
      bind(owner, config, caller) {
        const slot = slotOf(config, caller.manifest);
        const previous = slots.get(slot);
        const binding = { owner, signal: caller.signal };
        slots.set(slot, binding);
        return () => {
          if (slots.get(slot) !== binding) return;
          if (previous && !previous.signal.aborted) slots.set(slot, previous);
          else slots.delete(slot);
        };
      },
    },
  });
}
