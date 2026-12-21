// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
/**
 * ADR 0007 S3 & S6 (Phase P3) acceptance tests:
 * - Single-window `shell.host` switching with automatic fallback (previous -> factory -> headless)
 * - Real loadable minimal alternative shell (`examples/workbench-distros/minimal-shell`) consuming
 *   ONLY intent-based contributions (`views`, `navigation`, `status`, `viewStatusItems`, `viewActionItems`)
 * - Real kernel-sandboxed kanban module (`examples/workbench-distros/board` `createKanbanPackage`)
 *   loaded through `@tano.page/kernel` and running unchanged across factory shell, minimal shell, and headless mode
 * - Shell-independent AUTP module subtree root (`module:board.kanban`) wired into live `WorkbenchUiTreeHost`
 *   passing identical assertions across all three shell modes
 * - Trusted minimal surface approval & recovery working across all three shell states without granting new permissions
 */
import { defineComponent, h } from 'vue';
import { createPinia } from 'pinia';
import { describe, expect, it, vi } from 'vitest';
import { createKernel } from '@tano.page/kernel';
import { FACTORY_SHELL_MODULE_ID, SHELL_HOST_CAPABILITY } from '@tano.page/protocol/shell-host';
import {
  createMinimalAlternativeShell,
  MINIMAL_SHELL_ID,
  MINIMAL_SHELL_MANIFEST,
} from '../../../../examples/workbench-distros/minimal-shell/src/minimal-shell';
import { InMemoryAppDataStore } from '../../../../examples/workbench-distros/board/src/app-storage';
import {
  createKanbanPackage,
  type BoardCard,
} from '../../../../examples/workbench-distros/board/src/sandbox-packages';
import {
  createBoardSandboxExecutor,
  InMemoryBootGuardStore,
  InMemoryModuleStore,
} from '../../../../examples/workbench-distros/board/src/sandbox-runtime';
import { createWorkbenchContributionRegistry } from '../shell/contributions/registry';
import { createAppearanceOverrides } from '../appearance/module-overrides';
import { WorkbenchUiTreeHost } from '../ui-tree/registry';
import {
  createShellIndependentRootProvider,
  moduleAutpRootId,
} from '../ui-tree/module-roots';
import { createFactoryWorkbenchShell } from '../shells/workbench/factory-shell';
import { createShellManager } from './shell-manager';
import { createTrustedMinimalSurface } from './trust-surface';

const StubView = defineComponent({
  setup: () => () => h('div', { 'data-factory-shell-view': 'true' }, 'Factory Workbench'),
});

