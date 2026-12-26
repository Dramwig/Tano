// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { defineComponent, h } from 'vue';
import { createPinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KERNEL_ABI_VERSION, type ModuleApproval } from '@tano.page/kernel';
import { FACTORY_SHELL_MODULE_ID } from '@tano.page/protocol/shell-host';
import { parsePluginPackage } from '@tano.page/protocol';
import { createAppearanceOverrides } from '../../appearance/module-overrides';
import type { ProfileTicket } from '../../composition/profiles';
import { requestKernelPluginApproval } from '../../plugins/runtime/kernel-plugin-bridge';
import { createWorkbenchContributionRegistry } from '../../shell/contributions/registry';
import { createFactoryWorkbenchShell } from '../../shells/workbench/factory-shell';
import { createFactoryAgentRestore } from '../kernel/restore-agent';
import { createShellManager } from '../shell-manager';
import { createTrustedMinimalSurface, type TrustedSurfaceTrigger } from './index';

const StubFactoryView = defineComponent({
  setup: () => () => h('div', { 'data-factory-shell-view': 'true' }, 'Factory Workbench'),
});

const sampleModuleApproval: ModuleApproval = {
  operation: 'install',
  manifest: {
    id: 'local.kanban',
    version: '1.0.0',
    origin: 'user',
    domain: 'sandboxed',
    abi: KERNEL_ABI_VERSION,
    requires: [{ name: 'workspace.files' }],
    surfaces: ['view'],
  },
  takesRoot: false,
  bytes: 256,
  hash: 'b'.repeat(64),
  diff: '+export const ok = true;',
  bindings: ['添加视图「看板」'],
  report: { errors: [], warnings: [] },
};

const sampleProfileTicket = {
  target: {
    current: { id: 'default', name: '默认档案' },
    document: { revision: 3 },
  },
  composition: {
    selection: { suites: ['docs'], home: 'view:future', modules: { 'future.on': true, 'future.off': false } },
    enable: ['tano.plans'],
    disable: [],
    absentModules: [],
    absentSuites: [],
    installations: [],
    modules: [],
  },
} as unknown as ProfileTicket;

const samplePluginPackage = parsePluginPackage(
  JSON.stringify({
    packageVersion: 1,
    manifest: {
      manifestVersion: 2,
      id: 'notes-helper',
      name: 'Notes Helper',
      version: '1.0.0',
      description: 'Notes helper plugin',
      apiVersion: 1,
      objectTypes: [],
      permissions: ['documents.read', 'storage'],
    },
    source: 'export default function activate() {}',
  }),
);

afterEach(() => {
  document.body.replaceChildren();
});

