// SPDX-License-Identifier: Apache-2.0
import {
  AGENT_HARNESS, AGENT_SUITE_ID, type AgentHarnessDescription, type AgentHarnessSession,
} from './agent-suite/contract.js';
import { createAgentProbe, validateDescription, validateSuiteManifest } from './agent-suite/probe.js';
import { createAgentTurn } from './agent-suite/turn.js';
import { CapabilityTable, type ScopedCapability } from './capabilities.js';
import { buildDependencyGraph, checkCandidateGraph, computeDeactivationOrder, isBlockingRequirement } from './graph.js';
import { validateManifest } from './manifest.js';
import type { CapabilityBindingPlan } from './modules/capability-bindings.js';
import { createModuleManager, stageFailure, stageInput } from './modules/manager.js';
import { packageBytes, packageHash, parseSandboxPackage } from './modules/package.js';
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
  BeforeDeactivateHook,
  DeactivationReason,
  Disposer,
  KernelInspection,
  KernelModule,
  LoadModuleOptions,
  LogLevel,
  ModuleContext,
  ModuleManifest,
  ModuleState,
  SwapDependentOutcome,
  SwapPhase,
  SwapResult,
  UnloadModuleOptions,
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
  /** Optional vetoable preflight hook invoked once per affected batch before cascade deactivation. */
  beforeDeactivate?: BeforeDeactivateHook;
}

type LoadableModule = KernelModule | SandboxedModulePackage;

