// SPDX-License-Identifier: Apache-2.0
import { errorMessage } from '../scope.js';
import type { BootGuardStore, SandboxedModulePackage } from '../sandbox/index.js';
import type { ModuleManifest, ModuleOrigin, SwapResult } from '../types.js';
import type { CapabilityBindingPlan } from './capability-bindings.js';
import { MODULE_HISTORY_LIMIT, requestsModulePrivilege, type ApprovalPresenter, type InstallFailure, type InstallResult, type KernelNotice, type ModuleApproval, type ModuleHistoryEntry, type ModuleStore, type StageCheck, type StageIssue, type StageReport, type StageResult } from './index.js';
import { checkPackageSize, packageBytes, packageDiff, packageHash, parseSandboxPackage } from './package.js';

const MAX_DRAFTS = 32;

export function stageFailure(error: unknown): StageResult {
  const message = errorMessage(error);
  return { ok: false, phase: 'stage', error: message,
    report: { errors: [{ code: 'invalid_package', location: 'package', message }], warnings: [] } };
}

// ABI 1 Workers may still pass a package directly.
export function stageInput(input: unknown): { pkg: unknown } | { copyId: string } {
  if (input && typeof input === 'object') {
    const hasPackage = Object.hasOwn(input, 'pkg');
    if (Object.hasOwn(input, 'copyId')) {
      const { copyId } = input as { copyId: unknown };
      if (hasPackage || typeof copyId !== 'string' || !copyId.trim()) {
        throw new Error('Stage requires exactly one of pkg and copyId');
      }
      return { copyId };
    }
    if (hasPackage) return { pkg: (input as { pkg: unknown }).pkg };
  }
  return { pkg: input };
}