describe('TrustedMinimalSurface (ADR 0007 S4 / P2)', () => {
  it('renders approval decisions independently of shell DOM, enforces event.isTrusted, and uses no shell CSS vars', async () => {
    const surface = createTrustedMinimalSurface({ document });
    const pending = surface.approval.presentDecision({
      title: '批准能力授权',
      summary: '模块请求只读访问工作区',
      details: ['SHA-256: abc123'],
    });

    const dialog = document.querySelector<HTMLDialogElement>('dialog[data-tano-trust-surface="decision"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.style.cssText).not.toContain('var(--');
    expect(dialog!.style.cssText.toLowerCase()).toContain('canvas');

    const approveBtn = dialog!.querySelector('button[data-tano-trust-action="approve"]') as HTMLButtonElement;
    // Synthetic click (isTrusted === false) must be ignored in production mode.
    approveBtn.click();
    expect(document.querySelector('dialog[data-tano-trust-surface="decision"]')).not.toBeNull();

    // Cancel via Escape / cancel event still closes safely as rejected.
    dialog!.dispatchEvent(new Event('cancel', { cancelable: true }));
    await expect(pending).resolves.toBe(false);
    surface.dispose();
  });

  it('exposes only a read-only TrustedSurfaceTrigger to shells so shells cannot render, clip, or prefill approvals', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const registry = createWorkbenchContributionRegistry();
    const surface = createTrustedMinimalSurface({ document, allowUntrustedForTest: true });
    const manager = createShellManager({ container, registry, trustSurface: surface });

    let receivedTrigger: TrustedSurfaceTrigger | undefined;
    manager.registerShell({
      id: 'example.restricted-shell',
      mount({ container: el, trustTrigger }) {
        receivedTrigger = trustTrigger;
        const root = document.createElement('div');
        el.append(root);
        return {
          host: { shellId: 'example.restricted-shell', openView() {} },
          unmount() { root.remove(); },
        };
      },
    });

    const res = await manager.activateShell('example.restricted-shell');
    expect(res.ok).toBe(true);
    expect(receivedTrigger).toBeDefined();
    expect(Object.isFrozen(receivedTrigger)).toBe(true);
    expect(Object.keys(receivedTrigger!)).toEqual(['openRecovery']);
    expect('presentDecision' in receivedTrigger!).toBe(false);
    expect('approval' in receivedTrigger!).toBe(false);
    expect(() => {
      (receivedTrigger as unknown as Record<string, unknown>).openRecovery = () => {};
    }).toThrow();

    // Trigger can only open the host-owned recovery dialog.
    receivedTrigger!.openRecovery();
    expect(surface.recovery.isRecoveryDialogOpen()).toBe(true);
    surface.recovery.closeRecoveryDialog();

    await manager.dispose();
    surface.dispose();
    container.remove();
  });

  it.each(['factory', 'headless'] as const)(
    'presents and enforces every approval type in %s mode via trust-surface',
    async (mode) => {
      const container = document.createElement('div');
      document.body.append(container);
      const registry = createWorkbenchContributionRegistry();
      const pinia = createPinia();
      const onRestoreFactoryShell = vi.fn();
      const surface = createTrustedMinimalSurface({
        document,
        onRestoreFactoryShell,
        allowUntrustedForTest: true,
      });
      const manager = createShellManager({ container, registry, trustSurface: surface });
      manager.registerShell(
        createFactoryWorkbenchShell({
          view: StubFactoryView,
          pinia,
          appearances: createAppearanceOverrides(),
        }),
      );

      await manager.activateShell(FACTORY_SHELL_MODULE_ID);
      if (mode === 'headless') {
        await manager.deactivateShell('P2 test disabled tano.shell.workbench');
        expect(manager.getStatus().mode).toBe('headless');
        expect(surface.recovery.isHeadlessBannerVisible()).toBe(true);
      } else {
        expect(manager.getStatus().mode).toBe('factory');
        expect(container.querySelector('[data-factory-shell-view="true"]')).not.toBeNull();
      }

      const approveActiveDialog = () => {
        const dialog = document.querySelector<HTMLDialogElement>('dialog[data-tano-trust-surface="decision"]');
        expect(dialog).not.toBeNull();
        expect(dialog!.style.cssText).not.toContain('var(--');
        const btn = dialog!.querySelector<HTMLButtonElement>('button[data-tano-trust-action="approve"]')!;
        btn.click();
        return dialog!;
      };

      // 1. Composition change (user)
      const compUser = surface.approval.presentProfileApproval(sampleProfileTicket, '启用计划模块', false);
      const profileText = approveActiveDialog().textContent;
      expect(profileText).toContain('确认组合变更');
      expect(profileText).toContain('首页  view:future');
      expect(profileText).toContain('手动开  future.on');
      expect(profileText).toContain('手动关  future.off');
      await expect(compUser).resolves.toBe(true);

      // 2. Agent composition proposal
      const compAgent = surface.approval.presentProfileApproval(sampleProfileTicket, 'Agent 建议启用计划', true);
      expect(approveActiveDialog().textContent).toContain('Agent 提议调整组合');
      await expect(compAgent).resolves.toBe(true);

      // 3. Sandbox module approval
      const modApproval = surface.approval.presentModuleApproval(sampleModuleApproval);
      const modDialog = approveActiveDialog();
      expect(modDialog.textContent).toContain('批准运行沙箱模块');
      expect(modDialog.textContent).toContain('local.kanban');
      await expect(modApproval).resolves.toBe(true);

      // 4. Plugin permission authorization
      const pluginApproval = requestKernelPluginApproval(samplePluginPackage, {
        document,
        allowUntrustedForTest: true,
      });
      await vi.waitFor(() => {
        expect(document.querySelector('dialog[data-tano-trust-surface="decision"]')).not.toBeNull();
      });
      const pluginDialog = approveActiveDialog();
      expect(pluginDialog.textContent).toContain('notes-helper');
      await expect(pluginApproval).resolves.toBe(true);

      // 5. Factory agent restore confirmation
      const restoreAgent = vi.fn().mockResolvedValue({ ok: true, version: '1.0.0' });
      const report = vi.fn();
      const triggerRestore = createFactoryAgentRestore(restoreAgent, report, document, {
        allowUntrustedForTest: true,
      });
      triggerRestore();
      expect(approveActiveDialog().textContent).toContain('恢复出厂 Agent');
      await vi.waitFor(() => expect(restoreAgent).toHaveBeenCalledOnce());

      // 6. Factory shell recovery reachable in both modes
      if (mode === 'headless') {
        const restoreShellBtn = document.querySelector<HTMLButtonElement>(
          '[data-tano-trust-surface="headless-banner"] button[data-tano-recovery-action="restore-factory-shell"]',
        )!;
        restoreShellBtn.click();
        expect(onRestoreFactoryShell).toHaveBeenCalledOnce();
      } else {
        surface.shellTrigger.openRecovery();
        expect(surface.recovery.isRecoveryDialogOpen()).toBe(true);
        surface.recovery.closeRecoveryDialog();
      }

      await manager.dispose();
      surface.dispose();
      container.remove();
    },
  );

  it('never grants new authorizations when replacing the active shell', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const registry = createWorkbenchContributionRegistry();
    const pinia = createPinia();
    // Production mode: allowUntrustedForTest is NOT enabled.
    const surface = createTrustedMinimalSurface({ document });
    const manager = createShellManager({ container, registry, trustSurface: surface });
    manager.registerShell(
      createFactoryWorkbenchShell({
        view: StubFactoryView,
        pinia,
        appearances: createAppearanceOverrides(),
      }),
    );
    manager.registerShell({
      id: 'example.alt-shell',
      mount({ container: el }) {
        const root = document.createElement('div');
        el.append(root);
        return {
          host: { shellId: 'example.alt-shell', openView() {} },
          unmount() { root.remove(); },
        };
      },
    });

    await manager.activateShell(FACTORY_SHELL_MODULE_ID);
    const switchResult = await manager.activateShell('example.alt-shell');
    expect(switchResult.ok).toBe(true);
    expect(manager.getStatus().activeShellId).toBe('example.alt-shell');

    // After switching shells, module approval still requires trusted human approval (synthetic click fails).
    const pendingModule = surface.approval.presentModuleApproval(sampleModuleApproval);
    const dialog = document.querySelector<HTMLDialogElement>('dialog[data-tano-trust-surface="decision"]')!;
    dialog.querySelector<HTMLButtonElement>('button[data-tano-trust-action="approve"]')!.click();
    expect(dialog.isConnected).toBe(true);
    dialog.querySelector<HTMLButtonElement>('button[data-tano-trust-action="reject"]')!.click();
    await expect(pendingModule).resolves.toBe(false);

    // Same for composition approval after switching shells.
    const pendingProfile = surface.approval.presentProfileApproval(sampleProfileTicket, '切换外壳后尝试变更', true);
    const profileDialog = document.querySelector<HTMLDialogElement>('dialog[data-tano-trust-surface="decision"]')!;
    profileDialog.querySelector<HTMLButtonElement>('button[data-tano-trust-action="approve"]')!.click();
    expect(profileDialog.isConnected).toBe(true);
    profileDialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await expect(pendingProfile).resolves.toBe(false);

    await manager.dispose();
    surface.dispose();
    container.remove();
  });
});
