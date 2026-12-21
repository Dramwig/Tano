// SPDX-License-Identifier: Apache-2.0
import { buildDependencyGraph } from '@tano.page/kernel';
import { getActivePinia, type Pinia } from 'pinia';
import { shallowRef } from 'vue';
import {
  FACTORY_CAPABILITY_NAMES, normalizeDistroRequirement, type DistroManifest, type DistroResolutionEnv,
} from '../kernel-host/factory/distro-manifest-schema';
import { composeDistro } from '../kernel-host/factory/distro-overlay';
import {
  previewComposition, type ApprovedInstallationReference, type CompositionContext, type CompositionSelection, type CompositionPreview,
} from '../kernel-host/factory/composition';
import type { ListedFactoryModule } from '../kernel-host/factory/modules';
import type { ProfileChange, ProfileHost, ProfileRevision, ProfileStore } from './profiles';
import { profileDigest } from './backend';
import { confirmProfileChange } from './approval';
import { clearDiscovery } from './discovery';

export interface CompositionRuntime {
  readInstallations?(change: ProfileChange): ReturnType<NonNullable<ProfileHost['readInstallations']>>;
  stageInstallations?: ProfileHost['stageInstallations'];
  confirmInstallations?(): boolean;
  list(): readonly ListedFactoryModule[];
  load(id: string): Promise<void>;
  unload(id: string): Promise<void>;
  beforeSwitch?(target: CompositionPreview): Promise<boolean>;
  startSwitch?(target: CompositionPreview): Promise<void>;
  afterSwitch?(target: CompositionPreview): Promise<void>;
  sessions?(): Readonly<Record<string, readonly string[]>>;
}

export interface CompositionProposal {
  readonly enable: readonly string[];
  readonly disable: readonly string[];
  readonly reason: string;
}

const sessions = new WeakMap<Pinia, CompositionSession>();
export function resolveCompositionSession(pinia: Pinia | undefined = getActivePinia()) {
  return pinia && sessions.get(pinia);
}

export async function createCompositionSession(
  product: DistroManifest, env: DistroResolutionEnv, baseModules: readonly string[],
  store: ProfileStore, buildId: string,
) {
  const modules = product.modules.map(({ preview, sandboxLoader, ...entry }) => ({
    ...entry, format: sandboxLoader?.format, digest: sandboxLoader?.expectedDigest ?? sandboxLoader?.lockedDigest(),
  }));
  const manifestDigest = await profileDigest(JSON.stringify({ buildId, ...product, modules, baseModules }));
  const permissions = Object.fromEntries(product.modules.map(entry => {
    const plugin = entry.sandboxLoader?.pluginManifest;
    return [entry.id, [
      ...(entry.requires ?? []).map(req => normalizeDistroRequirement(req).name),
      ...(plugin?.manifestVersion === 2 ? [...plugin.permissions, ...plugin.nativeCommands, ...plugin.networkOrigins] : []),
    ]];
  }));
  return new CompositionSession(product, {
    ...env, baseModules, hostCapabilities: Object.values(FACTORY_CAPABILITY_NAMES), permissions,
  }, store, manifestDigest, await store.read());
}

export class CompositionSession {
  private runtime?: CompositionRuntime;
  private readonly current = shallowRef<ProfileRevision | null>(null);
  readonly busy = shallowRef(false);
  readonly open = shallowRef(false);
  readonly restoring = shallowRef(false);
  readonly error = shallowRef('');
  private readonly order: readonly string[];
  private readonly activeIntent = shallowRef<readonly string[]>([]);
  private readonly installed = shallowRef<readonly ApprovedInstallationReference[]>([]);
  setInstallations(records: readonly ApprovedInstallationReference[]) {
    this.installed.value = records.map(({ id, version, digest, enabled }) => ({ id, version, digest, enabled }));
  }
  private invalidated = false;
  readonly pendingRefresh = shallowRef(false);
  private readonly work = new Map<string, () => boolean>();
  private readonly recovery: Array<() => Promise<void>> = [];

