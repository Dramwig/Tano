// SPDX-License-Identifier: Apache-2.0
/**
 * Single-window replaceable shell lifecycle & fallback manager (ADR 0007 S3).
 *
 * Enforces:
 * - At most one active `shell.host` per window scope.
 * - Switching shells mounts the candidate inside an isolated `[data-tano-shell-root]`
 *   container and verifies its `ShellHostCapability` contract.
 * - On failure: rolls back to `previousShellId`; if that fails, restores
 *   `tano.shell.workbench`; if all fail, enters headless degraded mode while
 *   keeping business modules, AUTP, and trusted approval/recovery alive.
 * - Replacing a shell never grants new kernel capabilities or approvals.
 */
import {
  FACTORY_SHELL_MODULE_ID,
  type ShellHostCapability,
  type ShellRuntimeMode,
  type ShellStatusSnapshot,
} from '@tano.page/protocol/shell-host';
import type { WorkbenchContributionRegistry } from '../shell/contributions/registry';
import type { TrustedMinimalSurface, TrustedSurfaceTrigger } from './trust-surface';

export interface ShellMountContext {
  readonly container: HTMLElement;
  readonly registry: WorkbenchContributionRegistry;
  readonly trustTrigger: TrustedSurfaceTrigger;
  readonly signal: AbortSignal;
}

export interface MountedShellInstance {
  readonly host: ShellHostCapability;
  unmount(): Promise<void> | void;
}

export interface ShellModuleDefinition {
  readonly id: string;
  readonly label?: string;
  readonly isFactory?: boolean;
  mount(ctx: ShellMountContext): Promise<MountedShellInstance> | MountedShellInstance;
}

export interface ShellSwitchResult {
  readonly ok: boolean;
  readonly status: ShellStatusSnapshot;
  readonly rolledBackTo?: string | null;
  readonly error?: string;
}

export interface ShellManagerOptions {
  readonly container: HTMLElement;
  readonly registry: WorkbenchContributionRegistry;
  readonly trustSurface: TrustedMinimalSurface;
  readonly factoryShellId?: string;
  readonly onStatusChange?: (status: ShellStatusSnapshot) => void;
}

export interface ShellManager {
  registerShell(definition: ShellModuleDefinition): () => void;
  listShells(): readonly string[];
  activateShell(shellId: string): Promise<ShellSwitchResult>;
  deactivateShell(reason?: string): Promise<ShellStatusSnapshot>;
  restoreFactoryShell(): Promise<ShellSwitchResult>;
  /** Rolls back an active shell that crashed after mount (previous -> factory -> headless). */
  reportRuntimeFault(shellId: string, error: unknown): Promise<ShellSwitchResult>;
  getStatus(): ShellStatusSnapshot;
  getActiveHost(): ShellHostCapability | undefined;
  /** Delegating `shell.host` capability that always forwards to the active shell (or degrades in headless mode). */
  createDelegatingHost(): ShellHostCapability;
  dispose(): Promise<void>;
}

function validateShellHost(shellId: string, host: unknown): ShellHostCapability {
  if (!host || typeof host !== 'object') {
    throw new Error(`Shell ${shellId} did not return a shell.host capability`);
  }
  const candidate = host as Partial<ShellHostCapability>;
  if (candidate.shellId !== shellId || typeof candidate.openView !== 'function') {
    throw new Error(`Shell ${shellId} returned an invalid shell.host capability`);
  }
  return candidate as ShellHostCapability;
}