interface ModuleRecord {
  module?: LoadableModule;
  scope: ModuleScope;
  hash?: string;
  state: ModuleState;
  activatedAt?: number;
  lastError?: string;
  desired?: boolean;
  missing?: readonly string[];
  waitingReason?: string;
  needsReapproval?: boolean;
  approvedHash?: string;
  approvedBindings?: readonly string[];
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
  const beforeDeactivateHooks = new Set<BeforeDeactivateHook>();
  if (options.beforeDeactivate) beforeDeactivateHooks.add(options.beforeDeactivate);
  const RESTART_WINDOW_MS = 60_000;
  const MAX_AUTO_RESTARTS = 3;
  const restartHistory = new Map<
    string,
    { timestamps: number[]; seenInitial: boolean; fingerprint?: string }
  >();
  function providerFingerprint(manifest: ModuleManifest, selfHash?: string): string {
    const depHashes = (manifest.requires ?? [])
      .filter(isBlockingRequirement)
      .map((req) => {
        const ownerId = capabilities.inspect()[req.name];
        const ownerRec = ownerId ? modules.get(ownerId) : undefined;
        return `${req.name}:${ownerId ?? ''}:${ownerRec?.hash ?? ownerRec?.scope.manifest.version ?? ''}`;
      })
      .sort()
      .join('|');
    return `${selfHash ?? manifest.version}::${depHashes}`;
  }
  function checkAutoRestartBudget(
    id: string,
    manifest: ModuleManifest,
    selfHash?: string,
  ): boolean {
    const now = Date.now();
    const fp = providerFingerprint(manifest, selfHash);
    let entry = restartHistory.get(id);
    if (!entry) {
      entry = { timestamps: [], seenInitial: true, fingerprint: fp };
      restartHistory.set(id, entry);
      return true;
    }
    if (!entry.seenInitial) {
      entry.seenInitial = true;
      entry.fingerprint = fp;
      return true;
    }
    if (entry.fingerprint !== fp) {
      entry.timestamps = [];
      entry.fingerprint = fp;
    }
    entry.timestamps = entry.timestamps.filter((ts) => now - ts < RESTART_WINDOW_MS);
    if (entry.timestamps.length >= MAX_AUTO_RESTARTS) {
      return false;
    }
    entry.timestamps.push(now);
    return true;
  }
  let lifecycleQueue: Promise<void> = Promise.resolve();
  function serializeLifecycle<T>(task: () => Promise<T>): Promise<T> {
    const run = lifecycleQueue.then(task, task);
    lifecycleQueue = run.then(() => undefined, () => undefined);
    return run;
  }
  const recentErrors: KernelInspection['recentErrors'] = [];
  const surfaces = new SurfaceTable(new RootStack(() => { void exitTakeover(); }, options.renderTakeover, options.onTakeover));
  function computeActiveTopologicalRanks(): ReadonlyMap<string, number> {
    const activeNodes = [...modules.values()]
      .filter((record) => !record.scope.signal.aborted && (record.state === 'active' || record.state === 'registered'))
      .map((record) => ({
        id: record.scope.manifest.id,
        domain: record.scope.manifest.domain,
        requires: record.scope.manifest.requires,
        provides: record.scope.manifest.provides,
      }));
    const graph = buildDependencyGraph(activeNodes);
    return new Map(graph.topologicalOrder.map((id, index) => [id, index]));
  }
  const capabilities = new CapabilityTable(options.storage, (name, providerId) => {
    const unexpectedDependents: string[] = [];
    for (const record of modules.values()) {
      if (record.scope.signal.aborted || record.state !== 'active') continue;
      if (record.scope.manifest.requires?.some(req => req.name === name && (!req.optional || req.config !== undefined))) {
        unexpectedDependents.push(record.scope.manifest.id);
      }
    }
    if (unexpectedDependents.length > 0) {
      void serializeLifecycle(async () => {
        if (recovery) return;
        const activeNodes = [...modules.values()]
          .filter((record) => !record.scope.signal.aborted && (record.state === 'active' || record.state === 'registered'))
          .map((record) => ({
            id: record.scope.manifest.id,
            domain: record.scope.manifest.domain,
            requires: record.scope.manifest.requires,
            provides: record.scope.manifest.provides,
          }));
        const graph = buildDependencyGraph(activeNodes);
        const plan = computeDeactivationOrder(graph, unexpectedDependents);
        await runBeforeDeactivate(plan.order, 'crash');
        if (plan.order.includes(AGENT_SUITE_ID)) {
          await activeTurn?.session.finish(false);
        }
        const moved = await disposeRecordsToWaiting(plan.order);
        refreshWaitingMissing(moved);
      });
    }
    void providerId;
  }, options.onNotice, computeActiveTopologicalRanks);
  let recovery: Promise<void> | undefined;
  let activeTurn: ReturnType<typeof createAgentTurn> | undefined;
  let restoring = false;
  const protectedIds = new Set(options.protectedModuleIds ?? []);
  const seeds = new Map<string, SandboxedModulePackage>();
  for (const input of [...options.factorySeeds ?? [], ...options.factoryAgentSuite ? [options.factoryAgentSuite] : []]) {
    const seed = parseSandboxPackage(input, 'factory');
    seeds.set(seed.manifest.id, seed);
  }
  function missingBlockingCapabilities(manifest: ModuleManifest): string[] {
    const missing: string[] = [];
    for (const req of manifest.requires ?? []) {
      if (!isBlockingRequirement(req)) continue;
      // bind() creates this scoped provider per sandbox. It is never
      // registered globally. Restore still checks the privileged approval.
      if (req.name === MODULES_CAPABILITY && manifest.domain === 'sandboxed' && requestsModulePrivilege(manifest)) continue;
      if (!capabilities.has(req.name)) missing.push(req.name);
    }
    return missing;
  }

  function registerWaitingRecord(
    module: LoadableModule,
    manifest: ModuleManifest,
    missing: readonly string[],
    extras: {
      hash?: string;
      approvedHash?: string;
      approvedBindings?: readonly string[];
      waitingReason?: string;
      needsReapproval?: boolean;
    } = {},
  ): ModuleRecord {
    const record: ModuleRecord = {
      ...register(module, manifest, extras.hash),
      state: 'waiting',
      desired: true,
      missing: [...missing],
      waitingReason:
        extras.waitingReason ??
        (missing.length > 0 ? `Waiting for capabilities: ${missing.join(', ')}` : 'Waiting for dependencies'),
      ...(extras.needsReapproval ? { needsReapproval: true } : {}),
      ...(extras.approvedHash !== undefined ? { approvedHash: extras.approvedHash } : {}),
      ...(extras.approvedBindings !== undefined ? { approvedBindings: [...extras.approvedBindings] } : {}),
    };
    modules.set(manifest.id, record);
    return record;
  }