  /** Trusted contributions report only whether work is active. No task data
   * or credentials are put into profiles or exposed to a proposing caller. */
  trackWork(id: string, running: () => boolean) {
    this.work.set(id, running);
    return () => { if (this.work.get(id) === running) this.work.delete(id); };
  }
  private checkWork(target: CompositionPreview) {
    const lost = this.enabled.filter(id => !target.resolved.includes(id));
    if (!lost.length) return;
    const affected = [...this.work].filter(([, running]) => running()).map(([id]) => id);
    if (affected.length) throw new Error('请等待运行任务结束或主动取消，再切换组合 · ' + affected.join('、'));
  }
  /** Register a local reversal before leaving an existing session. Never
   * serialize closures or replay work when restoring the previous selection. */
  onRollback(restore: () => Promise<void>) {
    if (!this.busy.value) throw new Error('没有正在执行的档案切换');
    this.recovery.push(restore);
  }
  private inactiveSeeds?: Set<string>;
  private async restorePrevious() {
    // A new task can veto the switch after preparation but before activation.
    // The store still calls restore in that case. Nothing was detached.
    if (!this.inactiveSeeds) return;
    try {
      await this.activate(this.preview(this.selection), true);
      for (const restore of this.recovery.splice(0).reverse()) await restore();
    } catch (error) {
      // A concurrent publisher can already have invalidated this window.
      // Keep the session warning visible until the user initiates a retry.
      this.pendingRefresh.value = true;
      throw error;
    }
  }
  async retryRefresh() {
    if (this.busy.value || !this.pendingRefresh.value) return;
    this.pendingRefresh.value = false;
    await this.synchronize();
  }
  private readonly activationHandlers = new Set<(target: CompositionPreview) => Promise<void>>();
  onActivation(handler: (target: CompositionPreview) => Promise<void>) {
    this.activationHandlers.add(handler);
    return () => { this.activationHandlers.delete(handler); };
  }
  constructor(
    readonly product: DistroManifest,
    readonly context: CompositionContext,
    readonly store: ProfileStore,
    readonly manifestDigest: string,
    initial: ProfileRevision | null,
  ) {
    this.current.value = initial;
    this.open.value = this.firstRun;
    this.order = buildDependencyGraph(product.modules.map(entry => ({
      id: entry.id, domain: entry.domain ?? 'trusted', requires: (entry.requires ?? []).map(normalizeDistroRequirement),
      provides: entry.provides,
    }))).topologicalOrder;
    this.activeIntent.value = this.intent(this.preview(this.selection));
  }

  get revision() { return this.current.value; }
  get enabled() { return this.activeIntent.value; }
  get selection(): CompositionSelection {
    return this.revision?.current.selection ?? { version: 1, distroId: this.product.id, suites: [], modules: {} };
  }
  get composed() { return composeDistro(this.product, [this.preview(this.selection).overlay]); }
  get firstRun() {
    return !this.revision || (this.revision.current.id === 'initial' && this.revision.document.revision === 1);
  }

  private inspect = () => ({
    product: this.product, manifestDigest: this.manifestDigest,
    context: {
      ...this.context, installations: this.installed.value, previousSelection: this.selection,
      currentEnabled: this.enabled, sessions: this.runtime?.sessions?.(),
      runtime: Object.fromEntries((this.runtime?.list() ?? []).map(entry =>
        [entry.id, entry.deferred ? 'deferred' : entry.state ?? (entry.active ? 'active' : 'disabled')])),
    },
  });

  preview(selection: CompositionSelection, adoptSuites = false): CompositionPreview {
    return previewComposition(this.product, selection, {
      ...this.inspect().context,
      upgradeSnapshot: adoptSuites ? undefined : this.revision?.current.upgradeSnapshot,
    });
  }

  bind(pinia: Pinia, runtime: CompositionRuntime) {
    this.runtime = runtime;
    sessions.set(pinia, this);
    const stop = this.store.subscribe(() => { void this.synchronize(); });
    void this.synchronize();
    return () => {
      stop();
      sessions.delete(pinia);
      clearDiscovery(this);
      this.work.clear();
      this.recovery.length = 0;
      this.runtime = undefined;
    };
  }

  private intent(target: CompositionPreview) {
    return target.modules.filter(m => m.available && m.desired && !m.denied).map(m => m.id);
  }

  private async activate(target: CompositionPreview, restoring = false) {
    if (!this.runtime) throw new Error('组合运行环境尚未就绪');
    if (!restoring) {
      // Desired does not imply approved. Capture before startSwitch can
      // detach resources. Rollback must never re-prompt an inactive seed.
      const live = new Set(this.runtime.list().filter(m => m.active || m.deferred || m.state === 'waiting').map(m => m.id));
      this.inactiveSeeds = new Set(this.product.modules.filter(entry =>
        entry.sandboxLoader?.format === 'kernel-sandbox' && !live.has(entry.id)).map(entry => entry.id));
    }
    await this.runtime.startSwitch?.(target);
    const intent = this.intent(target);
    const ids = restoring ? intent.filter(id => !this.inactiveSeeds?.has(id)) : intent;
    const previous = this.enabled;
    const known = new Map(this.product.modules.map(entry => [entry.id, entry]));
    const managed = (id: string) => known.get(id)?.sandboxLoader?.format !== 'plugin-v2';
    const observed = new Set(this.runtime.list().filter(m => m.active || m.deferred || m.state === 'waiting').map(m => m.id));
    for (const id of [...this.order].reverse()) {
      if (managed(id) && (previous.includes(id) || observed.has(id)) && !ids.includes(id)) await this.runtime.unload(id);
    }
    for (const id of this.order) {
      if (managed(id) && ids.includes(id) && !observed.has(id)) await this.runtime.load(id);
    }
    this.activeIntent.value = intent;
    for (const refresh of this.activationHandlers) await refresh(target);
    await this.runtime.afterSwitch?.(target);
    const failed = this.runtime.list().find(m => ids.includes(m.id) && m.state === 'failed');
    if (failed) throw new Error(`模块激活失败 · ${failed.id}`);
  }

