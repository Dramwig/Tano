// SPDX-License-Identifier: Apache-2.0
/**
 * Supervised hot-swap pipeline for generated/alternative shells (ADR 0007 S4).
 *
 * Follows ADR 0005 D7 (stage -> trusted approval -> activate -> rollback on failure):
 * - Pre-checks candidate manifest (must provide `shell.host`, cannot request privileged kernel capabilities).
 * - Requires explicit human decision on the shell-independent TrustedMinimalSurface.
 * - Activates via ShellManager; if mount or contract probe fails, automatically rolls back
 *   to the previous shell or factory shell and unregisters the broken candidate.
 */
import { SHELL_HOST_CAPABILITY } from '@tano.page/protocol/shell-host';
import type { SandboxedModulePackage } from '@tano.page/kernel';
import type { ShellManager, ShellModuleDefinition, ShellSwitchResult } from './shell-manager';
import type { TrustedMinimalSurface } from './trust-surface';

export interface GeneratedShellCandidate {
  readonly id: string;
  readonly version: string;
  readonly label?: string;
  readonly digest: string;
  readonly provides: readonly string[];
  readonly requires?: readonly string[];
  readonly definition: ShellModuleDefinition;
}

export interface ShellSwapOutcome {
  readonly ok: boolean;
  readonly stage: 'preflight' | 'approval' | 'activate';
  readonly switchResult?: ShellSwitchResult;
  readonly unregister?: () => void;
  readonly error?: string;
}

export interface SandboxedShellHostBridge {
  openView?(viewId: string): void;
  closeView?(viewId: string): void;
  focusNavigation?(navigationId: string): void;
  getTitle?(): string | undefined;
}

/**
 * Adapts a kernel-sandboxed `shell.host` module (installed via ADR 0005 D7)
 * into a replaceable `ShellModuleDefinition` consuming only intent-based contributions.
 */
export function createKernelShellDefinition(
  pkg: SandboxedModulePackage,
  bridge?: SandboxedShellHostBridge,
): ShellModuleDefinition {
  return {
    id: pkg.manifest.id,
    label: bridge?.getTitle?.() ?? pkg.manifest.id,
    mount({ container, registry, trustTrigger }) {
      const doc = container.ownerDocument;
      let activeViewId: string | undefined = registry.views()[0]?.id;
      const root = doc.createElement('div');
      root.dataset.generatedShell = pkg.manifest.id;
      root.style.cssText = 'display:flex;flex-direction:column;height:100%;font:14px/1.5 system-ui,sans-serif;';

      const header = doc.createElement('header');
      header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;border-bottom:1px solid ButtonBorder;';
      const nav = doc.createElement('nav');
      nav.style.cssText = 'display:flex;gap:8px;';
      const status = doc.createElement('div');
      status.style.cssText = 'display:flex;gap:8px;align-items:center;font-size:12px;';
      const stage = doc.createElement('main');
      stage.style.cssText = 'flex:1;padding:12px;';
      header.append(nav, status);
      root.append(header, stage);
      container.append(root);

      const render = () => {
        nav.replaceChildren();
        for (const item of registry.navigation()) {
          if (item.available === false) continue;
          const btn = doc.createElement('button');
          btn.type = 'button';
          btn.dataset.genNavId = item.id;
          btn.textContent = item.label;
          btn.onclick = () => {
            if (item.open) item.open();
            else openView(item.id);
          };
          nav.append(btn);
        }
        status.replaceChildren();
        for (const item of registry.statusItems()) {
          const span = doc.createElement('span');
          span.textContent = item.label ?? item.id;
          status.append(span);
        }
        const recBtn = doc.createElement('button');
        recBtn.type = 'button';
        recBtn.dataset.openRecovery = 'true';
        recBtn.textContent = '恢复';
        recBtn.onclick = () => trustTrigger.openRecovery();
        status.append(recBtn);

        stage.replaceChildren();
        const active = registry.views().find((v) => v.id === activeViewId) ?? registry.views()[0];
        stage.textContent = active ? (active.tab?.label ?? active.id) : pkg.manifest.id;
      };

      const openView = (viewId: string) => {
        activeViewId = viewId;
        bridge?.openView?.(viewId);
        render();
      };

      render();
      return {
        host: {
          shellId: pkg.manifest.id,
          label: bridge?.getTitle?.() ?? pkg.manifest.id,
          openView,
          closeView(viewId: string) {
            bridge?.closeView?.(viewId);
            if (activeViewId === viewId) {
              activeViewId = registry.views().find((v) => v.id !== viewId)?.id;
              render();
            }
          },
          focusNavigation(navigationId: string) {
            bridge?.focusNavigation?.(navigationId);
          },
        },
        unmount() {
          root.remove();
        },
      };
    },
  };
}