export function createModuleManager(options: {
  store?: ModuleStore;
  bootGuard?: BootGuardStore;
  approve?: ApprovalPresenter;
  stageCheck?: StageCheck;
  checkGraph?: (manifest: ModuleManifest) => readonly StageIssue[];
  missingCapabilities?: (manifest: ModuleManifest) => readonly string[];
  registerWaiting?: (
    pkg: SandboxedModulePackage,
    hash: string,
    approvedBindings?: readonly string[],
    needsReapproval?: boolean,
  ) => void;
  planBindings: (manifest: ModuleManifest) => CapabilityBindingPlan;
  onNotice?: (notice: KernelNotice) => void;
  currentHash: (id: string) => string | undefined;
  readSource: (id: string) => SandboxedModulePackage | null;
  factorySource?: (id: string) => SandboxedModulePackage | undefined;
  validateUserPackage?: (pkg: SandboxedModulePackage) => void;
  beforeAuthorize?: (id: string) => void | Promise<void>;
  apply: (pkg: SandboxedModulePackage, hash: string, save: () => void, bindings: CapabilityBindingPlan, signal?: AbortSignal) => Promise<SwapResult>;
}) {
  const drafts = new Map<string, Awaited<ReturnType<typeof prepare>>>();
  const busy = new Set<string>();
  let restored = false;
  const failed = (phase: InstallFailure['phase'], error: unknown): InstallFailure =>
    ({ ok: false, phase, error: errorMessage(error) });

  const SANDBOX_ORIGINS: readonly ModuleOrigin[] = ['user', 'workspace', 'community'];

  async function prepare(
    input: unknown,
    origin: ModuleOrigin | readonly ModuleOrigin[] = SANDBOX_ORIGINS,
  ) {
    const pkg = parseSandboxPackage(input, origin);
    if (pkg.manifest.origin !== 'factory') options.validateUserPackage?.(pkg);
    const encoded = packageBytes(pkg);
    checkPackageSize(encoded.length);
    const bindings = options.planBindings(pkg.manifest);
    const graphErrors = options.checkGraph?.(pkg.manifest) ?? [];
    const checked = await options.stageCheck?.(pkg);
    const report = {
      errors: [...bindings.report.errors, ...graphErrors, ...(checked?.errors ?? [])],
      warnings: [...bindings.report.warnings, ...(checked?.warnings ?? [])],
    };
    return { pkg, hash: await packageHash(encoded), bytes: encoded.length, report, bindings };
  }

  async function stagePackage(
    input: unknown,
    origin: ModuleOrigin | readonly ModuleOrigin[],
    retain: boolean,
  ): Promise<StageResult> {
    try {
      const draft = await prepare(input, origin);
      const { report, bytes, hash } = draft;
      if (report.errors.length) return { ...failed('stage', report.errors[0].message), phase: 'stage', report };
      const draftId = crypto.randomUUID();
      if (retain) {
        drafts.set(draftId, draft);
        if (drafts.size > MAX_DRAFTS) drafts.delete(drafts.keys().next().value!);
      }
      return { ok: true, draftId, report, bytes, hash };
    } catch (error) {
      return stageFailure(error);
    }
  }

  function backfillApprovedBindings(
    id: string,
    hash: string,
    descriptions: readonly string[],
  ): void {
    if (!options.store) return;
    const currentHistory = options.store.history(id);
    if (!currentHistory.length) return;
    let updated = false;
    const frozen = Object.freeze([...descriptions]);
    const nextHistory = currentHistory.map((entry) => {
      if (entry.hash === hash && entry.approvedBindings === undefined) {
        updated = true;
        return { ...entry, approvedBindings: frozen };
      }
      return entry;
    });
    if (updated) {
      options.store.save(id, nextHistory);
    }
  }

  async function authorize(
    draft: Awaited<ReturnType<typeof prepare>>,
    mode: 'auto' | 'rollback' | 'reapprove' = 'auto',
    signal?: AbortSignal,
  ): Promise<InstallResult> {
    const { pkg, hash, bytes, report, bindings } = draft;
    const id = pkg.manifest.id;
    if (report.errors.length) return failed('stage', report.errors[0].message);
    if (!options.store || !options.approve || !options.bootGuard) return failed('approval', 'Sandbox approval, history, or boot guard is unavailable');
    if (busy.has(id)) return failed('approval', `Module ${id} already has a pending operation`);
    busy.add(id);
    try {
      signal?.throwIfAborted();
      await options.beforeAuthorize?.(id);
      signal?.throwIfAborted();
      try { bindings.assertAvailable(); }
      catch (error) { return failed('stage', error); }
      const history = options.store.history(id);
      const previous = history.find(entry => entry.hash === options.currentHash(id)) ?? history[0];
      const active = options.readSource(id);
      const privileged = requestsModulePrivilege(pkg.manifest);
      const operation: ModuleApproval['operation'] =
        mode === 'rollback'
          ? 'rollback'
          : mode === 'reapprove'
            ? 'reapprove'
            : active || previous
              ? 'replace'
              : 'install';
      const approved = await options.approve({
        operation,
        manifest: pkg.manifest,
        takesRoot: pkg.manifest.surfaces?.includes('root') ?? false,
        ...(privileged && { privileged: true }),
        bytes, hash, diff: packageDiff(active ?? previous?.pkg, pkg), report,
        bindings: bindings.descriptions,
      }, signal);
      signal?.throwIfAborted();
      if (!approved) return failed('approval', 'Module approval declined');
      const approvedBindings = Object.freeze([...bindings.descriptions]);
      const version = { pkg, hash, bytes, approvedAt: Date.now(), ...(privileged && { privileged: true as const }), approvedBindings };
      const result = await options.apply(pkg, hash, () => {
        if (pkg.manifest.origin === 'factory') {
          selectFactory(id);
          return;
        }
        // Workspace-scoped modules live in `.tano/modules/` and are authorized per
        // `(workspaceId, moduleId, contentHash)` in device-local trust storage, never
        // persisted in the global cross-workspace module history store.
        if (pkg.manifest.origin === 'workspace') return;
        const latest = options.store!.history(id).filter(entry => entry.hash !== hash);
        options.store!.save(id, [version, ...latest].slice(0, MODULE_HISTORY_LIMIT), 'history');
      }, bindings, signal);
      return result.ok ? { ...result, id, version: pkg.manifest.version, hash } : result;
    } catch (error) {
      return failed('approval', error);
    } finally {
      busy.delete(id);
    }
  }

  async function install(draftId: string, signal?: AbortSignal): Promise<InstallResult> {
    const draft = drafts.get(draftId);
    if (!draft) return failed('stage', 'Module draft expired or was not found');
    const result = await authorize(draft, 'auto', signal);
    if (result.ok) drafts.delete(draftId);
    return result;
  }

  async function rollback(id: string, signal?: AbortSignal): Promise<InstallResult> {
    try {
      const current = options.currentHash(id);
      const stored = options.store?.history(id).find(entry => entry.hash !== current);
      const factory = !stored && options.factorySource?.(id);
      if (!stored && !factory) return failed('history', `No known good version of ${id} is available`);
      const prepared = stored ? await prepare(stored.pkg) : await prepare(factory, 'factory');
      if (prepared.pkg.manifest.id !== id || (stored && prepared.hash !== stored.hash)) {
        return failed('history', 'Stored module integrity check failed');
      }
      if (prepared.hash === current) return failed('history', `No previous version of ${id} is available`);
      return await authorize(prepared, 'rollback', signal);
    } catch (error) {
      return failed('history', error);
    }
  }

  function historyFor(id: string): ModuleHistoryEntry['versions'] {
    return options.store?.history(id).map(({ pkg, hash, bytes, approvedAt }) =>
      ({ version: pkg.manifest.version, hash, bytes, approvedAt })) ?? [];
  }

  function history(): ModuleHistoryEntry[] {
    return options.store?.ids().map(id => ({ id, versions: historyFor(id) })) ?? [];
  }

  function selectFactory(id: string) {
    const history = options.store?.history(id);
    if (history) options.store!.save(id, history, 'factory');
  }

  async function restoreAfterBoot(factoryOnly = false, loadFactory?: () => Promise<void>) {
    if (restored) return;
    restored = true;
    const interrupted = new Set(options.bootGuard?.read() ?? []);
    for (const id of interrupted) {
      options.onNotice?.({ kind: 'boot-skip', id, message: `Skipped ${id} after an interrupted activation` });
      options.bootGuard!.setPending(id, false);
    }
    await loadFactory?.();
    // A boot that encountered an interrupted activation stays on the factory distro.
    if (factoryOnly || interrupted.size || !options.store || !options.bootGuard) return;
    for (const id of options.store.ids()) {
      if (busy.has(id)) continue;
      busy.add(id);
      try {
        if (options.store.isDisabled?.(id)) continue;
        if (options.store.selectsFactory?.(id)) {
          const seed = options.factorySource?.(id);
          if (!seed || options.currentHash(id)) continue;
          const missing = options.missingCapabilities?.(seed.manifest) ?? [];
          if (missing.length > 0 && options.registerWaiting) {
            const hash = await packageHash(packageBytes(seed));
            options.registerWaiting(seed, hash);
            continue;
          }
          const { pkg, hash, report, bindings } = await prepare(seed, 'factory');
          if (report.errors.length) throw new Error(report.errors[0].message);
          const result = await options.apply(pkg, hash, () => {}, bindings);
          if (!result.ok) throw new Error(result.error);
          continue;
        }
        const stored = options.store.history(id)[0];
        if (!stored || stored.pkg.manifest.origin === 'workspace' || stored.pkg.manifest.surfaces?.includes('root')) continue;
        const missing = options.missingCapabilities?.(stored.pkg.manifest) ?? [];
        if (missing.length > 0 && options.registerWaiting) {
          const encoded = packageBytes(stored.pkg);
          checkPackageSize(encoded.length);
          const hash = await packageHash(encoded);
          if (hash !== stored.hash || stored.pkg.manifest.id !== id) {
            throw new Error('Stored module did not pass integrity or stage checks');
          }
          if (requestsModulePrivilege(stored.pkg.manifest) && stored.privileged !== true) {
            throw new Error('Stored module requires explicit approval for kernel.modules');
          }
          options.registerWaiting(stored.pkg, hash, stored.approvedBindings);
          continue;
        }
        const prepared = await prepare(stored.pkg);
        if (prepared.hash !== stored.hash || prepared.pkg.manifest.id !== id || prepared.report.errors.length) {
          throw new Error('Stored module did not pass integrity or stage checks');
        }
        if (requestsModulePrivilege(prepared.pkg.manifest) && stored.privileged !== true) {
          throw new Error('Stored module requires explicit approval for kernel.modules');
        }
        if (
          stored.approvedBindings !== undefined &&
          JSON.stringify(prepared.bindings.descriptions) !== JSON.stringify(stored.approvedBindings)
        ) {
          if (options.registerWaiting) {
            options.registerWaiting(prepared.pkg, prepared.hash, stored.approvedBindings, true);
            continue;
          }
          throw new Error('Capability binding description changed; re-approval required');
        }
        // Legacy pre-0.21.1 records have `approvedBindings === undefined`. Allow one-time migration
        // without re-prompting or expanding privilege, and backfill `approvedBindings` on commit.
        const save =
          stored.approvedBindings === undefined
            ? () => backfillApprovedBindings(id, prepared.hash, prepared.bindings.descriptions)
            : () => {};
        const result = await options.apply(prepared.pkg, prepared.hash, save, prepared.bindings);
        if (!result.ok) throw new Error(result.error);
      } catch (error) {
        options.onNotice?.({ kind: 'sandbox-failure', id, message: errorMessage(error) });
      } finally {
        busy.delete(id);
      }
    }
  }

  return {
    async stage(input: unknown) {
      try {
        const selection = stageInput(input);
        if ('copyId' in selection) throw new Error('Working copies are private to the creating module');
        return stagePackage(selection.pkg, SANDBOX_ORIGINS, true);
      } catch (error) {
        return stageFailure(error);
      }
    },
    async enableFactorySeed(id: string): Promise<InstallResult> {
      try {
        const seed = options.factorySource?.(id);
        if (!seed) return failed('stage', 'Unknown factory seed');
        return await authorize(await prepare(seed, 'factory'), 'auto');
      } catch (error) { return failed('stage', error); }
    },
    async reapprovePackage(pkg: SandboxedModulePackage, signal?: AbortSignal): Promise<InstallResult> {
      try {
        return await authorize(await prepare(pkg, pkg.manifest.origin), 'reapprove', signal);
      } catch (error) {
        return failed('stage', error);
      }
    },
    async disableFactorySeed(id: string, unload: () => Promise<void>) {
      if (busy.has(id)) throw new Error('Seed has a pending operation');
      busy.add(id);
      try {
        await unload();
        options.store?.save(id, options.store.history(id), 'disabled');
      } finally { busy.delete(id); }
    },
    stageProbe: (pkg: SandboxedModulePackage) => stagePackage(pkg, pkg.manifest.origin === 'factory' ? 'factory' : 'user', false),
    backfillApprovedBindings,
    prepare, selectFactory, install, rollback, history, historyFor, restoreAfterBoot,
  };
}
