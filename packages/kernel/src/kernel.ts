// SPDX-License-Identifier: Apache-2.0
import {
  AGENT_HARNESS, AGENT_SUITE_ID, type AgentHarnessDescription, type AgentHarnessSession,
} from './agent-suite/contract.js';
import { createAgentProbe, validateDescription, validateSuiteManifest } from './agent-suite/probe.js';
import { createAgentTurn } from './agent-suite/turn.js';
import { CapabilityTable, type ScopedCapability } from './capabilities.js';
import { validateManifest } from './manifest.js';
import type { CapabilityBindingPlan } from './modules/capability-bindings.js';
import { createModuleManager, stageFailure, stageInput } from './modules/manager.js';
import { parseSandboxPackage } from './modules/package.js';
import { createWorkingCopies } from './modules/working-copies.js';
import { boundToolResult, summarizeInspection, summarizeStage } from './modules/tool-results.js';
import { MODULES_CAPABILITY, requestsModulePrivilege, type ApprovalPresenter, type InstallResult, type KernelNotice, type ModuleStore, type StageCheck, type StageReport } from './modules/index.js';
import { renderRecovery, type RecoveryCopy } from './recovery.js';
import { RootStack, type TakeoverRenderer } from './root-stack.js';
import { activateSandbox } from './sandbox/activation.js';
import { SANDBOX_LIMITS, type BootGuardStore, type SandboxedModulePackage, type SandboxExecutor } from './sandbox/index.js';
import { errorMessage, ModuleScope } from './scope.js';
import type { StorageDriver } from './storage.js';
import { SurfaceTable } from './surface.js';
import type {
  KernelInspection,
  KernelModule,
  LogLevel,
  ModuleContext,
  ModuleManifest,
  ModuleState,
  SwapPhase,
  SwapResult,
} from './types.js';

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
  factorySeeds?: readonly SandboxedModulePackage[];
  factoryAgentSuite?: SandboxedModulePackage;
  /** Optional observation window (ms) for sandboxed module commits. Defaults to `DEFAULT_OBSERVE_MS` (1000 ms). */
  sandboxObserveMs?: number;
  /** Additional module IDs that user packages may never replace, even before those modules finish loading. */
  protectedModuleIds?: readonly string[];
  recoveryActions?: readonly { label: string; run(): void }[];
  onRestoreFactoryAgent?: () => void;
}

type LoadableModule = KernelModule | SandboxedModulePackage;

