// SPDX-License-Identifier: Apache-2.0
import { createKernel } from '@tano.page/kernel';
import type { Pinia } from 'pinia';
import { defineComponent, h } from 'vue';
import { useWorkbenchContributions } from '@tano.page/workbench/distro';

const HelloView = defineComponent({
  name: 'AcmeHelloView',
  setup() {
    return () => h('p', 'Hello from a workspace-less module running on @tano.page/workbench!');
  },
});

export async function bootAcmeWorkbench(pinia: Pinia) {
  const registry = useWorkbenchContributions(pinia);
  const kernel = createKernel({});

  let pingCount = 0;

  await kernel.load({
    manifest: {
      id: 'acme.hello',
      version: '0.1.0',
      abi: 1,
      origin: 'factory',
      domain: 'trusted',
      provides: ['acme.hello'],
      requires: [],
    },
    activate(ctx) {
      const disposeContributions = registry.register({
        id: 'acme.hello',
        contributions: {
          resources: [{ id: 'hello', scheme: 'hello', label: 'Hello Resource' }],
          buffers: [
            {
              id: 'acme.hello.buffers',
              schemes: ['hello'],
              list: () => [],
              isDirty: () => false,
              flush: async () => ({ status: 'saved' as const }),
            },
          ],
          tabViews: [{ id: 'view:hello', component: HelloView, home: true }],
          commands: [
            {
              id: 'acme.ping',
              label: 'Ping Acme Module',
              category: 'Acme',
              run: () => {
                pingCount += 1;
              },
            },
          ],
        },
      });
      ctx.provide('acme.hello', {
        ping: () => ++pingCount,
        count: () => pingCount,
      });
      ctx.onDispose(() => {
        void disposeContributions();
      });
    },
  });

  return {
    kernel,
    registry,
    getPingCount: () => pingCount,
  };
}
