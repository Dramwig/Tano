// SPDX-License-Identifier: Apache-2.0
import {
  createKernel,
  type ApprovalPresenter,
  type InstallResult,
  type ModuleStore,
  type SandboxedModulePackage,
} from '@tano.page/kernel';
import type { Pinia } from 'pinia';
import { defineComponent, h } from 'vue';
import { useWorkbenchContributions } from '@tano.page/workbench/distro';
import { WorkbenchUiTreeHost } from '@tano.page/workbench/ui-tree/registry';
import { InMemoryAppDataStore, type SessionSnapshot } from './app-storage';
import {
  createBoardSandboxExecutor,
  InMemoryBootGuardStore,
  InMemoryModuleStore,
} from './sandbox-runtime';
import {
  createDashboardPackage,
  createKanbanPackage,
  SESSION_STORAGE_KEY,
  type BoardCard,
  type BoardSettings,
  type DashboardSummary,
} from './sandbox-packages';

export interface KanbanCapability {
  listCards(): Promise<BoardCard[]>;
  readWithHash(): Promise<{ cards: BoardCard[]; hash: string }>;
  writeCardsConditional(
    cards: BoardCard[],
    baseHash: string,
  ): Promise<{ ok: true; hash: string } | { ok: false; reason: 'conflict' | 'missing'; currentHash?: string }>;
  addCard(title: string, column?: BoardCard['column'], blocked?: boolean): Promise<{ card: BoardCard; hash: string }>;
  moveCard(id: string, column: BoardCard['column']): Promise<{ cards: BoardCard[]; hash: string }>;
  getSettings(): Promise<BoardSettings>;
  updateSettings(patch: Partial<BoardSettings>): Promise<BoardSettings>;
}

export interface DashboardCapability {
  summarize(): Promise<DashboardSummary>;
}

export interface BootBoardOptions {
  pinia: Pinia;
  appStore?: InMemoryAppDataStore;
  moduleStore?: ModuleStore;
  approve?: ApprovalPresenter;
}

const KanbanView = defineComponent({
  name: 'TanoBoardKanbanView',
  setup: () => () => h('section', 'Tano Board Kanban'),
});

const DashboardView = defineComponent({
  name: 'TanoBoardDashboardView',
  setup: () => () => h('section', 'Tano Board Dashboard'),
});

const BoardSettingsView = defineComponent({
  name: 'TanoBoardSettingsView',
  setup: () => () => h('section', 'Tano Board Settings'),
});