  private async synchronize() {
    if (this.busy.value) { this.invalidated = true; return; }
    if (this.pendingRefresh.value) return;
    this.busy.value = true;
    try {
      const next = await this.store.read();
      if (!next || next.hash === this.revision?.hash || !this.runtime) return;
      const preview = previewComposition(this.product, next.current.selection, {
        ...this.inspect().context, upgradeSnapshot: next.current.upgradeSnapshot,
      });
      this.checkWork(preview);
      if (await this.runtime.beforeSwitch?.(preview) === false) throw new Error('另一窗口已切换档案，请先处理本窗口的草稿或任务');
      this.checkWork(preview);
      try { await this.activate(preview); }
      catch (error) { await this.restorePrevious(); throw error; }
      this.current.value = next;
      this.error.value = '';
      this.open.value = false;
    } catch (error) {
      this.pendingRefresh.value = true;
      this.error.value = String(error);
    } finally { this.finish(); }
  }

  private finish() {
    this.inactiveSeeds = undefined;
    this.recovery.length = 0;
    this.busy.value = false;
    if (this.invalidated && this.runtime) {
      this.invalidated = false;
      void this.synchronize();
    }
  }

  async apply(change: ProfileChange, reason: string, agent = false) {
    if (this.busy.value || !this.runtime) throw new Error('组合正在切换，请稍后重试');
    this.busy.value = true;
    this.error.value = '';
    try {
      const runtime = this.runtime;
      const operation = { ...change };
      const reader = runtime.readInstallations?.bind(runtime);
      const inspection = {
        inspect: this.inspect,
        readInstallations: reader && (async () => {
          const snapshot = await reader(operation);
          if (this.runtime !== runtime) throw new Error('组合运行环境已变更，请重新预览');
          return snapshot;
        }),
      };
      const ticket = await this.store.preview(operation, inspection);
      if (ticket.target.document.previousHash !== (this.revision?.hash ?? null)) {
        this.invalidated = true;
        throw new Error('其他窗口已修改档案，请重新预览');
      }
      const result = await this.store.commit(ticket, {
        ...inspection,
        stageInstallations: runtime.stageInstallations?.bind(runtime),
        prepare: async current => {
          if (!await confirmProfileChange(current, reason, agent) || runtime.confirmInstallations?.() === false) return false;
          this.checkWork(current.composition);
          return await this.runtime?.beforeSwitch?.(current.composition) !== false;
        },
        activate: async next => { this.checkWork(next.composition); await this.activate(next.composition); },
        restore: () => this.restorePrevious(),
      });
      if (result === 'committed') {
        this.pendingRefresh.value = false;
        this.current.value = ticket.target;
        this.open.value = false;
      } else if (result !== 'cancelled') {
        this.error.value = result === 'conflict' ? '其他窗口已修改档案，两个版本均已保留' : '预览已过期，请重新确认';
      }
      return result;
    } catch (error) {
      this.error.value = String(error);
      throw error;
    } finally { this.finish(); }
  }

  save(selection: CompositionSelection, reason: string, adoptSuites = false, agent = false) {
    const current = this.revision?.current;
    return this.apply(current
      ? { op: 'update', id: current.id, selection, adoptSuites }
      : { op: 'create', id: 'default', name: '我的工作台', selection }, reason, agent);
  }

  propose({ enable, disable, reason }: CompositionProposal, agent = true) {
    if (!Array.isArray(enable) || !Array.isArray(disable) || typeof reason !== 'string' || !reason.trim() ||
        reason.length > 1000 || enable.some(id => disable.includes(id))) throw new Error('无效的组合提议');
    const choices = this.preview(this.selection);
    const available = new Set(choices.modules.filter(item => item.available).map(item => item.id));
    for (const entry of choices.installations) available.add(entry.id);
    const modules = { ...this.selection.modules };
    for (const id of [...enable, ...disable]) {
      if (!available.has(id)) throw new Error(`当前没有可用模块 ${id}`);
      modules[id] = enable.includes(id);
    }
    return this.save({ ...this.selection, modules }, reason, false, agent);
  }
}
