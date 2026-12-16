// SPDX-License-Identifier: Apache-2.0
import { createPinia } from 'pinia';
import { describe, expect, it } from 'vitest';
import type { ModuleApproval } from '@tano.page/kernel';
import { WORKBENCH_API_VERSION } from '@tano.page/workbench/distro';
import { InMemoryAppDataStore } from './app-storage';
import { bootBoardWorkbench } from './board-workbench';
import { boardComposedDistro } from './distro';
import {
  createAgentRewrittenDashboardPackage,
  createUserNotesPackage,
  KANBAN_STORAGE_KEY,
} from './sandbox-packages';
import { InMemoryModuleStore } from './sandbox-runtime';

describe('ADR 0003 W7 Distro 1 — Workspace-less Board Distro', () => {
  it('composes L0+L1 manifest with zero workspace or docs modules', () => {
    expect(boardComposedDistro.manifest.workbenchApi).toBe('^0.1.0');
    expect(boardComposedDistro.manifest.product?.name).toBe('Tano Board');
    const ids = boardComposedDistro.manifest.modules.map((m) => m.id);
    expect(ids).toEqual(['board.kanban', 'board.dashboard']);
    expect(ids).not.toContain('tano.workspace');
    expect(ids).not.toContain('tano.editor.markdown');
  });

  it('persists module-scoped app storage with conditional writes (baseHash CAS)', async () => {
    const appStore = new InMemoryAppDataStore();
    const wb = await bootBoardWorkbench({ pinia: createPinia(), appStore });

    const { card, hash } = await wb.getKanban().addCard('First task', 'todo');
    expect(card.title).toBe('First task');
    expect(appStore.keys()).toContain(KANBAN_STORAGE_KEY);

    // Concurrent stale-hash write must be rejected as conflict (never silently overwrite)
    const stale = await wb.getKanban().writeCardsConditional([], 'stale-hash-00000000');
    expect(stale.ok).toBe(false);
    if (!stale.ok) {
      expect(stale.reason).toBe('conflict');
      expect(stale.currentHash).toBe(hash);
    }

    // Matching hash succeeds
    const valid = await wb.getKanban().writeCardsConditional([card], hash);
    expect(valid.ok).toBe(true);
  });

  it('executes commands, settings, tabs, and restores session across reboot', async () => {
    const appStore = new InMemoryAppDataStore();
    const moduleStore = new InMemoryModuleStore();
    const wb1 = await bootBoardWorkbench({ pinia: createPinia(), appStore, moduleStore });

    // Execute contributed command
    const addCmd = wb1.registry.entries('commands').find((c) => c.id === 'board.card.add');
    expect(addCmd).toBeDefined();
    if (addCmd && 'run' in addCmd) await addCmd.run();
    expect(wb1.getLastAddedCard()?.title).toBe('Command Card');

    // Settings contribution registered & persists module-scoped settings
    expect(wb1.registry.entries('settingsPages').some((p) => p.id === 'board.settings')).toBe(true);
    const updatedSettings = await wb1.getKanban().updateSettings({ wipLimit: 3, compactCards: true });
    expect(updatedSettings).toEqual({ wipLimit: 3, compactCards: true });

    // Open second tab and persist session
    await wb1.openTab('view:board-dashboard');
    expect(wb1.getSession()).toEqual({
      openTabs: ['view:board-kanban', 'view:board-dashboard'],
      activeTab: 'view:board-dashboard',
    });

    // Reboot fresh kernel + registry against the same application data store
    const wb2 = await bootBoardWorkbench({ pinia: createPinia(), appStore, moduleStore });
    expect(wb2.getSession()).toEqual({
      openTabs: ['view:board-kanban', 'view:board-dashboard'],
      activeTab: 'view:board-dashboard',
    });
    expect(await wb2.getKanban().listCards()).toHaveLength(1);
    expect(await wb2.getKanban().getSettings()).toEqual({ wipLimit: 3, compactCards: true });
  });

  it('enforces approval-gated install, agent module hot-swap, rollback, and AUTP visibility', async () => {
    const appStore = new InMemoryAppDataStore();
    const moduleStore = new InMemoryModuleStore();
    const approvals: ModuleApproval[] = [];
    let allowApproval = false;

    const wb = await bootBoardWorkbench({
      pinia: createPinia(),
      appStore,
      moduleStore,
      approve: async (req) => {
        approvals.push(req);
        return allowApproval;
      },
    });

    // 1. Approval gate blocks unapproved user module install
    const denied = await wb.installSandboxedModule(createUserNotesPackage('0.1.0'));
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.phase).toBe('approval');

    // 2. Approving installs and activates the sandboxed module
    allowApproval = true;
    const installed = await wb.installSandboxedModule(createUserNotesPackage('0.1.0'));
    expect(installed.ok).toBe(true);
    expect(wb.kernel.inspect().capabilities['board.notes']).toBe('board.notes');

    // 3. AUTP visibility: inspect UI tree & act via AUTP
    const tree = await wb.uiTree.inspect({ format: 'json' });
    expect(tree.protocol).toBe('autp');
    expect(tree.root?.label).toBe('Tano Board');
    const actRes = await wb.uiTree.act(
      {
        nodeId: 'tab:view:board-kanban',
        action: 'add_card',
        args: { title: 'Blocked AUTP Card' },
      },
      { access: 'write' },
    );
    expect(actRes.ok).toBe(true);

    // Add a blocked card so the agent-rewritten dashboard produces a distinct metric
    await wb.getKanban().addCard('Blocked Release Task', 'doing', true);
    const before = await wb.getDashboard().summarize();
    expect(before.version).toBe('0.1.0');
    expect(before.blockedCount).toBeUndefined();

    // 4. Agent rewrites `board.dashboard` and hot-swaps through approval
    const swapped = await wb.installSandboxedModule(
      createAgentRewrittenDashboardPackage('0.2.0-agent'),
    );
    expect(swapped.ok).toBe(true);

    const afterAgent = await wb.getDashboard().summarize();
    expect(afterAgent.version).toBe('0.2.0-agent');
    expect(afterAgent.blockedCount).toBe(1);
    expect(afterAgent.authoredBy).toBe('agent.suite');

    // 5. Rollback restores factory `0.1.0` cleanly
    const rolledBack = await wb.rollbackModule('board.dashboard');
    expect(rolledBack.ok).toBe(true);
    const afterRollback = await wb.getDashboard().summarize();
    expect(afterRollback.version).toBe('0.1.0');
    expect(afterRollback.blockedCount).toBeUndefined();
    expect(approvals.length).toBeGreaterThanOrEqual(3);
  });
});
