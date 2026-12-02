// SPDX-License-Identifier: MIT
import { CapabilityTable } from './capabilities';
import { validateManifest } from './manifest';
import { renderRecovery, type RecoveryCopy } from './recovery';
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
}

interface ModuleRecord {
  module?: KernelModule;
  scope: ModuleScope;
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
  const surfaces = new SurfaceTable();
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

  function recordError(record: ModuleRecord, message: string) {
    record.lastError = message;
    recentErrors.push({ moduleId: record.scope.manifest.id, message });
    if (recentErrors.length > RECENT_ERROR_LIMIT) recentErrors.shift();
  }

  function register(module: KernelModule, manifest: ModuleManifest): ModuleRecord {
    const record: ModuleRecord = {
      module,
      state: 'registered',
      scope: new ModuleScope(manifest, error => recordError(record, `Cleanup: ${errorMessage(error)}`)),
    };
    return record;
  }

  function bind(record: ModuleRecord, predecessor?: ModuleRecord) {
    const { scope } = record;
    const access = capabilities.bind(scope, predecessor?.scope);
    const view = surfaces.bind(scope, predecessor?.scope);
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

  function dispose(record: ModuleRecord): Promise<void> {
    record.module = undefined;
    return record.scope.dispose();
  }

  async function load(module: KernelModule): Promise<void> {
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
    let phase: SwapPhase = 'stage';
    let candidate: ModuleRecord | undefined;
    try {
      if (recovery) throw new Error('The kernel is in recovery');
      const previous = modules.get(id);
      const current = previous?.module;
      if (!current || !previous || previous.state === 'registered' || previous.scope.signal.aborted) {
        throw new Error(`Module ${id} is not running`);
      }
      if (candidates.has(id)) throw new Error(`Module ${id} already has a swap in progress`);
      const manifest = validateManifest(next.manifest);
      if (manifest.id !== id) throw new Error(`Candidate id ${manifest.id} must match ${id}`);
      if (!Number.isInteger(observeMs) || observeMs < 0 || observeMs > 2_147_483_647) {
        throw new Error('observeMs must be a non-negative timer interval in milliseconds');
      }
      candidate = register(next, manifest);
      candidates.set(id, candidate);
      const { access, view, context } = bind(candidate, previous);
      access.checkRequirements();

      phase = 'activate';
      await next.activate(context);
      context.signal.throwIfAborted();

      phase = 'migrate';
      let migrated = false;
      if (current.snapshotState && next.migrate) {
        await next.migrate(current.snapshotState(), previous.scope.manifest.version);
        migrated = true;
      }

      phase = 'observe';
      await observe(observeMs, context.signal);
      context.signal.throwIfAborted();
      view.checkDeclaredMounts();
      if (candidate.lastError !== undefined) throw new Error(candidate.lastError);

      phase = 'commit';
      access.checkRequirements();
      access.checkProviders();
      view.commit();
      markActive(candidate);
      modules.set(id, candidate);
      access.publish();
      await dispose(previous);
      return { ok: true, migrated };
    } catch (error) {
      const message = errorMessage(error);
      if (candidate) {
        if (!candidate.scope.signal.aborted && candidate.lastError !== message) recordError(candidate, message);
        await dispose(candidate);
      }
      return { ok: false, phase, error: message };
    } finally {
      if (candidate) candidates.delete(id);
    }
  }

  async function unload(id: string): Promise<void> {
    const current = modules.get(id);
    if (!current || current.state === 'disposed') return;
    const candidate = candidates.get(id);
    await Promise.all([dispose(current), candidate && dispose(candidate)]);
    current.state = 'disposed';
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
      recentErrors: recentErrors.map(entry => ({ ...entry })),
    };
  }

  function enterRecovery(reason: unknown, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const host = surfaces.rootHost;
    recovery ??= Promise.resolve().then(async () => {
      await Promise.all([...modules.keys()].map(unload));
      signal?.throwIfAborted();
      renderRecovery(host, errorMessage(reason),
        recentErrors.slice(-5).map(({ moduleId, message }) => `${moduleId}: ${message}`),
        options.recoveryCopy, options.restart);
    });
    return recovery;
  }

  return { attachRoot: (host: HTMLElement) => surfaces.attachRoot(host), load, swap, unload, inspect, enterRecovery };
}
