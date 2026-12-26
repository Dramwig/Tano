// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
/**
 * ADR 0007 S4 & ADR 0006 E4 T3 (shell replaceability) tests:
 * - Generated shell passes preflight, trusted approval, and hot-swap activation
 * - Privileged capability escalation in a shell candidate is rejected at preflight
 * - Human rejection preserves current shell
 * - Failing generated shell automatically rolls back to factory shell and cleans up
 */
import { defineComponent, h } from 'vue';
import { createPinia } from 'pinia';
import { describe, expect, it, vi } from 'vitest';
import {
  createKernel,
  type SandboxExecutor,
  type SandboxHost,
  type SandboxInstance,
  type SandboxedModulePackage,
} from '@tano.page/kernel';
import { FACTORY_SHELL_MODULE_ID, SHELL_HOST_CAPABILITY } from '@tano.page/protocol/shell-host';
import {
  createMinimalAlternativeShell,
  MINIMAL_SHELL_ID,
} from '../../../../examples/workbench-distros/minimal-shell/src/minimal-shell';
import {
  InMemoryBootGuardStore,
  InMemoryModuleStore,
} from '../../../../examples/workbench-distros/board/src/sandbox-runtime';
import { createWorkbenchContributionRegistry } from '../shell/contributions/registry';
import { createAppearanceOverrides } from '../appearance/module-overrides';
import { factoryAgentSuite } from './agent-suite';
import { checkSandboxModule } from './kernel/preflight';
import { createFactoryWorkbenchShell } from '../shells/workbench/factory-shell';
import { createShellManager } from './shell-manager';
import { createTrustedMinimalSurface } from './trust-surface';
import {
  activateInstalledGeneratedShell,
  createKernelShellDefinition,
  preflightGeneratedShell,
  reportGeneratedShellFault,
  stageAndActivateGeneratedShell,
  type GeneratedShellCandidate,
} from './shell-bootstrap';

const StubFactoryView = defineComponent({
  setup: () => () => h('div', { 'data-factory': 'true' }, 'Factory'),
});

function setupHarness() {
  const container = document.createElement('div');
  document.body.append(container);
  const registry = createWorkbenchContributionRegistry();
  const pinia = createPinia();
  const trustSurface = createTrustedMinimalSurface({ document, allowUntrustedForTest: true });
  const manager = createShellManager({ container, registry, trustSurface });
  manager.registerShell(
    createFactoryWorkbenchShell({
      view: StubFactoryView,
      pinia,
      appearances: createAppearanceOverrides(),
    }),
  );
  return {
    container,
    registry,
    trustSurface,
    manager,
    async cleanup() {
      await manager.dispose();
      trustSurface.dispose();
      container.remove();
    },
  };
}