/**
 * Activates a generated shell that was ALREADY staged, trusted-approved, and
 * installed into the user layer via the single ADR 0005 D7 kernel path.
 */
export async function activateInstalledGeneratedShell(
  manager: ShellManager,
  candidate: GeneratedShellCandidate,
): Promise<ShellSwapOutcome> {
  const check = preflightGeneratedShell(candidate);
  if (!check.ok) {
    return { ok: false, stage: 'preflight', error: check.error };
  }

  const unregister = manager.registerShell(candidate.definition);
  const switchResult = await manager.activateShell(candidate.id);
  if (!switchResult.ok) {
    unregister();
    return {
      ok: false,
      stage: 'activate',
      switchResult,
      error: switchResult.error ?? '候选外壳激活失败，已自动回退。',
    };
  }

  return {
    ok: true,
    stage: 'activate',
    switchResult,
    unregister,
  };
}

/**
 * Reports a runtime crash from an active generated shell, triggering automatic
 * rollback (previous shell -> factory shell -> headless) and unregistering it.
 */
export async function reportGeneratedShellFault(
  manager: ShellManager,
  shellId: string,
  error: unknown,
  unregister?: () => void,
): Promise<ShellSwitchResult> {
  const result = await manager.reportRuntimeFault(shellId, error);
  unregister?.();
  return result;
}

const FORBIDDEN_SHELL_REQUIRES = new Set(['kernel.modules']);

export function preflightGeneratedShell(candidate: GeneratedShellCandidate): {
  readonly ok: boolean;
  readonly error?: string;
} {
  if (!candidate.id || candidate.id !== candidate.definition.id) {
    return { ok: false, error: '候选外壳标识与定义不一致。' };
  }
  if (!candidate.provides.includes(SHELL_HOST_CAPABILITY)) {
    return { ok: false, error: `候选外壳必须声明提供 ${SHELL_HOST_CAPABILITY} 能力。` };
  }
  const forbidden = (candidate.requires ?? []).find((cap) => FORBIDDEN_SHELL_REQUIRES.has(cap));
  if (forbidden) {
    return { ok: false, error: `外壳模块不得申请特权能力：${forbidden}。` };
  }
  if (!candidate.digest || candidate.digest.length < 8) {
    return { ok: false, error: '候选外壳缺少有效的内容摘要。' };
  }
  return { ok: true };
}

export async function stageAndActivateGeneratedShell(
  manager: ShellManager,
  trustSurface: TrustedMinimalSurface,
  candidate: GeneratedShellCandidate,
  signal?: AbortSignal,
): Promise<ShellSwapOutcome> {
  const check = preflightGeneratedShell(candidate);
  if (!check.ok) {
    return { ok: false, stage: 'preflight', error: check.error };
  }

  const approved = await trustSurface.approval.presentDecision(
    {
      title: '批准切换外壳模块',
      summary: `将当前窗口外壳切换为「${candidate.label ?? candidate.id}」（${candidate.id} v${candidate.version}）。`,
      details: [
        `SHA-256 摘要：${candidate.digest}`,
        `提供能力：${candidate.provides.join('、')}`,
        '安全说明：替换外壳不会授予任何新权限；启动失败时将自动回退至上一个外壳或出厂外壳。',
      ],
      approveLabel: '批准并切换',
      rejectLabel: '拒绝',
    },
    signal,
  );

  if (!approved) {
    return { ok: false, stage: 'approval', error: '用户拒绝了外壳切换请求。' };
  }

  const unregister = manager.registerShell(candidate.definition);
  const switchResult = await manager.activateShell(candidate.id);
  if (!switchResult.ok) {
    unregister();
    return {
      ok: false,
      stage: 'activate',
      switchResult,
      error: switchResult.error ?? '候选外壳激活失败，已自动回退。',
    };
  }

  return {
    ok: true,
    stage: 'activate',
    switchResult,
  };
}