  async function disposeRecordsToWaiting(ids: readonly string[]): Promise<ModuleRecord[]> {
    const movedToWaiting: ModuleRecord[] = [];
    for (const depId of ids) {
      const record = modules.get(depId);
      const pendingCandidate = candidates.get(depId);
      if (!record || record.state === 'disposed') continue;
      const savedModule = record.module;
      const savedManifest = record.scope.manifest;
      const savedDesired = record.desired !== false;
      const savedHash = record.hash;
      const savedApprovedHash = record.approvedHash;
      const savedApprovedBindings = record.approvedBindings;
      await Promise.all([
        dispose(record),
        pendingCandidate && pendingCandidate !== record && dispose(pendingCandidate),
      ]);
      if (savedDesired && savedModule) {
        const waiting = registerWaitingRecord(savedModule, savedManifest, [], {
          hash: savedHash,
          approvedHash: savedApprovedHash,
          approvedBindings: savedApprovedBindings,
        });
        movedToWaiting.push(waiting);
      } else {
        record.desired = false;
        record.state = 'disposed';
      }
    }
    return movedToWaiting;
  }

  function refreshWaitingMissing(waitingRecords: readonly ModuleRecord[]): void {
    for (const waiting of waitingRecords) {
      if (waiting.needsReapproval) continue;
      const missing = missingBlockingCapabilities(waiting.scope.manifest);
      waiting.missing = missing;
      waiting.waitingReason =
        missing.length > 0 ? `Waiting for capabilities: ${missing.join(', ')}` : 'Waiting for dependencies';
    }
  }

