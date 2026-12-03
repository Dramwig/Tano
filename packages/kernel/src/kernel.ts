// SPDX-License-Identifier: MIT
import { CapabilityTable } from './capabilities';
import { validateManifest } from './manifest';
import { createModuleManager } from './modules/manager';
import type { ApprovalPresenter, KernelNotice, ModuleStore, StageCheck } from './modules/index';
import { renderRecovery, type RecoveryCopy } from './recovery';
import { RootStack, type TakeoverRenderer } from './root-stack';
import { activateSandbox } from './sandbox/activation';
import type { BootGuardStore, SandboxedModulePackage, SandboxExecutor } from './sandbox/index';
import { errorMessage, ModuleScope } from './scope';
import type { StorageDriver } from './storage';
import { SurfaceTable } from './surface';
import type {
  KernelInspection,
  KernelModule,
  LogLevel,
  ModuleContext,
  ModuleManifest,
  ModuleState,
  SwapPhase,
  SwapResult,
} from './types';

export const DEFAULT_OBSERVE_MS = 1_000;
const RECENT_ERROR_LIMIT = 50;

export interface KernelOptions {
  storage?: StorageDriver;
  recoveryCopy?: Partial<RecoveryCopy>;
  restart?: () => void;
  onLog?: (entry: { moduleId: string; level: LogLevel; message: string; data?: unknown }) => void;
  sandboxExecutor?: SandboxExecutor;
  bootGuard?: BootGuardStore;
  moduleStore?: ModuleStore;
  approve?: ApprovalPresenter;
  stageCheck?: StageCheck;
  renderTakeover?: TakeoverRenderer;
  onTakeover?: (manifest: ModuleManifest | undefined) => void;
  onNotice?: (notice: KernelNotice) => void;
}

type LoadableModule = KernelModule | SandboxedModulePackage;

interface ModuleRecord {
  module?: LoadableModule;
  scope: ModuleScope;
  hash?: string;
  state: ModuleState;
  activatedAt?: number;
  lastError?: string;
}

function observe(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (ms === 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener('abort', abort, { once: true });
  });
}