describe('ADR 0007 S3/S6 replaceable shell & shell-independent AUTP (P3)', () => {
  it('loads the real minimal-shell manifest and runs a real kernel-sandboxed kanban module unchanged across factory, minimal, and headless modes', async () => {
    expect(MINIMAL_SHELL_MANIFEST.id).toBe(MINIMAL_SHELL_ID);
    expect(MINIMAL_SHELL_MANIFEST.provides).toContain(SHELL_HOST_CAPABILITY);
    expect(MINIMAL_SHELL_MANIFEST.consumes).toEqual([
      'workbench.views',
      'workbench.navigation',
      'workbench.status',
      'workbench.view-status',
      'workbench.view-actions',
    ]);

    const container = document.createElement('div');
    document.body.append(container);
    const registry = createWorkbenchContributionRegistry();
    const pinia = createPinia();

    // 1. Boot a real @tano.page/kernel and load the sandboxed kanban module (`board.kanban`)
    const storage = new InMemoryAppDataStore();
    const kanbanPkg = createKanbanPackage('0.1.0');
    const kernel = createKernel({
      storage: storage.asStorageDriver(),
      sandboxExecutor: createBoardSandboxExecutor(),
      bootGuard: new InMemoryBootGuardStore(),
      moduleStore: new InMemoryModuleStore(),
      approve: async () => true,
      factorySeeds: [kanbanPkg],
      sandboxObserveMs: 0,
    });
    await kernel.load(kanbanPkg);

    // Seed initial card via the kernel capability interface
    type KanbanApi = {
      listCards(): Promise<BoardCard[]>;
      addCard(title: string, column?: 'todo' | 'doing' | 'done'): Promise<{ card: BoardCard; hash: string }>;
      moveCard(id: string, column: 'todo' | 'doing' | 'done'): Promise<{ cards: BoardCard[]; hash: string }>;
    };
    let readKanban!: () => KanbanApi;
    await kernel.load({
      manifest: {
        id: 'test.kanban-bridge',
        version: '0.1.0',
        abi: 1,
        origin: 'factory',
        domain: 'trusted',
        requires: [{ name: 'board.kanban' }],
      },
      activate(ctx) {
        readKanban = () => ctx.capability<KanbanApi>('board.kanban');
      },
    });
    const callKanban = async <K extends keyof KanbanApi>(
      method: K,
      ...args: Parameters<KanbanApi[K]>
    ): Promise<Awaited<ReturnType<KanbanApi[K]>>> => {
      const cap = readKanban() as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
      return (await cap[method](...args)) as Awaited<ReturnType<KanbanApi[K]>>;
    };

    await callKanban('addCard', '编写规格', 'todo');

    // Register intent-based contributions for `board.kanban` (zero shell assumptions)
    const withdrawKanban = registry.register({
      id: 'board.kanban',
      contributions: {
        views: [{ id: 'view:kanban', component: StubView, tab: { label: '看板', icon: StubView, scope: 'workspace' } }],
        navigation: [{ id: 'nav:kanban', label: '看板', hints: { priority: 'primary' } }],
        status: [{ id: 'status:kanban', label: '看板已就绪' }],
        viewStatusItems: [{ id: 'vstatus:kanban', label: '待办 1 项' }],
        viewActionItems: [{ id: 'vaction:kanban-add', label: '新建卡片' }],
      },
    });

    let manager!: ReturnType<typeof createShellManager>;
    const trustSurface = createTrustedMinimalSurface({
      document,
      onRestoreFactoryShell: async () => {
        await manager.restoreFactoryShell();
      },
      allowUntrustedForTest: true,
    });
    manager = createShellManager({ container, registry, trustSurface });
    manager.registerShell(
      createFactoryWorkbenchShell({
        view: StubView,
        pinia,
        appearances: createAppearanceOverrides(),
      }),
    );
    manager.registerShell(createMinimalAlternativeShell());

    // Live AUTP host wired with shell-independent `module:<id>` subtree root
    const uiTree = new WorkbenchUiTreeHost(
      createShellIndependentRootProvider({
        hostVersion: '0.22.1',
        getShellId: () => manager.getStatus().activeShellId,
        listModuleIds: () => registry.groupIds(),
      }),
    );
    const detachAutp = uiTree.registerModuleProvider({
      moduleId: 'board.kanban',
      async provideNodes() {
        const cards = await callKanban('listCards');
        return cards.map((card) => ({
          id: `${moduleAutpRootId('board.kanban')}/${card.id}`,
          kind: 'card',
          label: `${card.title} (${card.column})`,
          actions: [{ name: 'move_done', description: '移至完成', risk: 'reversible' as const }],
        }));
      },
      async executeAction(nodeId, action) {
        if (action === 'move_done') {
          const cardId = nodeId.split('/').pop()!;
          await callKanban('moveCard', cardId, 'done');
          uiTree.bumpRevision();
          return { message: 'moved' };
        }
      },
    });

    // Shell-independent acceptance suite: ONLY asserts via `module:board.kanban` AUTP & `board.kanban` capability
    async function assertKanbanAutpAndTrust(expectedShellId: string | null, expectedLabel: string) {
      expect(manager.getStatus().activeShellId).toBe(expectedShellId);
      const inspected = await uiTree.inspect({ nodeId: moduleAutpRootId('board.kanban'), format: 'json' });
      expect(inspected.protocol).toBe('autp');
      expect(inspected.root?.id).toBe('module:board.kanban');
      expect(inspected.root?.children?.[0]?.id).toBe('module:board.kanban/card-1');
      expect(inspected.root?.children?.[0]?.label).toBe(expectedLabel);

      // Trusted approval works independently of shell
      const decision = trustSurface.approval.presentDecision({
        title: '审批测试',
        summary: `外壳：${expectedShellId ?? 'headless'}`,
      });
      (document.querySelector('button[data-tano-trust-action="approve"]') as HTMLButtonElement).click();
      await expect(decision).resolves.toBe(true);
    }

    // 1. Factory shell
    const res1 = await manager.activateShell(FACTORY_SHELL_MODULE_ID);
    expect(res1.ok).toBe(true);
    expect(container.querySelector('[data-factory-shell-view="true"]')).not.toBeNull();
    await assertKanbanAutpAndTrust(FACTORY_SHELL_MODULE_ID, '编写规格 (todo)');

    // 2. Real minimal alternative shell (loaded from examples/workbench-distros/minimal-shell)
    const res2 = await manager.activateShell(MINIMAL_SHELL_ID);
    expect(res2.ok).toBe(true);
    expect(container.querySelector('[data-minimal-nav-id="nav:kanban"]')?.textContent).toBe('看板');
    expect(container.querySelector('[data-minimal-status-id="status:kanban"]')?.textContent).toBe('看板已就绪');
    expect(container.querySelector('[data-minimal-view-status-id="vstatus:kanban"]')?.textContent).toBe('待办 1 项');
    const actionBtn = container.querySelector<HTMLButtonElement>('[data-minimal-view-action-id="vaction:kanban-add"]')!;
    expect(actionBtn.textContent).toBe('新建卡片');
    await assertKanbanAutpAndTrust(MINIMAL_SHELL_ID, '编写规格 (todo)');

    // Execute AUTP write action against the kernel-sandboxed kanban module in minimal shell
    const actRes = await uiTree.act(
      { nodeId: 'module:board.kanban/card-1', action: 'move_done' },
      { access: 'write', allowConfirmed: true },
    );
    expect(actRes.ok).toBe(true);
    const updatedCards = await callKanban('listCards');
    expect(updatedCards[0].column).toBe('done');

    // 3. Headless mode (no shell): kernel module stays alive, AUTP reflects state, trusted banner restores factory shell
    await manager.deactivateShell('user disabled shell');
    expect(trustSurface.recovery.isHeadlessBannerVisible()).toBe(true);
    await assertKanbanAutpAndTrust(null, '编写规格 (done)');

    const restoreBtn = document.querySelector(
      '[data-tano-trust-surface="headless-banner"] button[data-tano-recovery-action="restore-factory-shell"]',
    ) as HTMLButtonElement;
    restoreBtn.click();
    await vi.waitFor(() => {
      expect(manager.getStatus().activeShellId).toBe(FACTORY_SHELL_MODULE_ID);
    });
    expect(trustSurface.recovery.isHeadlessBannerVisible()).toBe(false);

    detachAutp();
    await withdrawKanban();
    await manager.dispose();
    trustSurface.dispose();
    container.remove();
  });

  it('rolls back failed candidate shell to previous shell, then to factory shell', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const registry = createWorkbenchContributionRegistry();
    const pinia = createPinia();
    const trustSurface = createTrustedMinimalSurface({ document, allowUntrustedForTest: true });
    const manager = createShellManager({ container, registry, trustSurface });

    manager.registerShell(
      createFactoryWorkbenchShell({
        view: StubView,
        pinia,
        appearances: createAppearanceOverrides(),
      }),
    );
    manager.registerShell(createMinimalAlternativeShell());
    manager.registerShell({
      id: 'broken.shell',
      mount() {
        throw new Error('Candidate shell crashed on mount');
      },
    });

    // Active: minimal shell
    await manager.activateShell(FACTORY_SHELL_MODULE_ID);
    await manager.activateShell(MINIMAL_SHELL_ID);
    expect(manager.getStatus().activeShellId).toBe(MINIMAL_SHELL_ID);

    // Switch to broken shell -> rolls back to previous ('example.minimal-shell')
    const failed = await manager.activateShell('broken.shell');
    expect(failed.ok).toBe(false);
    expect(failed.rolledBackTo).toBe(MINIMAL_SHELL_ID);
    expect(manager.getStatus().activeShellId).toBe(MINIMAL_SHELL_ID);

    // If previous shell also breaks on remount, falls back to factory shell
    let minimalBroken = false;
    manager.registerShell({
      id: 'flaky.shell',
      mount({ container: el }) {
        if (minimalBroken) throw new Error('Flaky remount failure');
        return {
          host: { shellId: 'flaky.shell', openView() {} },
          unmount() {
            el.replaceChildren();
          },
        };
      },
    });
    await manager.activateShell('flaky.shell');
    minimalBroken = true;
    const failedToFactory = await manager.activateShell('broken.shell');
    expect(failedToFactory.ok).toBe(false);
    expect(failedToFactory.rolledBackTo).toBe(FACTORY_SHELL_MODULE_ID);
    expect(manager.getStatus().activeShellId).toBe(FACTORY_SHELL_MODULE_ID);

    await manager.dispose();
    trustSurface.dispose();
    container.remove();
  });
});