  const manager = createModuleManager({
    store: options.moduleStore, bootGuard: options.bootGuard, approve: options.approve,
    stageCheck: options.stageCheck, onNotice: options.onNotice,
    missingCapabilities: missingBlockingCapabilities,
    registerWaiting: (pkg, hash, approvedBindings, needsReapproval) => {
      const missing = missingBlockingCapabilities(pkg.manifest);
      registerWaitingRecord(pkg, pkg.manifest, missing, {
        hash,
        approvedHash: hash,
        ...(approvedBindings !== undefined ? { approvedBindings } : {}),
        ...(needsReapproval
          ? {
              needsReapproval: true,
              waitingReason: 'Capability binding description changed; re-approval required',
            }
          : {}),
      });
    },
    planBindings: manifest => capabilities.planBindings(manifest),
    checkGraph: manifest => {
      const existing = [...modules.values()]
        .filter(record => record.state === 'active' || record.state === 'registered')
        .map(record => ({
          id: record.scope.manifest.id,
          domain: record.scope.manifest.domain,
          requires: record.scope.manifest.requires,
          provides: record.scope.manifest.provides,
        }));
      const hostCaps = Object.entries(capabilities.inspect())
        .filter(([, owner]) => owner === 'kernel')
        .map(([name]) => name);
      const graph = checkCandidateGraph(existing, manifest, { hostCapabilities: hostCaps });
      const issues: Array<{ code: string; location: string; message: string }> = [];
      for (const dup of graph.duplicateProviders) {
        if (dup.providers.includes(manifest.id)) {
          issues.push({
            code: 'duplicate_capability_provider',
            location: 'manifest.provides',
            message: `Capability "${dup.capability}" is already provided by another module (${dup.providers.join(', ')})`,
          });
        }
      }
      for (const cycle of graph.cycles) {
        if (cycle.modules.includes(manifest.id)) {
          issues.push({
            code: 'dependency_cycle',
            location: 'manifest.requires',
            message: `Blocking dependency cycle detected: ${cycle.path}`,
          });
        }
      }
      issues.push(...capabilities.validateRequirements(manifest));
      return issues;
    },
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
      apiVersion: 1,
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
      onCapabilityEvent: access.onCapabilityEvent,
      dispatchCapabilityEvent: access.dispatchCapabilityEvent,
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
    record.missing = undefined;
    record.waitingReason = undefined;
    record.needsReapproval = undefined;
  }

  function dispose(record: ModuleRecord, reason?: unknown): Promise<void> {
    record.module = undefined;
    return record.scope.dispose(reason);
  }

  let waking = false;
  let wakeAgain = false;

  async function wakeWaitingModules(): Promise<void> {
    if (recovery) return;
    if (waking) {
      wakeAgain = true;
      return;
    }
    waking = true;
    try {
      do {
        wakeAgain = false;
        const waitingRecords = [...modules.values()].filter(
          (record) => record.state === 'waiting' && record.desired && !record.needsReapproval,
        );
        if (!waitingRecords.length) break;

        // Refresh missing capability diagnostics for every waiting module.
        const readyRecords: ModuleRecord[] = [];
        for (const record of waitingRecords) {
          const missing = missingBlockingCapabilities(record.scope.manifest);
          record.missing = missing;
          if (missing.length === 0) {
            readyRecords.push(record);
          } else {
            record.waitingReason = `Waiting for capabilities: ${missing.join(', ')}`;
          }
        }
        if (!readyRecords.length) break;

        // Activate ready waiting modules in deterministic topological order.
        const graph = buildDependencyGraph(
          readyRecords.map((record) => ({
            id: record.scope.manifest.id,
            domain: record.scope.manifest.domain,
            requires: record.scope.manifest.requires,
            provides: record.scope.manifest.provides,
          })),
          { hostCapabilities: Object.keys(capabilities.inspect()) },
        );
        const byId = new Map(readyRecords.map((record) => [record.scope.manifest.id, record]));
        const orderedIds = graph.topologicalOrder.length
          ? graph.topologicalOrder
          : readyRecords.map((record) => record.scope.manifest.id);

        for (const id of orderedIds) {
          if (recovery) break;
          const record = byId.get(id);
          if (!record || modules.get(id) !== record || record.state !== 'waiting' || !record.desired) continue;
          const missing = missingBlockingCapabilities(record.scope.manifest);
          if (missing.length > 0) {
            record.missing = missing;
            record.waitingReason = `Waiting for capabilities: ${missing.join(', ')}`;
            continue;
          }
          const mod = record.module;
          if (!mod) continue;
          const manifest = record.scope.manifest;

          if (manifest.domain === 'sandboxed' && 'worker' in mod) {
            const actualHash = await packageHash(packageBytes(mod));
            if (!checkAutoRestartBudget(id, manifest, actualHash)) {
              record.state = 'failed';
              record.desired = false;
              record.missing = undefined;
              record.waitingReason = undefined;
              recordError(
                record,
                `Auto-restart halted for ${id}: restarted more than ${MAX_AUTO_RESTARTS} times within 60s`,
              );
              await dispose(record);
              continue;
            }
            if (record.approvedHash && actualHash !== record.approvedHash) {
              record.needsReapproval = true;
              record.waitingReason = 'Module content changed; re-approval required';
              continue;
            }
            const bindings = capabilities.planBindings(manifest);
            if (bindings.report.errors.length) {
              record.state = 'failed';
              record.desired = false;
              record.missing = undefined;
              record.waitingReason = undefined;
              recordError(record, bindings.report.errors[0].message);
              continue;
            }
            if (
              record.approvedBindings !== undefined &&
              JSON.stringify(bindings.descriptions) !== JSON.stringify(record.approvedBindings)
            ) {
              record.needsReapproval = true;
              record.waitingReason = 'Capability binding description changed; re-approval required';
              continue;
            }
            const saveOnWake =
              record.approvedBindings === undefined && manifest.origin !== 'factory'
                ? () => manager.backfillApprovedBindings(id, actualHash, bindings.descriptions)
                : () => {};
            const applied = await applySandbox(mod, actualHash, saveOnWake, bindings, undefined, false);
            if (!applied.ok) {
              record.state = 'failed';
              record.desired = false;
              record.missing = undefined;
              record.waitingReason = undefined;
              recordError(record, applied.error);
            } else {
              wakeAgain = true;
            }
            continue;
          }

          if ('activate' in mod) {
            if (!checkAutoRestartBudget(id, manifest)) {
              record.state = 'failed';
              record.desired = false;
              record.missing = undefined;
              record.waitingReason = undefined;
              recordError(
                record,
                `Auto-restart halted for ${id}: restarted more than ${MAX_AUTO_RESTARTS} times within 60s`,
              );
              await dispose(record);
              continue;
            }
            const nextRecord = register(mod, manifest);
            nextRecord.desired = true;
            const bindings = capabilities.planBindings(manifest);
            const { access, context } = bind(nextRecord);
            modules.set(id, nextRecord);
            try {
              bindings.assertAvailable();
              access.checkRequirements();
              await mod.activate(context);
              context.signal.throwIfAborted();
              access.checkRequirements();
              access.checkProviders();
              capabilities.applyBindings(nextRecord.scope, bindings, access.caller);
              markActive(nextRecord);
              access.publish();
              wakeAgain = true;
            } catch (error) {
              nextRecord.desired = false;
              if (!context.signal.aborted) {
                nextRecord.state = 'failed';
                recordError(nextRecord, errorMessage(error));
              }
              await dispose(nextRecord);
            }
          }
        }
      } while (wakeAgain && !recovery);
    } finally {
      waking = false;
    }
  }

  async function load(module: LoadableModule, loadOptions: LoadModuleOptions = {}): Promise<void> {
    if (recovery) throw new Error('The kernel is in recovery');
    const manifest = validateManifest(module.manifest);
    validateSuiteManifest(manifest);
    const { id } = manifest;
    // Explicit manual load resets any auto-restart throttle for this module.
    restartHistory.delete(id);
    const previous = modules.get(id);
    if ((previous && previous.state !== 'waiting' && !previous.scope.signal.aborted) || candidates.has(id)) {
      throw new Error(`Module ${id} is already loaded`);
    }
    if (previous && previous.state !== 'disposed' && previous.state !== 'waiting') {
      // An aborted scope can still own a slot while its async cleanup runs.
      await previous.scope.dispose();
      if (recovery) throw new Error('The kernel is in recovery');
      if (modules.get(id) !== previous) throw new Error(`Module ${id} is already loaded`);
    }
    const whenUnavailable = loadOptions.whenUnavailable ?? 'fail';
    if (whenUnavailable === 'wait' && manifest.origin === 'factory') {
      const missing = missingBlockingCapabilities(manifest);
      if (missing.length > 0) {
        if (manifest.domain === 'sandboxed') {
          if (!options.sandboxExecutor) throw new Error(`Sandbox executor is unavailable: ${id}`);
          const parsed = parseSandboxPackage(module, 'factory');
          const hash = await packageHash(packageBytes(parsed));
          registerWaitingRecord(parsed, parsed.manifest, missing, { hash, approvedHash: hash });
        } else {
          if (!('activate' in module)) throw new Error('Only factory modules may use the trusted domain');
          registerWaitingRecord(module, manifest, missing);
        }
        return;
      }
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
    record.desired = true;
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
      restartHistory.set(id, {
        timestamps: [],
        seenInitial: true,
        fingerprint: providerFingerprint(manifest, record.hash),
      });
      access.publish();
      await wakeWaitingModules();
    } catch (error) {
      record.desired = false;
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
      const replacingUnseededFactory =
        !canReplaceFactory(id) &&
        current !== undefined &&
        current.scope.manifest.origin === 'factory' &&
        (pkg.manifest.origin !== 'factory' ||
          (!current.scope.signal.aborted &&
            current.state !== 'waiting' &&
            current.state !== 'failed' &&
            current.state !== 'disposed'));
      if (
        candidates.has(id) ||
        replacingUnseededFactory ||
        (current?.state === 'registered' && !current.scope.signal.aborted)
      ) {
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
    if (!wasRunning) {
      void dispose(record, new Error(message));
      return;
    }
    record.desired = false;
    void serializeLifecycle(async () => {
      if (!recovery && modules.get(id) === record) {
        const activeNodes = [...modules.values()]
          .filter((rec) => rec === record || (!rec.scope.signal.aborted && (rec.state === 'active' || rec.state === 'registered')))
          .map((rec) => ({
            id: rec.scope.manifest.id,
            domain: rec.scope.manifest.domain,
            requires: rec.scope.manifest.requires,
            provides: rec.scope.manifest.provides,
          }));
        const graph = buildDependencyGraph(activeNodes);
        const plan = computeDeactivationOrder(graph, [id]);
        await runBeforeDeactivate(plan.order, 'crash');
        if (plan.order.includes(AGENT_SUITE_ID)) {
          await activeTurn?.session.finish(false);
        }
        const movedToWaiting = await disposeRecordsToWaiting(plan.dependents);
        await dispose(record, new Error(message));
        record.state = 'disposed';
        refreshWaitingMissing(movedToWaiting);
      } else {
        await dispose(record, new Error(message));
        record.state = 'disposed';
      }
      options.onNotice?.({ kind: 'sandbox-failure', id, message });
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

        // Compute trusted blocking dependents before swapping so preflight runs before any commit/disposal.
        let trustedDependentsInDisposeOrder: ModuleRecord[] = [];
        if (previous && previous.state === 'active') {
          const activeNodes = [...modules.values()]
            .filter((record) => record.state === 'active' || record.state === 'registered')
            .map((record) => ({
              id: record.scope.manifest.id,
              domain: record.scope.manifest.domain,
              requires: record.scope.manifest.requires,
              provides: record.scope.manifest.provides,
            }));
          const graph = buildDependencyGraph(activeNodes);
          const plan = computeDeactivationOrder(graph, [id]);
          trustedDependentsInDisposeOrder = plan.dependents
            .map((depId) => modules.get(depId))
            .filter(
              (rec): rec is ModuleRecord =>
                Boolean(rec && rec.state === 'active' && rec.scope.manifest.domain === 'trusted' && rec.module && 'activate' in rec.module),
            );
          // Even a leaf provider may own dirty buffers or file handlers.
          await runBeforeDeactivate(
            [...trustedDependentsInDisposeOrder.map((rec) => rec.scope.manifest.id), id],
            'swap',
          );
          context.signal.throwIfAborted();
          signal?.throwIfAborted();
        }

        // Snapshot trusted dependents before tearing down old provider.
        const dependentSnapshots = new Map<string, { module: KernelModule; manifest: ModuleManifest; snapshot?: unknown; hadSnapshot: boolean; prevVersion: string }>();
        for (const dep of trustedDependentsInDisposeOrder) {
          const depMod = dep.module as KernelModule;
          const hadSnapshot = typeof depMod.snapshotState === 'function';
          dependentSnapshots.set(dep.scope.manifest.id, {
            module: depMod,
            manifest: dep.scope.manifest,
            snapshot: hadSnapshot ? depMod.snapshotState!() : undefined,
            hadSnapshot,
            prevVersion: dep.scope.manifest.version,
          });
        }

        // Dispose trusted blocking dependents in reverse topological order before replacing provider.
        for (const dep of trustedDependentsInDisposeOrder) {
          await dispose(dep);
          dep.state = 'disposed';
        }

        capabilities.applyBindings(candidate.scope, bindings, access.caller);
        clearBootGuard();
        save?.();
        view.commit();
        signal?.removeEventListener('abort', cancel);
        markActive(candidate);
        candidate.desired = true;
        if (hash) candidate.approvedHash = hash;
        if ('worker' in next) candidate.approvedBindings = [...bindings.descriptions];
        modules.set(id, candidate);
        access.publish();
        if (previous && previous.state !== 'waiting' && !previous.scope.signal.aborted) await dispose(previous);
        release();

        // Restart trusted blocking dependents in topological order against the new provider.
        const dependentOutcomes: SwapDependentOutcome[] = [];
        for (const dep of [...trustedDependentsInDisposeOrder].reverse()) {
          const depId = dep.scope.manifest.id;
          const saved = dependentSnapshots.get(depId)!;
          const nextDep = register(saved.module, saved.manifest);
          nextDep.desired = true;
          const depBindings = capabilities.planBindings(saved.manifest);
          const { access: depAccess, context: depCtx } = bind(nextDep);
          modules.set(depId, nextDep);
          try {
            depBindings.assertAvailable();
            depAccess.checkRequirements();
            await saved.module.activate(depCtx);
            depCtx.signal.throwIfAborted();
            depAccess.checkRequirements();
            depAccess.checkProviders();
            let depMigrated = false;
            if (saved.hadSnapshot && saved.module.migrate) {
              await saved.module.migrate(saved.snapshot, saved.prevVersion);
              depMigrated = true;
            }
            capabilities.applyBindings(nextDep.scope, depBindings, depAccess.caller);
            markActive(nextDep);
            depAccess.publish();
            dependentOutcomes.push({
              id: depId,
              status: depMigrated ? 'restarted' : 'cold-restarted',
              migrated: depMigrated,
            });
          } catch (error) {
            const message = errorMessage(error);
            nextDep.desired = false;
            if (!depCtx.signal.aborted) {
              nextDep.state = 'failed';
              recordError(nextDep, message);
            }
            await dispose(nextDep);
            dependentOutcomes.push({
              id: depId,
              status: 'failed',
              error: message,
            });
          }
        }

        await wakeWaitingModules();
        return {
          ok: true,
          migrated,
          ...(dependentOutcomes.length > 0 ? { dependents: dependentOutcomes } : {}),
        };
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

  async function runBeforeDeactivate(
    ids: readonly string[],
    reason: DeactivationReason,
  ): Promise<void> {
    if (reason === 'recovery' || !ids.length || !beforeDeactivateHooks.size) return;
    if (reason === 'crash') {
      // Crash cascades cannot be vetoed, so run every preflight hook on a best-effort basis
      // to flush dirty buffers without aborting dependent teardown.
      for (const hook of [...beforeDeactivateHooks]) {
        try {
          await hook(ids, reason);
        } catch (error) {
          recentErrors.push({
            moduleId: ids[ids.length - 1] ?? 'kernel',
            message: `Crash preflight: ${errorMessage(error)}`,
          });
          if (recentErrors.length > RECENT_ERROR_LIMIT) recentErrors.shift();
        }
      }
      return;
    }
    for (const hook of [...beforeDeactivateHooks]) {
      const verdict = await hook(ids, reason);
      if (verdict === false) {
        throw new Error(`Deactivation of [${ids.join(', ')}] was vetoed`);
      }
      if (verdict && typeof verdict === 'object' && verdict.allow === false) {
        throw new Error(verdict.reason || `Deactivation of [${ids.join(', ')}] was vetoed`);
      }
    }
  }

  async function reapprove(id: string, signal?: AbortSignal): Promise<InstallResult> {
    if (recovery) return { ok: false, phase: 'stage', error: 'The kernel is in recovery' };
    const record = modules.get(id);
    if (
      !record ||
      record.scope.manifest.domain !== 'sandboxed' ||
      !record.module ||
      !('worker' in record.module)
    ) {
      return { ok: false, phase: 'stage', error: `Module ${id} is not a waiting sandboxed module` };
    }
    if (record.state !== 'waiting' || !record.needsReapproval) {
      return { ok: false, phase: 'stage', error: `Module ${id} does not require re-approval` };
    }
    const missing = missingBlockingCapabilities(record.scope.manifest);
    if (missing.length > 0) {
      return { ok: false, phase: 'stage', error: `Missing required capability "${missing[0]}"` };
    }
    return manager.reapprovePackage(record.module, signal);
  }

  async function unload(id: string, unloadOptions: UnloadModuleOptions = {}): Promise<void> {
    const reason: DeactivationReason = unloadOptions.reason ?? 'unload';
    if (reason === 'recovery') {
      if (id === AGENT_SUITE_ID) await activeTurn?.session.finish(false);
      const current = modules.get(id);
      const candidate = candidates.get(id);
      if (current) {
        current.desired = false;
        current.missing = undefined;
        current.waitingReason = undefined;
        current.needsReapproval = undefined;
      }
      await Promise.all([
        current && current.state !== 'disposed' && dispose(current),
        candidate && candidate !== current && dispose(candidate),
      ]);
      if (current) current.state = 'disposed';
      return;
    }

    return serializeLifecycle(async () => {
      const current = modules.get(id);
      const candidate = candidates.get(id);
      if (!current && !candidate) return;

      const activeNodes = [...modules.values()]
        .filter((record) => record.state === 'active' || record.state === 'registered')
        .map((record) => ({
          id: record.scope.manifest.id,
          domain: record.scope.manifest.domain,
          requires: record.scope.manifest.requires,
          provides: record.scope.manifest.provides,
        }));
      const graph = buildDependencyGraph(activeNodes);
      const plan =
        current && (current.state === 'active' || current.state === 'registered')
          ? computeDeactivationOrder(graph, [id])
          : { order: [id], targets: [id], dependents: [] };

      // Vetoable preflight runs once for the entire affected closure before any disposal begins.
      await runBeforeDeactivate(plan.order, reason);

      if (plan.order.includes(AGENT_SUITE_ID)) {
        await activeTurn?.session.finish(false);
      }

      const movedToWaiting = await disposeRecordsToWaiting(plan.dependents);
      const targetRecord = modules.get(id);
      const targetCandidate = candidates.get(id);
      if (targetRecord) {
        targetRecord.desired = false;
        targetRecord.missing = undefined;
        targetRecord.waitingReason = undefined;
        targetRecord.needsReapproval = undefined;
      }
      await Promise.all([
        targetRecord && targetRecord.state !== 'disposed' && dispose(targetRecord),
        targetCandidate && targetCandidate !== targetRecord && dispose(targetCandidate),
      ]);
      if (targetRecord) targetRecord.state = 'disposed';

      // Refresh missing capabilities on all waiting dependents after target capabilities are withdrawn.
      refreshWaitingMissing(movedToWaiting);
    });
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
      modules: [...modules.values()].map(
        ({ scope, state, activatedAt, lastError, missing, waitingReason, needsReapproval }) => ({
          manifest: scope.manifest,
          state,
          ...(activatedAt !== undefined && { activatedAt }),
          ...(lastError !== undefined && { lastError }),
          ...(missing?.length ? { missing: [...missing] } : {}),
          ...(waitingReason !== undefined && { waitingReason }),
          ...(needsReapproval ? { needsReapproval: true } : {}),
        }),
      ),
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
      await Promise.all([...ids].map(id => unload(id, { reason: 'recovery' })));
      signal?.throwIfAborted();
      renderRecovery(host, errorMessage(reason),
        recentErrors.slice(-5).map(({ moduleId, message }) => `${moduleId}: ${message}`),
        options.recoveryCopy, options.restart, options.onRestoreFactoryAgent, options.recoveryActions);
    });
    return recovery;
  }

  function onBeforeDeactivate(hook: BeforeDeactivateHook): Disposer {
    beforeDeactivateHooks.add(hook);
    return () => {
      beforeDeactivateHooks.delete(hook);
    };
  }

  return { attachRoot: (host: HTMLElement) => surfaces.root.attach(host), load, swap, unload, onBeforeDeactivate, inspect, inspectSummary, enterRecovery,
    enableFactorySeed: manager.enableFactorySeed,
    async disableFactorySeed(id: string) {
      if (id === AGENT_SUITE_ID || !seeds.has(id)) throw new Error('Unknown optional factory seed');
      await manager.disableFactorySeed(id, () => unload(id, { reason: 'disable' }));
    },
    stage: manager.stage, install: manager.install, rollback: manager.rollback, reapprove, restoreAfterBoot, exitTakeover,
    harness, rollbackAgentSuite, restoreFactoryAgent: () => loadFactoryAgent(true) };
}