export function createKernel(options: KernelOptions = {}) {
  const modules = new Map<string, ModuleRecord>();
  const candidates = new Map<string, ModuleRecord>();
  const recentErrors: KernelInspection['recentErrors'] = [];
  const surfaces = new SurfaceTable(new RootStack(() => { void exitTakeover(); }, options.renderTakeover, options.onTakeover));
  const capabilities = new CapabilityTable(options.storage, (name, providerId) => {
    for (const record of modules.values()) {
      if (record.scope.signal.aborted || (record.state !== 'active' && record.state !== 'failed')) continue;
      if (record.scope.manifest.requires?.some(req => req.name === name && !req.optional)) {
        record.state = 'failed';
        recordError(record, `Required capability "${name}" was withdrawn by ${providerId}`);
      }
    }
  });
  let recovery: Promise<void> | undefined;
  const manager = createModuleManager({
    store: options.moduleStore, bootGuard: options.bootGuard, approve: options.approve,
    stageCheck: options.stageCheck, onNotice: options.onNotice,
    currentHash: id => {
      const current = modules.get(id);
      return current?.scope.signal.aborted ? undefined : current?.hash;
    },
    apply: applySandbox,
  });

  function recordError(record: ModuleRecord, message: string) {
    record.lastError = message;
    recentErrors.push({ moduleId: record.scope.manifest.id, message });
    if (recentErrors.length > RECENT_ERROR_LIMIT) recentErrors.shift();
  }

  function register(module: LoadableModule, manifest: ModuleManifest, hash?: string): ModuleRecord {
    const record: ModuleRecord = {
      module,
      hash,
      state: 'registered',
      scope: new ModuleScope(manifest, error => recordError(record, `Cleanup: ${errorMessage(error)}`)),
    };
    return record;
  }

  function bind(record: ModuleRecord, predecessor?: ModuleRecord, staged = false) {
    const { scope } = record;
    const access = capabilities.bind(scope, predecessor?.scope, staged);
    const view = surfaces.bind(scope, predecessor?.scope, { staged, takeover: scope.manifest.domain === 'sandboxed' });
    const log: ModuleContext['log'] = (level, message, data) => {
      if (scope.signal.aborted) return;
      if (level === 'error') recordError(record, message);
      options.onLog?.({ moduleId: scope.manifest.id, level, message, data });
    };
    const context: ModuleContext = {
      manifest: scope.manifest,
      signal: scope.signal,
      capability: access.capability,
      optionalCapability: access.optionalCapability,
      provide: access.provide,
      mount: view.mount,
      onDispose(fn) {
        scope.signal.throwIfAborted();
        scope.addCleanup(fn);
      },
      log,
      reportFailure: error => log('error', errorMessage(error)),
    };
    return { access, view, context };
  }

  function markActive(record: ModuleRecord) {
    record.state = 'active';
    record.activatedAt = Date.now();
  }

  function dispose(record: ModuleRecord, reason?: unknown): Promise<void> {
    record.module = undefined;
    return record.scope.dispose(reason);
  }

  async function load(module: LoadableModule): Promise<void> {
    if (recovery) throw new Error('The kernel is in recovery');
    const manifest = validateManifest(module.manifest);
    const { id } = manifest;
    const previous = modules.get(id);
    if ((previous && !previous.scope.signal.aborted) || candidates.has(id)) {
      throw new Error(`Module ${id} is already loaded`);
    }
    if (previous && previous.state !== 'disposed') {
      // An aborted scope can still own a slot while its async cleanup runs.
      await previous.scope.dispose();
      if (recovery) throw new Error('The kernel is in recovery');
      if (modules.get(id) !== previous) throw new Error(`Module ${id} is already loaded`);
    }
    if (manifest.domain === 'sandboxed') {
      if (!options.sandboxExecutor) throw new Error(`Sandbox executor is unavailable: ${id}`);
      const draft = await manager.stage(module);
      if (!draft.ok) throw new Error(draft.error);
      const installed = await manager.install(draft.draftId);
      if (!installed.ok) throw new Error(installed.error);
      return;
    }
    if (manifest.origin !== 'factory' || !('activate' in module)) {
      throw new Error('Only factory modules may use the trusted domain');
    }
    const record = register(module, manifest);
    const { access, context } = bind(record);
    modules.set(id, record);
    try {
      access.checkRequirements();
      await module.activate(context);
      context.signal.throwIfAborted();
      access.checkRequirements();
      access.checkProviders();
      markActive(record);
      access.publish();
    } catch (error) {
      if (!context.signal.aborted) {
        record.state = 'failed';
        recordError(record, errorMessage(error));
      }
      await dispose(record);
      throw error;
    }
  }

  async function swap(id: string, next: KernelModule, { observeMs = DEFAULT_OBSERVE_MS } = {}): Promise<SwapResult> {
    try {
      if (recovery) throw new Error('The kernel is in recovery');
      const previous = modules.get(id);
      const current = previous?.module;
      if (!current || !('activate' in current) || !previous || previous.state === 'registered' || previous.scope.signal.aborted) {
        throw new Error(`Module ${id} is not running`);
      }
      if (candidates.has(id)) throw new Error(`Module ${id} already has a swap in progress`);
      const manifest = validateManifest(next.manifest);
      if (manifest.id !== id) throw new Error(`Candidate id ${manifest.id} must match ${id}`);
      if (manifest.domain !== 'trusted' || manifest.origin !== 'factory') throw new Error('Use sandbox stage and install for user modules');
      if (!Number.isInteger(observeMs) || observeMs < 0 || observeMs > 2_147_483_647) {
        throw new Error('observeMs must be a non-negative timer interval in milliseconds');
      }
      return await activateCandidate(next, manifest, previous, { observeMs });
    } catch (error) {
      return { ok: false, phase: 'stage', error: errorMessage(error) };
    }
  }

  async function applySandbox(pkg: SandboxedModulePackage, hash: string, save: () => void, signal?: AbortSignal): Promise<SwapResult> {
    const { id } = pkg.manifest;
    try {
      if (recovery) throw new Error('The kernel is in recovery');
      if (!options.sandboxExecutor) throw new Error(`Sandbox executor is unavailable: ${id}`);
      if (!options.bootGuard) throw new Error('Sandbox boot guard is unavailable');
      const current = modules.get(id);
      if (candidates.has(id) || current?.scope.manifest.origin === 'factory' ||
        (current?.state === 'registered' && !current.scope.signal.aborted)) {
        throw new Error(`Module ${id} cannot be replaced`);
      }
      if (current?.scope.signal.aborted) {
        await current.scope.dispose();
        if (recovery || modules.get(id) !== current || candidates.has(id)) throw new Error(`Module ${id} changed while waiting for cleanup`);
      }
      return await activateCandidate(pkg, pkg.manifest, current, { observeMs: DEFAULT_OBSERVE_MS, hash, save, signal });
    } catch (error) {
      return { ok: false, phase: 'stage', error: errorMessage(error) };
    }
  }

  function failSandbox(record: ModuleRecord, error: unknown) {
    const message = errorMessage(error);
    recordError(record, message);
    const id = record.scope.manifest.id;
    const wasRunning = modules.get(id) === record && !record.scope.signal.aborted;
    record.state = 'failed';
    void dispose(record, new Error(message)).then(() => {
      if (wasRunning) {
        record.state = 'disposed';
        options.onNotice?.({ kind: 'sandbox-failure', id, message });
      }
    });
  }

  async function activateCandidate(
    next: LoadableModule, manifest: ModuleManifest, previous: ModuleRecord | undefined,
    { observeMs, hash, save, signal }: { observeMs: number; hash?: string; save?: () => void; signal?: AbortSignal },
  ): Promise<SwapResult> {
    let phase: SwapPhase = 'stage';
    const { id } = manifest;
    const current = previous?.module;
    const candidate = register(next, manifest, hash);
    candidates.set(id, candidate);
    const { access, view, context } = bind(candidate, previous, true);
    const cancel = () => { void dispose(candidate, signal?.reason); };
    let sandbox: ReturnType<typeof activateSandbox> | undefined;
    let bootGuardSet = false;
    try {
      signal?.throwIfAborted();
      signal?.addEventListener('abort', cancel, { once: true });
      access.checkRequirements();

      phase = 'activate';
      if ('worker' in next) {
        options.bootGuard!.setPending(id, true);
        bootGuardSet = true;
        sandbox = activateSandbox(options.sandboxExecutor!, next, candidate.scope, context, access.call,
          error => failSandbox(candidate, error));
        await sandbox.ready();
      } else {
        await next.activate(context);
      }
      context.signal.throwIfAborted();

      phase = 'migrate';
      let migrated = false;
      if (current && 'activate' in current && 'activate' in next && current.snapshotState && next.migrate) {
        await next.migrate(current.snapshotState(), previous.scope.manifest.version);
        migrated = true;
      }

      phase = 'observe';
      await observe(observeMs, context.signal);
      if (sandbox) await sandbox.probe('worker' in next && Boolean(next.ui));
      context.signal.throwIfAborted();
      view.checkDeclaredMounts();
      if (candidate.lastError !== undefined) throw new Error(candidate.lastError);

      phase = 'commit';
      access.checkRequirements();
      access.checkProviders();
      view.checkAvailable();
      signal?.throwIfAborted();
      if (bootGuardSet) {
        options.bootGuard!.setPending(id, false);
        bootGuardSet = false;
      }
      save?.();
      view.commit();
      signal?.removeEventListener('abort', cancel);
      markActive(candidate);
      modules.set(id, candidate);
      access.publish();
      if (previous) await dispose(previous);
      return { ok: true, migrated };
    } catch (error) {
      const message = errorMessage(error);
      if (!candidate.scope.signal.aborted && candidate.lastError !== message) recordError(candidate, message);
      try { sandbox?.terminate(); }
      catch (terminateError) { recordError(candidate, errorMessage(terminateError)); }
      await dispose(candidate, error);
      if (bootGuardSet) {
        try { options.bootGuard!.setPending(id, false); }
        catch (guardError) { recordError(candidate, errorMessage(guardError)); }
      }
      return { ok: false, phase, error: message };
    } finally {
      signal?.removeEventListener('abort', cancel);
      candidates.delete(id);
    }
  }

  async function unload(id: string): Promise<void> {
    const current = modules.get(id);
    const candidate = candidates.get(id);
    await Promise.all([
      current && current.state !== 'disposed' && dispose(current),
      candidate && candidate !== current && dispose(candidate),
    ]);
    if (current) current.state = 'disposed';
  }

  async function exitTakeover() {
    const top = surfaces.root.top;
    if (!top?.takeover) return { ok: true, exited: false } as const;
    const id = top.scope.manifest.id;
    await unload(id);
    return { ok: true, exited: true, id } as const;
  }

  function inspect(): KernelInspection {
    return {
      modules: [...modules.values()].map(({ scope, state, activatedAt, lastError }) => ({
        manifest: scope.manifest,
        state,
        ...(activatedAt !== undefined && { activatedAt }),
        ...(lastError !== undefined && { lastError }),
      })),
      capabilities: capabilities.inspect(),
      surfaces: surfaces.inspect(),
      rootStack: surfaces.root.inspect(),
      recentErrors: recentErrors.map(entry => ({ ...entry })),
      moduleHistory: manager.history(),
    };
  }

  function enterRecovery(reason: unknown, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const host = surfaces.root.host;
    recovery ??= Promise.resolve().then(async () => {
      const ids = new Set([...modules.keys(), ...candidates.keys()]);
      await Promise.all([...ids].map(unload));
      signal?.throwIfAborted();
      renderRecovery(host, errorMessage(reason),
        recentErrors.slice(-5).map(({ moduleId, message }) => `${moduleId}: ${message}`),
        options.recoveryCopy, options.restart);
    });
    return recovery;
  }

  return { attachRoot: (host: HTMLElement) => surfaces.root.attach(host), load, swap, unload, inspect, enterRecovery,
    stage: manager.stage, install: manager.install, rollback: manager.rollback, restoreAfterBoot: manager.restoreAfterBoot, exitTakeover };
}