describe('ADR 0007 S4 generated shell hot-swap & T3 verification', () => {
  it('rejects shell candidates requesting privileged kernel capabilities at preflight', () => {
    const bad: GeneratedShellCandidate = {
      id: 'gen.evil-shell',
      version: '0.1.0',
      digest: 'deadbeef12345678',
      provides: [SHELL_HOST_CAPABILITY],
      requires: ['kernel.modules'],
      definition: {
        id: 'gen.evil-shell',
        mount: () => ({ host: { shellId: 'gen.evil-shell', openView() {} }, unmount() {} }),
      },
    };
    const res = preflightGeneratedShell(bad);
    expect(res.ok).toBe(false);
    expect(res.error).toContain('kernel.modules');
  });

  it('hot-swaps an agent-generated shell after trusted approval and keeps recovery reachable', async () => {
    const h = setupHarness();
    await h.manager.activateShell(FACTORY_SHELL_MODULE_ID);
    h.registry.register({
      id: 'notes.user',
      contributions: {
        views: [{ id: 'view:notes', component: StubFactoryView, tab: { label: '笔记', icon: StubFactoryView, scope: 'workspace' } }],
      },
    });

    const candidate: GeneratedShellCandidate = {
      id: 'gen.chat-first-shell',
      version: '1.0.0',
      label: '对话优先外壳',
      digest: 'sha256-abcdef0123456789',
      provides: [SHELL_HOST_CAPABILITY],
      definition: {
        id: 'gen.chat-first-shell',
        mount({ container, registry, trustTrigger }) {
          const el = container.ownerDocument.createElement('section');
          el.dataset.generatedShell = 'chat-first';
          el.textContent = `Views:${registry.views().map((v) => v.id).join(',')}`;
          const btn = container.ownerDocument.createElement('button');
          btn.dataset.openRecovery = 'true';
          btn.onclick = () => trustTrigger.openRecovery();
          el.append(btn);
          container.append(el);
          return {
            host: { shellId: 'gen.chat-first-shell', openView() {} },
            unmount() {
              el.remove();
            },
          };
        },
      },
    };

    const pending = stageAndActivateGeneratedShell(h.manager, h.trustSurface, candidate);
    const approveBtn = document.querySelector('button[data-tano-trust-action="approve"]') as HTMLButtonElement;
    expect(approveBtn).not.toBeNull();
    approveBtn.click();

    const outcome = await pending;
    expect(outcome.ok).toBe(true);
    expect(h.manager.getStatus().activeShellId).toBe('gen.chat-first-shell');
    expect(h.container.querySelector('[data-generated-shell="chat-first"]')?.textContent).toContain('view:notes');

    // Recovery remains reachable from the generated shell
    (h.container.querySelector('button[data-open-recovery="true"]') as HTMLButtonElement).click();
    expect(h.trustSurface.recovery.isRecoveryDialogOpen()).toBe(true);
    await h.cleanup();
  });

  it('preserves current shell on rejection and auto-rolls back a broken generated shell', async () => {
    const h = setupHarness();
    await h.manager.activateShell(FACTORY_SHELL_MODULE_ID);

    const broken: GeneratedShellCandidate = {
      id: 'gen.broken-shell',
      version: '0.1.0',
      digest: 'sha256-99999999',
      provides: [SHELL_HOST_CAPABILITY],
      definition: {
        id: 'gen.broken-shell',
        mount() {
          throw new Error('Generated shell render failed');
        },
      },
    };

    // 1. User rejects -> stays on factory shell
    const rejPending = stageAndActivateGeneratedShell(h.manager, h.trustSurface, broken);
    (document.querySelector('button[data-tano-trust-action="reject"]') as HTMLButtonElement).click();
    const rejOutcome = await rejPending;
    expect(rejOutcome.ok).toBe(false);
    expect(rejOutcome.stage).toBe('approval');
    expect(h.manager.getStatus().activeShellId).toBe(FACTORY_SHELL_MODULE_ID);

    // 2. User approves broken shell -> auto-rolls back to factory shell & unregisters candidate
    const failPending = stageAndActivateGeneratedShell(h.manager, h.trustSurface, broken);
    (document.querySelector('button[data-tano-trust-action="approve"]') as HTMLButtonElement).click();
    const failOutcome = await failPending;
    expect(failOutcome.ok).toBe(false);
    expect(failOutcome.stage).toBe('activate');
    expect(failOutcome.switchResult?.rolledBackTo).toBe(FACTORY_SHELL_MODULE_ID);
    expect(h.manager.getStatus().activeShellId).toBe(FACTORY_SHELL_MODULE_ID);
    expect(h.manager.listShells()).not.toContain('gen.broken-shell');

    await h.cleanup();
  });

  it('runs end-to-end P4 flow: agent.suite D7 generation -> trusted approval -> user layer -> hot-swap -> runtime fault -> automatic rollback', async () => {
    // Lightweight in-process kernel sandbox executor matching the worker global `kernel` contract
    const createInProcessExecutor = (): SandboxExecutor => ({
      start(pkg: SandboxedModulePackage, host: SandboxHost): SandboxInstance {
        const provided = new Map<string, Record<string, (...args: unknown[]) => unknown>>();
        let disposed = false;
        const kernelGlobal = {
          manifest: pkg.manifest,
          capability(name: string) {
            return new Proxy(
              {},
              {
                get(_target, method: string) {
                  return (...args: unknown[]) =>
                    host.onCall({ kind: 'capability', name, method, args });
                },
              },
            );
          },
          async provide(name: string, impl: Record<string, (...args: unknown[]) => unknown>) {
            provided.set(name, impl);
            await host.onCall({ kind: 'provide', name, methods: Object.keys(impl) });
          },
          onDispose() {},
          log(level: 'info' | 'warn' | 'error', msg: string) {
            host.onLog(level, msg);
          },
        };
        const ready = (async () => {
          const fn = new Function(
            'kernel',
            `"use strict"; return (async () => {\n${pkg.worker}\n})();`,
          ) as (k: typeof kernelGlobal) => Promise<void>;
          await fn(kernelGlobal);
        })();
        return {
          ready,
          async call(name, method, args) {
            if (disposed) throw new Error(`Module ${pkg.manifest.id} disposed`);
            const handler = provided.get(name)?.[method];
            if (typeof handler !== 'function') throw new Error(`Missing ${name}.${method}`);
            return handler(...args);
          },
          async ping() {},
          async probe() { return undefined; },
          terminate() {
            disposed = true;
            provided.clear();
          },
        };
      },
    });

    const h = setupHarness();
    h.registry.register({
      id: 'notes.sample',
      contributions: {
        views: [{ id: 'view:notes', component: StubFactoryView, tab: { label: '笔记', icon: StubFactoryView, scope: 'workspace' } }],
        navigation: [{ id: 'nav:notes', label: '笔记' }],
        status: [{ id: 'status:notes', label: '就绪' }],
      },
    });
    h.manager.registerShell(createMinimalAlternativeShell());

    // 1. Boot real @tano.page/kernel with factoryAgentSuite from seed and unified trust-surface approval
    const moduleStore = new InMemoryModuleStore();
    const kernel = createKernel({
      sandboxExecutor: createInProcessExecutor(),
      bootGuard: new InMemoryBootGuardStore(),
      moduleStore,
      factoryAgentSuite,
      stageCheck: (pkg) => checkSandboxModule(pkg, pkg.manifest.origin),
      approve: (request, signal) => h.trustSurface.approval.presentModuleApproval(request, signal),
      sandboxObserveMs: 0,
    });
    await kernel.load(factoryAgentSuite);

    const harness = kernel.harness()!;
    expect(harness).toBeDefined();
    expect(harness.description.promptHints.some((hint) => hint.includes('shell.host'))).toBe(true);

    // 2. Negative D7 preflight: agent.suite cannot stage a shell requesting privileged `kernel.modules`
    const evilCopy = (await harness.execute('kernel_create_module', {
      manifest: {
        id: 'gen.priv-shell',
        version: '0.1.0',
        abi: 1,
        origin: 'user',
        domain: 'sandboxed',
        provides: [SHELL_HOST_CAPABILITY],
        requires: [{ name: 'kernel.modules' }],
      },
    })) as { copyId: string };
    await harness.execute('kernel_write_module_file', {
      copyId: evilCopy.copyId,
      path: 'worker.js',
      content: 'await kernel.provide("shell.host", { openView() {} });',
    });
    const evilStage = (await harness.execute('kernel_stage', { copyId: evilCopy.copyId })) as {
      ok: boolean;
      error?: string;
    };
    expect(evilStage.ok).toBe(false);
    expect(evilStage.error).toContain('kernel.modules');
    expect(moduleStore.history('gen.priv-shell')).toHaveLength(0);

    // 3. Valid D7 generation: agent.suite creates, stages, and installs `gen.focus-shell` into user layer
    const shellCopy = (await harness.execute('kernel_create_module', {
      manifest: {
        id: 'gen.focus-shell',
        version: '0.1.0',
        abi: 1,
        origin: 'user',
        domain: 'sandboxed',
        provides: [SHELL_HOST_CAPABILITY],
      },
    })) as { copyId: string };
    await harness.execute('kernel_write_module_file', {
      copyId: shellCopy.copyId,
      path: 'worker.js',
      content: `
        let lastOpened = null;
        await kernel.provide('shell.host', {
          openView(viewId) { lastOpened = viewId; return { ok: true, viewId }; },
          closeView() { return { ok: true }; },
          focusNavigation() { return { ok: true }; },
          getLastOpened() { return lastOpened; },
        });
      `,
    });
    const staged = (await harness.execute('kernel_stage', { copyId: shellCopy.copyId })) as {
      ok: boolean;
      draftId: string;
      hash: string;
    };
    expect(staged.ok).toBe(true);

    // Trusted human approval via unified trust-surface dialog
    const installPending = harness.execute('kernel_install', { draftId: staged.draftId }) as Promise<{
      ok: boolean;
    }>;
    await vi.waitFor(() => {
      expect(document.querySelector('dialog[data-tano-trust-surface="decision"]')).not.toBeNull();
    });
    const approveBtn = document.querySelector<HTMLButtonElement>('button[data-tano-trust-action="approve"]')!;
    approveBtn.click();
    const installed = await installPending;
    expect(installed.ok).toBe(true);

    // Persisted in user layer via the single D7 moduleStore path (no second write path)
    const savedHistory = moduleStore.history('gen.focus-shell');
    expect(savedHistory).toHaveLength(1);
    const savedPkg = savedHistory[0].pkg;

    // 4. Hot-swap from minimal shell -> generated shell via shell-bootstrap
    await h.manager.activateShell(FACTORY_SHELL_MODULE_ID);
    await h.manager.activateShell(MINIMAL_SHELL_ID);
    expect(h.manager.getStatus().activeShellId).toBe(MINIMAL_SHELL_ID);

    const openViewSpy = vi.fn();
    const activated = await activateInstalledGeneratedShell(h.manager, {
      id: savedPkg.manifest.id,
      version: savedPkg.manifest.version,
      label: '专注模式外壳',
      digest: savedHistory[0].hash,
      provides: savedPkg.manifest.provides ?? [],
      requires: (savedPkg.manifest.requires ?? []).map((r) => r.name),
      definition: createKernelShellDefinition(savedPkg, {
        getTitle: () => '专注模式外壳',
        openView: openViewSpy,
      }),
    });
    expect(activated.ok).toBe(true);
    expect(h.manager.getStatus().activeShellId).toBe('gen.focus-shell');
    expect(h.container.querySelector('[data-generated-shell="gen.focus-shell"]')).not.toBeNull();

    // Delegating host forwards calls to active generated shell
    const delegating = h.manager.createDelegatingHost();
    delegating.openView('view:notes');
    expect(openViewSpy).toHaveBeenCalledWith('view:notes');

    // 5. Inject runtime fault -> automatically rolls back to previous shell (`example.minimal-shell`)
    const rollbackToPrev = await reportGeneratedShellFault(
      h.manager,
      'gen.focus-shell',
      new Error('Injected runtime crash in generated shell'),
      activated.unregister,
    );
    expect(rollbackToPrev.ok).toBe(false);
    expect(rollbackToPrev.rolledBackTo).toBe(MINIMAL_SHELL_ID);
    expect(h.manager.getStatus().activeShellId).toBe(MINIMAL_SHELL_ID);
    expect(h.manager.listShells()).not.toContain('gen.focus-shell');

    // 6. If previous shell also fails on remount, runtime crash falls all the way back to factory shell
    let prevBroken = false;
    h.manager.registerShell({
      id: 'gen.prev-flaky',
      mount({ container: el }) {
        if (prevBroken) throw new Error('Previous shell failed on remount');
        return {
          host: { shellId: 'gen.prev-flaky', openView() {} },
          unmount() { el.replaceChildren(); },
        };
      },
    });
    await h.manager.activateShell('gen.prev-flaky');
    const secondActivated = await activateInstalledGeneratedShell(h.manager, {
      id: 'gen.crash-on-open',
      version: '0.1.0',
      digest: 'sha256-crash0001',
      provides: [SHELL_HOST_CAPABILITY],
      definition: {
        id: 'gen.crash-on-open',
        mount({ container: el }) {
          return {
            host: {
              shellId: 'gen.crash-on-open',
              openView() {
                throw new Error('Injected openView fault');
              },
            },
            unmount() { el.replaceChildren(); },
          };
        },
      },
    });
    expect(secondActivated.ok).toBe(true);
    expect(h.manager.getStatus().activeShellId).toBe('gen.crash-on-open');

    prevBroken = true;
    delegating.openView('view:notes');
    await vi.waitFor(() => {
      expect(h.manager.getStatus().activeShellId).toBe(FACTORY_SHELL_MODULE_ID);
    });

    await h.cleanup();
  });
});