export async function bootBoardWorkbench(options: BootBoardOptions) {
  const appStore = options.appStore ?? new InMemoryAppDataStore();
  const moduleStore = options.moduleStore ?? new InMemoryModuleStore();
  const storageDriver = appStore.asStorageDriver();
  const factoryKanban = createKanbanPackage('0.1.0');
  const factoryDashboard = createDashboardPackage('0.1.0');

  const registry = useWorkbenchContributions(options.pinia);
  const kernel = createKernel({
    storage: storageDriver,
    sandboxExecutor: createBoardSandboxExecutor(),
    bootGuard: new InMemoryBootGuardStore(),
    moduleStore,
    approve: options.approve ?? (async () => true),
    factorySeeds: [factoryKanban, factoryDashboard],
    sandboxObserveMs: 0,
  });

  // Restore saved tab session from application storage
  const rawSession = await storageDriver.read(SESSION_STORAGE_KEY);
  let session: SessionSnapshot = rawSession.content
    ? (JSON.parse(rawSession.content) as SessionSnapshot)
    : { openTabs: ['view:board-kanban'], activeTab: 'view:board-kanban' };

  async function saveSession(next: SessionSnapshot): Promise<void> {
    const cur = await storageDriver.read(SESSION_STORAGE_KEY);
    const res = await storageDriver.writeIfMatch(SESSION_STORAGE_KEY, JSON.stringify(next), cur.hash);
    if (!res.ok) throw new Error(`Session save conflict: ${res.reason}`);
    session = next;
  }

  // Boot sandboxed modules (L0 + L1 only, zero workspace/docs)
  await kernel.load(factoryKanban);
  await kernel.load(factoryDashboard);

  // Trusted shell bridge exposes workbench contribution points for the sandboxed modules
  let latestSummary: DashboardSummary | undefined;
  let lastAddedCard: BoardCard | undefined;
  let readKanban: (() => KanbanCapability) | undefined;
  let readDashboard: (() => DashboardCapability | undefined) | undefined;

  await kernel.load({
    manifest: {
      id: 'board.shell',
      version: '0.1.0',
      abi: 1,
      origin: 'factory',
      domain: 'trusted',
      requires: [
        { name: 'board.kanban' },
        { name: 'board.dashboard', optional: true },
      ],
      provides: ['board.shell'],
    },
    activate(ctx) {
      readKanban = () => ctx.capability<KanbanCapability>('board.kanban');
      readDashboard = () => ctx.optionalCapability<DashboardCapability>('board.dashboard');

      const dispose = registry.register(
        {
          id: 'board.shell',
          contributions: {
            resources: [{ id: 'board', scheme: 'board', label: 'Kanban Board' }],
            buffers: [
              {
                id: 'board.kanban.buffers',
                schemes: ['board'],
                list: () => [],
                isDirty: () => false,
                flush: async () => ({ status: 'saved' as const }),
              },
            ],
            tabViews: [
              { id: 'view:board-kanban', component: KanbanView, home: true },
              { id: 'view:board-dashboard', component: DashboardView },
            ],
            settingsPages: [
              {
                id: 'board.settings',
                label: '看板设置',
                group: 'general',
                terms: 'board kanban wip',
                component: BoardSettingsView,
              },
            ],
            commands: [
              {
                id: 'board.card.add',
                label: '新建看板卡片',
                category: 'Board',
                run: async () => {
                  const res = await ctx.capability<KanbanCapability>('board.kanban').addCard('Command Card', 'todo');
                  lastAddedCard = res.card;
                },
              },
              {
                id: 'board.dashboard.refresh',
                label: '刷新仪表盘指标',
                category: 'Board',
                run: async () => {
                  const dash = ctx.optionalCapability<DashboardCapability>('board.dashboard');
                  if (dash) {
                    latestSummary = await dash.summarize();
                  }
                },
              },
            ],
          },
        },
        true,
      );

      ctx.provide('board.shell', {
        getSession: () => session,
        openTab: async (tabId: string) => {
          const openTabs = session.openTabs.includes(tabId) ? session.openTabs : [...session.openTabs, tabId];
          await saveSession({ openTabs, activeTab: tabId });
        },
      });

      ctx.onDispose(() => {
        void dispose();
      });
    },
  });

  // AUTP / UiTree visibility for agents
  const uiTree = new WorkbenchUiTreeHost({
    hostName: 'tano-board',
    hostVersion: '0.1.0',
    buildRoot: () => ({
      focusedNodeId: `tab:${session.activeTab}`,
      root: {
        id: 'root',
        kind: 'window',
        label: 'Tano Board',
        children: [
          {
            id: 'tab:view:board-kanban',
            kind: 'pane',
            label: 'Kanban Board',
            actions: [
              {
                name: 'add_card',
                description: 'Add a new board card',
                risk: 'reversible',
                paramsSchema: {
                  type: 'object',
                  properties: { title: { type: 'string' } },
                  additionalProperties: false,
                },
              },
            ],
            children: [],
          },
          {
            id: 'tab:view:board-dashboard',
            kind: 'pane',
            label: 'Board Dashboard',
            actions: [
              {
                name: 'refresh',
                description: 'Refresh dashboard metrics',
                risk: 'reversible',
              },
            ],
            children: [],
          },
        ],
      },
    }),
    executeAction: async (nodeId, action, args) => {
      if (nodeId === 'tab:view:board-kanban' && action === 'add_card') {
        const title = typeof args.title === 'string' ? args.title : 'AUTP Card';
        const res = await getKanban().addCard(title, 'todo');
        lastAddedCard = res.card;
        return { message: `Added ${res.card.id}` };
      }
      if (nodeId === 'tab:view:board-dashboard' && action === 'refresh') {
        latestSummary = await getDashboard().summarize();
        return { message: `Refreshed (${latestSummary.total} cards)` };
      }
      throw new Error(`Unsupported AUTP action ${action} on ${nodeId}`);
    },
  });

  function getKanban(): KanbanCapability {
    if (!readKanban) throw new Error('board.kanban is not active');
    return readKanban();
  }

  function getDashboard(): DashboardCapability {
    const dash = readDashboard?.();
    if (!dash) throw new Error('board.dashboard is not active');
    return dash;
  }

  async function installSandboxedModule(pkg: SandboxedModulePackage): Promise<InstallResult> {
    const staged = await kernel.stage(pkg);
    if (!staged.ok) return staged;
    return await kernel.install(staged.draftId);
  }

  async function rollbackModule(id: string): Promise<InstallResult> {
    return await kernel.rollback(id);
  }

  return {
    kernel,
    registry,
    uiTree,
    appStore,
    moduleStore,
    getKanban,
    getDashboard,
    getSession: () => session,
    openTab: async (tabId: string) => {
      const openTabs = session.openTabs.includes(tabId) ? session.openTabs : [...session.openTabs, tabId];
      await saveSession({ openTabs, activeTab: tabId });
    },
    getLatestSummary: () => latestSummary,
    getLastAddedCard: () => lastAddedCard,
    installSandboxedModule,
    rollbackModule,
  };
}