interface ModuleRecord {
  module?: LoadableModule;
  scope: ModuleScope;
  hash?: string;
  state: ModuleState;
  activatedAt?: number;
  lastError?: string;
  harness?: {
    description: AgentHarnessDescription;
    execute: (name: string, args: unknown) => Promise<unknown>;
    firstCall: boolean;
  };
  probe?: ReturnType<typeof createAgentProbe>;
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
      if (record.scope.manifest.requires?.some(req => req.name === name && (!req.optional || req.config !== undefined))) {
        record.state = 'failed';
        recordError(record, `Required capability "${name}" was withdrawn by ${providerId}`);
      }
    }
  });
  let recovery: Promise<void> | undefined;
  let activeTurn: ReturnType<typeof createAgentTurn> | undefined;
  let restoring = false;
  const protectedIds = new Set(options.protectedModuleIds ?? []);
  const seeds = new Map<string, SandboxedModulePackage>();
  for (const input of [...options.factorySeeds ?? [], ...options.factoryAgentSuite ? [options.factoryAgentSuite] : []]) {
    const seed = parseSandboxPackage(input, 'factory');
    seeds.set(seed.manifest.id, seed);
  }
  const manager = createModuleManager({
    store: options.moduleStore, bootGuard: options.bootGuard, approve: options.approve,
    stageCheck: options.stageCheck, onNotice: options.onNotice,
    planBindings: manifest => capabilities.planBindings(manifest),
    currentHash: id => {
      const current = modules.get(id);
      return id !== AGENT_SUITE_ID && current?.scope.signal.aborted ? undefined : current?.hash;
    },
    readSource,
    factorySource: id => seeds.get(id),
    beforeAuthorize: id => id === AGENT_SUITE_ID
      ? activeTurn?.discard('A new agent suite installation was requested') : undefined,
    validateUserPackage: ({ manifest }) => {
      validateSuiteManifest(manifest);
      if (protectedIds.has(manifest.id) ||
        (!canReplaceFactory(manifest.id) && modules.get(manifest.id)?.scope.manifest.origin === 'factory')) {
        throw new Error(`Factory module ${manifest.id} cannot be replaced`);
      }
    },
    apply: applySandbox,
  });

  function canReplaceFactory(id: string) {
    return id === AGENT_SUITE_ID || (seeds.has(id) && modules.get(id)?.scope.manifest.domain === 'sandboxed');
  }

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

  function readSource(id: string): SandboxedModulePackage | null {
    const record = modules.get(id);
    const pkg = record?.module;
    return record?.state === 'active' && !record.scope.signal.aborted && pkg && 'worker' in pkg ? pkg : null;
  }

  function moduleCapability(record: ModuleRecord): ScopedCapability | undefined {
    const { manifest, signal } = record.scope;
    if (manifest.domain !== 'sandboxed' || !requestsModulePrivilege(manifest)) return undefined;
    // Sandboxed scopes are created by the manager only after approval or
    // validation of an already approved record.
    const { forStage, ...workingCopies } = createWorkingCopies(id => readSource(id) ?? seeds.get(id) ?? null, signal);
    function requestSignal() {
      const turnSignal = manifest.id === AGENT_SUITE_ID ? activeTurn?.signal : undefined;
      return AbortSignal.any([signal, AbortSignal.timeout(SANDBOX_LIMITS.approvalMs), ...(turnSignal ? [turnSignal] : [])]);
    }
    async function stage(input: unknown) {
      let pkg: unknown;
      try {
        const selection = stageInput(input);
        if ('pkg' in selection) {
          pkg = selection.pkg;
        } else {
          const copy = forStage(selection.copyId);
          const { id } = copy.pkg.manifest;
          if (id !== copy.baseId && (modules.has(id) || candidates.has(id) || manager.historyFor(id).length)) {
            throw new Error('The manifest id is already in use. Keep the original id or choose an unused id.');
          }
          pkg = copy.pkg;
        }
      } catch (error) {
        return summarizeStage(stageFailure(error));
      }
      return record.probe ? record.probe.stage(pkg) : summarizeStage(await manager.stage({ pkg }));
    }
    const provider: ScopedCapability = {
      name: MODULES_CAPABILITY,
      // Working-copy operations mutate only the calling scope's private
      // memory. They never publish a module or change its running state.
      reads: new Set(['inspect', 'inspectSummary', 'listCapabilities', 'history', 'readSource', 'stage', ...Object.keys(workingCopies)]),
      // Installation and rollback wait for the trusted approval surface.
      interactive: new Set(['install', 'rollback']),
      documentation: { description: 'Inspect and manage sandbox modules through isolated working copies and user approval.' },
      value: {
        ...workingCopies,
        inspect,
        inspectSummary,
        listCapabilities: () => capabilities.describeCapabilities(provider),
        history: (id: string) => manager.historyFor(id),
        readSource: (id: string) => record.probe ? record.probe.readSource(id) : readSource(id),
        stage,
        install: (draftId: string) => manager.install(draftId, requestSignal()),
        rollback: (id: string) => manager.rollback(id, requestSignal()),
        exitTakeover,
      },
      onStagedWrite: (method, args) => record.probe?.stagedWrite(method, args),
    };
    return provider;
  }

  function bind(record: ModuleRecord, predecessor?: ModuleRecord, staged = false) {
    const { scope } = record;
    const access = capabilities.bind(scope, predecessor?.scope, staged, moduleCapability(record));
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
      emitCapabilityEvent: access.emitCapabilityEvent,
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
    validateSuiteManifest(manifest);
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
      if (manifest.origin === 'factory') {
        const { pkg, hash, report, bindings } = await manager.prepare(module, 'factory');
        if (report.errors.length) throw new Error(report.errors[0].message);
        const applied = await applySandbox(pkg, hash, () => {}, bindings, undefined, false);
        if (!applied.ok) throw new Error(applied.error);
        return;
      }
      const draft = await manager.stage(module);
      if (!draft.ok) throw new Error(draft.error);
      const installed = await manager.install(draft.draftId);
      if (!installed.ok) throw new Error(installed.error);
      return;
    }
    if (manifest.origin !== 'factory' || !('activate' in module)) {
      throw new Error('Only factory modules may use the trusted domain');
    }
    const bindings = capabilities.planBindings(manifest);
    bindings.assertAvailable();
    const record = register(module, manifest);
    const { access, context } = bind(record);
    modules.set(id, record);
    try {
      access.checkRequirements();
      await module.activate(context);
      context.signal.throwIfAborted();
      access.checkRequirements();
      access.checkProviders();
      capabilities.applyBindings(record.scope, bindings, access.caller);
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
      validateSuiteManifest(manifest);
      if (manifest.id !== id) throw new Error(`Candidate id ${manifest.id} must match ${id}`);
      if (manifest.domain !== 'trusted' || manifest.origin !== 'factory') throw new Error('Use sandbox stage and install for user modules');
      if (!Number.isInteger(observeMs) || observeMs < 0 || observeMs > 2_147_483_647) {
        throw new Error('observeMs must be a non-negative timer interval in milliseconds');
      }
      const bindings = capabilities.planBindings(manifest);
      bindings.assertAvailable();
      return await activateCandidate(next, manifest, previous, { observeMs, bindings });
    } catch (error) {
      return { ok: false, phase: 'stage', error: errorMessage(error) };
    }
  }

  async function applySandbox(
    pkg: SandboxedModulePackage, hash: string, save: () => void,
    bindings: CapabilityBindingPlan, signal?: AbortSignal, defer = true,
  ): Promise<SwapResult> {
    const { id } = pkg.manifest;
    try {
      if (recovery) throw new Error('The kernel is in recovery');
      if (!options.sandboxExecutor) throw new Error(`Sandbox executor is unavailable: ${id}`);
      if (!options.bootGuard) throw new Error('Sandbox boot guard is unavailable');
      bindings.assertAvailable();
      validateSuiteManifest(pkg.manifest);
      const current = modules.get(id);
      if (candidates.has(id) || (!canReplaceFactory(id) && current?.scope.manifest.origin === 'factory') ||
        (current?.state === 'registered' && !current.scope.signal.aborted)) {
        throw new Error(`Module ${id} cannot be replaced`);
      }
      if (current?.scope.signal.aborted) {
        await current.scope.dispose();
        if (recovery || modules.get(id) !== current || candidates.has(id)) throw new Error(`Module ${id} changed while waiting for cleanup`);
      }
      const turn = defer && id === AGENT_SUITE_ID ? activeTurn : undefined;
      const candidateSignal = turn ? AbortSignal.any(signal ? [signal, turn.signal] : [turn.signal]) : signal;
      const observeMs = options.sandboxObserveMs ?? DEFAULT_OBSERVE_MS;
      return await activateCandidate(pkg, pkg.manifest, current, {
        observeMs, hash, save, signal: candidateSignal, turn, bindings,
      });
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
    { observeMs, hash, save, signal, turn, bindings }: {
      observeMs: number; hash?: string; save?: () => void; signal?: AbortSignal; turn?: ReturnType<typeof createAgentTurn>;
      bindings: CapabilityBindingPlan;
    },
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
    let migrated = false;
    let probeReport: StageReport | undefined;

    function clearBootGuard() {
      if (!bootGuardSet) return;
      options.bootGuard!.setPending(id, false);
      bootGuardSet = false;
    }

    function release() {
      signal?.removeEventListener('abort', cancel);
      if (candidates.get(id) === candidate) candidates.delete(id);
    }

    async function rollback(error: unknown, report = true): Promise<SwapResult> {
      const message = errorMessage(error);
      if (report && !candidate.scope.signal.aborted && candidate.lastError !== message) recordError(candidate, message);
      try { sandbox?.terminate(); }
      catch (terminateError) { recordError(candidate, errorMessage(terminateError)); }
      await dispose(candidate, error);
      try { clearBootGuard(); }
      catch (guardError) { recordError(candidate, errorMessage(guardError)); }
      release();
      return { ok: false, phase, error: message, ...(probeReport?.errors.length && { report: probeReport }) };
    }

    async function commit(): Promise<SwapResult> {
      phase = 'commit';
      try {
        context.signal.throwIfAborted();
        signal?.throwIfAborted();
        if (candidate.lastError !== undefined) throw new Error(candidate.lastError);
        access.checkRequirements();
        access.checkProviders();
        view.checkAvailable();
        capabilities.applyBindings(candidate.scope, bindings, access.caller);
        clearBootGuard();
        save?.();
        view.commit();
        signal?.removeEventListener('abort', cancel);
        markActive(candidate);
        modules.set(id, candidate);
        access.publish();
        if (previous) await dispose(previous);
        release();
        return { ok: true, migrated };
      } catch (error) {
        return rollback(error);
      }
    }

    try {
      signal?.throwIfAborted();
      signal?.addEventListener('abort', cancel, { once: true });
      access.checkRequirements();

      phase = 'activate';
      if ('worker' in next) {
        options.bootGuard!.setPending(id, true);
        bootGuardSet = true;
        sandbox = activateSandbox(options.sandboxExecutor!, next, candidate.scope, context, access.call,
          error => failSandbox(candidate, error), access.interactiveMethods(), {
            subscribe: access.subscribe,
            unsubscribe: access.unsubscribe,
          });
        await sandbox.ready();
      } else {
        await next.activate(context);
      }
      context.signal.throwIfAborted();

      phase = 'migrate';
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

      phase = 'probe';
      probeReport = await bindings.probe(access.caller);
      if (probeReport.errors.length) throw new Error(probeReport.errors[0].message);
      context.signal.throwIfAborted();

      if (id === AGENT_SUITE_ID && 'worker' in next) {
        phase = 'self-test';
        const api = access.registeredCapability(AGENT_HARNESS) as {
          describe?(): Promise<unknown>;
          execute?(name: string, args: unknown): Promise<unknown>;
          selfTest?(): Promise<unknown>;
        } | undefined;
        if (!api?.describe || !api.execute || !api.selfTest) {
          throw new Error('agent.suite did not provide all agent.harness methods');
        }
        const description = validateDescription(await api.describe(), manifest.version);
        const source = readSource(id) ?? options.factoryAgentSuite ?? next;
        const origin = source.manifest.origin === 'factory' ? 'factory' : 'user';
        const parsed = parseSandboxPackage(source, origin);
        const probe = createAgentProbe(parsed, manager.stageProbe);
        candidate.probe = probe;
        try { probe.verify(await api.selfTest()); }
        finally { candidate.probe = undefined; }
        context.signal.throwIfAborted();
        candidate.harness = {
          description, execute: api.execute, firstCall: Boolean(previous && manifest.origin === 'user'),
        };
      }

      if (turn && hash) {
        turn.defer({
          version: { version: manifest.version, hash },
          commit,
          async discard(reason) { await rollback(new Error(reason), false); },
        });
        return { ok: true, migrated, pending: 'turn-end' };
      }
      return commit();
    } catch (error) {
      return rollback(error);
    }
  }

  function harness(signal?: AbortSignal): AgentHarnessSession | undefined {
    if (restoring || recovery || activeTurn || signal?.aborted) return undefined;
    const record = modules.get(AGENT_SUITE_ID);
    const api = record?.harness;
    if (!api || record.state !== 'active' || !record.hash || record.scope.signal.aborted) return undefined;
    const version = { version: record.scope.manifest.version, hash: record.hash };
    activeTurn = createAgentTurn({
      description: structuredClone(api.description),
      version,
      rollback: () => rollbackAgentSuite(version.hash),
    }, async (name, args, notify, turnSignal) => {
      try {
        record.scope.signal.throwIfAborted();
        const result = await api.execute(name, args);
        if (!turnSignal.aborted) api.firstCall = false;
        turnSignal.throwIfAborted();
        return boundToolResult(result);
      } catch (error) {
        if (api.firstCall && !turnSignal.aborted) {
          api.firstCall = false;
          notify({ ...version, kind: 'first-call-failed', error: errorMessage(error) });
        }
        throw error;
      }
    }, () => { activeTurn = undefined; }, signal);
    return activeTurn.session;
  }

  async function rollbackAgentSuite(expectedHash: string): Promise<InstallResult> {
    if (modules.get(AGENT_SUITE_ID)?.hash !== expectedHash) {
      return { ok: false, phase: 'history', error: 'The active agent version has already changed' };
    }
    return manager.rollback(AGENT_SUITE_ID);
  }

  async function loadFactoryAgent(select: boolean): Promise<InstallResult> {
    try {
      const factory = seeds.get(AGENT_SUITE_ID);
      if (!factory || factory.manifest.id !== AGENT_SUITE_ID) throw new Error('The factory agent source is unavailable');
      const { pkg, hash, report, bindings } = await manager.prepare(factory, 'factory');
      if (report.errors.length) throw new Error(report.errors[0].message);
      const current = readSource(AGENT_SUITE_ID);
      const save = () => { if (select) manager.selectFactory(AGENT_SUITE_ID); };
      if (select) {
        await activeTurn?.session.finish(false);
        if (recovery) {
          save();
          const restart = options.restart ?? (() => surfaces.root.host?.ownerDocument.defaultView?.location.reload());
          restart();
          return { ok: true, id: AGENT_SUITE_ID, hash, version: pkg.manifest.version, migrated: false };
        }
      }
      if (current?.manifest.origin === 'factory' && modules.get(AGENT_SUITE_ID)?.hash === hash) {
        save();
        return { ok: true, id: AGENT_SUITE_ID, hash, version: pkg.manifest.version, migrated: false };
      }
      const result = await applySandbox(pkg, hash, save, bindings, undefined, false);
      return result.ok ? { ...result, id: AGENT_SUITE_ID, hash, version: pkg.manifest.version } : result;
    } catch (error) {
      return { ok: false, phase: 'stage', error: errorMessage(error) };
    }
  }

  async function restoreAfterBoot(factoryOnly = false) {
    restoring = true;
    try {
      await manager.restoreAfterBoot(factoryOnly, seeds.get(AGENT_SUITE_ID) && (async () => {
        const result = await loadFactoryAgent(false);
        if (!result.ok) options.onNotice?.({ kind: 'sandbox-failure', id: AGENT_SUITE_ID, message: result.error });
      }));
    } finally {
      restoring = false;
    }
  }

  async function unload(id: string): Promise<void> {
    if (id === AGENT_SUITE_ID) await activeTurn?.session.finish(false);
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
      bindings: capabilities.inspectBindings(),
      surfaces: surfaces.inspect(),
      rootStack: surfaces.root.inspect(),
      recentErrors: recentErrors.map(entry => ({ ...entry })),
      moduleHistory: manager.history(),
    };
  }

  function inspectSummary(id?: string) {
    return boundToolResult(summarizeInspection(inspect(), id));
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
        options.recoveryCopy, options.restart, options.onRestoreFactoryAgent, options.recoveryActions);
    });
    return recovery;
  }

  return { attachRoot: (host: HTMLElement) => surfaces.root.attach(host), load, swap, unload, inspect, inspectSummary, enterRecovery,
    enableFactorySeed: manager.enableFactorySeed,
    async disableFactorySeed(id: string) {
      if (id === AGENT_SUITE_ID || !seeds.has(id)) throw new Error('Unknown optional factory seed');
      await manager.disableFactorySeed(id, () => unload(id));
    },
    stage: manager.stage, install: manager.install, rollback: manager.rollback, restoreAfterBoot, exitTakeover,
    harness, rollbackAgentSuite, restoreFactoryAgent: () => loadFactoryAgent(true) };
}
