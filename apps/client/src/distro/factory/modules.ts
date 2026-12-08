// SPDX-License-Identifier: Apache-2.0
import { KERNEL_ABI_VERSION, type createKernel, type ModuleContext } from '@tano/kernel';
import {
  factoryContributions,
  type FactoryContributionContext,
  type FactoryContributionDefinition,
  type WorkbenchContributionGroup,
  type WorkbenchContributionRegistry,
  type WorkbenchContributions,
} from '@tano/workbench/distro';
import { version } from '../../../package.json';

const names = {
  tabViews: 'workbench.factory.tab-views',
  fileHandlers: 'workbench.factory.file-handlers',
  sidebarItems: 'workbench.factory.sidebar-items',
  headerItems: 'workbench.factory.header-items',
  topbarItems: 'workbench.factory.topbar-items',
  documentToolItems: 'workbench.factory.document-tools',
  commands: 'workbench.factory.commands',
  commandSources: 'workbench.factory.command-sources',
  settingsPages: 'workbench.factory.settings-pages',
  regions: 'workbench.factory.regions',
  uiTreeProviders: 'workbench.factory.ui-tree',
} satisfies Record<keyof WorkbenchContributions, string>;

export const factoryCapabilityNames = Object.values(names);
const trustedRegistry = Symbol('workbench contribution registry');
type FactoryHandle = { [trustedRegistry]: WorkbenchContributionRegistry };

export function provideFactoryContributionCapabilities(ctx: ModuleContext, registry: WorkbenchContributionRegistry) {
  // Worker RPC only resolves named methods. This handle has no string-keyed API.
  const handle: FactoryHandle = Object.freeze({ [trustedRegistry]: registry });
  for (const name of factoryCapabilityNames) ctx.provide(name, handle);
}

export function createFactoryModuleLoader(
  kernel: Pick<ReturnType<typeof createKernel>, 'load' | 'unload'>,
  registry: WorkbenchContributionRegistry,
  context: FactoryContributionContext,
  options: {
    conversation?: import('../sandbox-workbench/conversation').ClientConversation;
    definitions?: readonly FactoryContributionDefinition[];
    onError(id: string, error: unknown): void;
  },
) {
  const definitions = options.definitions ?? factoryContributions;
  const modules = new Map(definitions.filter(({ id }) => id !== 'shell').map(group => ['tano.' + group.id, group]));
  const active = new Map<string, () => Promise<void>>();
  let pending: Promise<void> = Promise.resolve();
  registry.setGroupOrder(definitions.map(({ id }) => id));

  function serialize(task: () => Promise<void>) {
    const result = pending.then(task);
    pending = result.catch(() => {});
    return result;
  }

  async function load(id: string) {
    const definition = modules.get(id);
    if (!definition) throw new Error('Unknown factory contribution module: ' + id);
    if (active.has(id)) return;
    const contributions = definition.create(context);
    if (!contributions) return; // Feature and platform gates belong to the definition.
    const group: WorkbenchContributionGroup = { id: definition.id, contributions, keepUnavailable: true };
    const requires = (Object.keys(contributions) as (keyof WorkbenchContributions)[]).map(point => ({ name: names[point] }));
    const conversation = id === 'tano.assistant' && options.conversation;
    try {
      await kernel.load({
        manifest: { id, version, origin: 'factory', domain: 'trusted', abi: KERNEL_ABI_VERSION, requires,
          ...(conversation && { provides: ['assistant.session', 'assistant.conversation'] }) },
        activate(ctx) {
          if (conversation) conversation.provide(ctx, context.pinia);
          const handles = requires.map(({ name }) => ctx.capability<FactoryHandle>(name));
          if (!handles.length || handles.some(handle => handle[trustedRegistry] !== registry))
            throw new Error('Factory contribution capability is unavailable: ' + id);
          const withdraw = handles[0][trustedRegistry].register(group);
          active.set(id, withdraw);
          ctx.onDispose(async () => {
            try {
              await withdraw();
            } finally {
              active.delete(id);
            }
          });
        },
      });
    } catch (error) {
      registry.rememberUnavailable(group);
      throw error;
    }
  }

  async function unload(id: string) {
    if (!modules.has(id)) throw new Error('Unknown factory contribution module: ' + id);
    const withdraw = active.get(id);
    if (!withdraw) return;
    // Decline an unload on save failure before the kernel begins irreversible disposal.
    await withdraw();
    await kernel.unload(id);
  }

  return {
    async start(signal?: AbortSignal) {
      for (const id of modules.keys()) {
        signal?.throwIfAborted();
        try {
          await serialize(() => load(id));
        } catch (error) {
          options.onError(id, error);
        }
      }
    },
    load: (id: string) => serialize(() => load(id)),
    unload: (id: string) => serialize(() => unload(id)),
    async stop() {
      for (const id of [...active.keys()].reverse()) await serialize(() => unload(id));
    },
    list: () => [...modules.keys()].map(id => ({ id, active: active.has(id) })),
  };
}
