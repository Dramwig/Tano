// SPDX-License-Identifier: Apache-2.0
import { defineAsyncComponent, defineComponent, h, type PropType } from 'vue';
import type { WorkspacePane } from '@tano.page/protocol';
import type { DocumentTab } from '../../stores/workspace-types';
import {
  useWorkbenchStore,
  type FactoryCapabilityContext,
  type FactoryContributionDefinition,
  type FileHandlerContribution,
} from '@tano.page/workbench/protocol-registry';
import type { ScopedContributionHandle } from '@tano.page/workbench/distro';
import { parseDirectoryLayout, standaloneLayout, type DirectoryLayout } from './layout';

const Pane = defineAsyncComponent(() => import('./FolderPane.vue'));
function handler(layout: DirectoryLayout, live: () => boolean): FileHandlerContribution {
  return {
    id: 'folder-home',
    renderWhileLoading: true,
    component: defineComponent({
      inheritAttrs: false,
      props: {
        pane: { type: Object as PropType<WorkspacePane>, required: true },
        tab: Object as PropType<DocumentTab>,
      },
      setup: props => () => live() ? h(Pane, { ...props, layout, live }) : null,
    }),
    matches: ({ tab, tabId }) => live() && (!!tab?.directory || tabId.startsWith('directory:')),
    async refresh() {
      if (!live()) return;
      const store = useWorkbenchStore<{ refreshWorkspaceIndex?: () => Promise<void> }>();
      await store.refreshWorkspaceIndex?.();
    },
  };
}

interface Layouts { observe(slot: string, listener: (owner?: string) => void): () => void }
interface Provider { describe(): Promise<unknown> }

// The collection owner supplies a bounded plan, never a callback or a file identity.
// Every binding change invalidates both pending RPC and clicks in a retiring pane.
export function bindDirectoryRenderer(ctx: FactoryCapabilityContext, standalone: boolean) {
  const layouts = ctx.optionalCapability<Layouts>('workbench.collections');
  if (!layouts && !standalone) return;
  const handlers = ctx.capability<ScopedContributionHandle<'fileHandlers'>>('workbench.factory.file-handlers');
  let generation = 0;
  let remove: (() => Promise<void>) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let wakeWaiter: (() => void) | undefined;
  function reset() {
    ++generation;
    clearTimeout(timer);
    wakeWaiter?.();
    wakeWaiter = undefined;
    void remove?.();
    remove = undefined;
  }
  async function refresh(owner?: string) {
    reset();
    if (!owner || ctx.signal.aborted) return;
    const current = generation;
    const live = () => !ctx.signal.aborted && generation === current;
    try {
      let layout = standaloneLayout;
      if (layouts) {
        const deadline = Date.now() + 1500;
        let provider = ctx.optionalCapability<Provider>('collection.directory');
        while (!provider && live() && Date.now() < deadline) {
          await new Promise<void>(resolve => {
            wakeWaiter = resolve;
            timer = setTimeout(() => {
              wakeWaiter = undefined;
              resolve();
            }, 25);
          });
          provider = ctx.optionalCapability<Provider>('collection.directory');
        }
        if (!live() || !provider) return;
        const remaining = Math.max(100, deadline - Date.now());
        const data = await Promise.race([
          provider.describe(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('Directory layout timed out')), remaining);
          }),
        ]);
        if (!live() || !ctx.optionalCapability('collection.directory')) return;
        layout = parseDirectoryLayout(data);
      }
      if (!live()) return;
      remove = handlers.register('folder-home', [handler(layout, live)], {
        keepUnavailable: true, managedPreflight: true, // This renderer owns no mutable buffers.
      });
    } catch (error) {
      if (live()) ctx.log('warn', 'Directory layout unavailable: ' + String(error));
    } finally {
      if (live()) {
        clearTimeout(timer);
        wakeWaiter = undefined;
      }
    }
  }
  const stop = layouts?.observe('directory', refresh);
  if (!layouts) void refresh('standalone');
  ctx.onDispose(() => { stop?.(); reset(); });
}

/** Legacy component consumers keep the static presentation. No factory loader
 * routes the sandbox module ID through this compatibility export. */
export const folderHomeContribution: FactoryContributionDefinition = {
  id: 'folder-home',
  create: () => ({ fileHandlers: [handler(standaloneLayout, () => true)] }),
};