export function createShellManager(options: ShellManagerOptions): ShellManager {
  const factoryShellId = options.factoryShellId ?? FACTORY_SHELL_MODULE_ID;
  const definitions = new Map<string, ShellModuleDefinition>();
  let activeId: string | null = null;
  let previousId: string | null = null;
  let activeInstance: MountedShellInstance | null = null;
  let activeAbort: AbortController | null = null;
  let lastError: string | undefined;
  let switching: Promise<unknown> = Promise.resolve();

  function computeMode(): ShellRuntimeMode {
    if (!activeId) return 'headless';
    return activeId === factoryShellId ? 'factory' : 'alternative';
  }

  function snapshot(): ShellStatusSnapshot {
    return Object.freeze({
      mode: computeMode(),
      activeShellId: activeId,
      previousShellId: previousId,
      factoryShellId,
      ...(lastError ? { lastError } : {}),
    });
  }

  function emitStatus() {
    const status = snapshot();
    options.trustSurface.setShellStatus(status);
    options.onStatusChange?.(status);
    return status;
  }

  async function unmountCurrent() {
    const instance = activeInstance;
    const abort = activeAbort;
    activeInstance = null;
    activeAbort = null;
    if (abort) abort.abort();
    if (instance) {
      try {
        await instance.unmount();
      } catch {
        // Best-effort cleanup so a broken shell cannot trap the window.
      }
    }
    options.container.replaceChildren();
    options.container.removeAttribute('data-tano-shell-root');
  }

  async function mountDefinition(def: ShellModuleDefinition): Promise<MountedShellInstance> {
    const abort = new AbortController();
    options.container.replaceChildren();
    options.container.setAttribute('data-tano-shell-root', def.id);
    try {
      const mounted = await def.mount({
        container: options.container,
        registry: options.registry,
        trustTrigger: options.trustSurface.shellTrigger,
        signal: abort.signal,
      });
      validateShellHost(def.id, mounted.host);
      activeAbort = abort;
      activeInstance = mounted;
      activeId = def.id;
      return mounted;
    } catch (error) {
      abort.abort();
      options.container.replaceChildren();
      options.container.removeAttribute('data-tano-shell-root');
      throw error;
    }
  }

  function serialize<T>(task: () => Promise<T>): Promise<T> {
    const next = switching.then(task, task);
    switching = next.catch(() => {});
    return next;
  }

  function registerShell(definition: ShellModuleDefinition): () => void {
    definitions.set(definition.id, definition);
    return () => {
      if (definitions.get(definition.id) === definition) {
        definitions.delete(definition.id);
      }
    };
  }

  function activateShell(shellId: string): Promise<ShellSwitchResult> {
    return serialize(async () => {
      const def = definitions.get(shellId);
      if (!def) {
        lastError = `Unknown shell module: ${shellId}`;
        return { ok: false, status: emitStatus(), error: lastError };
      }

      const prevId = activeId;
      await unmountCurrent();
      activeId = null;

      try {
        await mountDefinition(def);
        if (prevId && prevId !== shellId) previousId = prevId;
        lastError = undefined;
        return { ok: true, status: emitStatus() };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        lastError = message;

        // Fallback 1: restore previous shell if distinct and registered
        const fallbackCandidates = [prevId, factoryShellId].filter(
          (id): id is string => Boolean(id && id !== shellId && definitions.has(id)),
        );
        const uniqueFallbacks = [...new Set(fallbackCandidates)];
        for (const candidateId of uniqueFallbacks) {
          try {
            await mountDefinition(definitions.get(candidateId)!);
            return {
              ok: false,
              status: emitStatus(),
              rolledBackTo: candidateId,
              error: message,
            };
          } catch {
            // Try next fallback
          }
        }

        // Fallback 2: headless degraded mode
        activeId = null;
        return {
          ok: false,
          status: emitStatus(),
          rolledBackTo: null,
          error: message,
        };
      }
    });
  }

  function deactivateShell(reason?: string): Promise<ShellStatusSnapshot> {
    return serialize(async () => {
      if (activeId) previousId = activeId;
      await unmountCurrent();
      activeId = null;
      lastError = reason;
      return emitStatus();
    });
  }

  function restoreFactoryShell(): Promise<ShellSwitchResult> {
    return activateShell(factoryShellId);
  }

  function reportRuntimeFault(shellId: string, error: unknown): Promise<ShellSwitchResult> {
    return serialize(async () => {
      const message = error instanceof Error ? error.message : String(error);
      if (activeId !== shellId) {
        return { ok: false, status: snapshot(), error: message };
      }
      await unmountCurrent();
      activeId = null;
      lastError = message;

      const fallbackCandidates = [previousId, factoryShellId].filter(
        (id): id is string => Boolean(id && id !== shellId && definitions.has(id)),
      );
      const uniqueFallbacks = [...new Set(fallbackCandidates)];
      for (const candidateId of uniqueFallbacks) {
        try {
          await mountDefinition(definitions.get(candidateId)!);
          return {
            ok: false,
            status: emitStatus(),
            rolledBackTo: candidateId,
            error: message,
          };
        } catch {
          // Try next fallback
        }
      }

      activeId = null;
      return {
        ok: false,
        status: emitStatus(),
        rolledBackTo: null,
        error: message,
      };
    });
  }

  function createDelegatingHost(): ShellHostCapability {
    const invokeGuarded = (fn: () => void) => {
      try {
        fn();
      } catch (error) {
        if (activeId && activeId !== factoryShellId) {
          void reportRuntimeFault(activeId, error);
        } else {
          throw error;
        }
      }
    };
    return {
      get shellId() {
        return activeId ?? 'headless';
      },
      get label() {
        return activeInstance?.host.label;
      },
      openView(viewId: string) {
        invokeGuarded(() => activeInstance?.host.openView(viewId));
      },
      closeView(viewId: string) {
        invokeGuarded(() => activeInstance?.host.closeView?.(viewId));
      },
      focusNavigation(navigationId: string) {
        invokeGuarded(() => activeInstance?.host.focusNavigation?.(navigationId));
      },
      notify(notice) {
        activeInstance?.host.notify?.(notice);
      },
      confirmUnsaved(dirtyCount: number) {
        if (activeInstance?.host.confirmUnsaved) {
          return activeInstance.host.confirmUnsaved(dirtyCount);
        }
        return options.trustSurface.approval.presentDecision({
          title: '未保存修改',
          summary: `当前有 ${dirtyCount} 项未保存修改，是否继续？`,
          approveLabel: '继续',
          rejectLabel: '取消',
        });
      },
    };
  }

  return {
    registerShell,
    listShells: () => [...definitions.keys()],
    activateShell,
    deactivateShell,
    restoreFactoryShell,
    reportRuntimeFault,
    getStatus: snapshot,
    getActiveHost: () => activeInstance?.host,
    createDelegatingHost,
    dispose: () =>
      serialize(async () => {
        await unmountCurrent();
        activeId = null;
      }),
  };
}
