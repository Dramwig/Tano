// SPDX-License-Identifier: Apache-2.0
import type { KernelInspection } from '@tano.page/kernel';
import { distroEntryDomain, distroEntryEnabledByDefault, distroEntryExposure, type DistroManifest, type DistroModuleExposure } from './distro-manifest-schema';
import type { DistroModuleProvenance, DistroProvenance } from './distro-overlay';
import type { FactoryModuleInactiveReason, ListedFactoryModule } from './modules';
import type { CompositionSession } from '../../composition/session';
import type { CompositionSource } from './composition';

export interface DescribedDistroModule {
  readonly sources?: readonly CompositionSource[];
  readonly id: string;
  readonly name?: string;
  readonly groupId?: string;
  readonly domain: 'trusted' | 'sandboxed';
  readonly exposure: DistroModuleExposure;
  readonly hostModule?: string;
  readonly origin: string;
  readonly enabledByDefault: boolean;
  readonly requires: readonly string[];
  readonly provides: readonly string[];
  readonly provenance?: DistroModuleProvenance;
  /** Runtime fields are present only in live workbench mode, never fabricated in offline CLI dumps. */
  readonly active?: boolean;
  readonly state?: string;
  readonly missing?: readonly string[];
  readonly possibleProviders?: Readonly<Record<string, readonly string[]>>;
  readonly waitingReason?: string;
  readonly needsReapproval?: boolean;
  readonly inactiveReason?: FactoryModuleInactiveReason;
  readonly recoveryHint?: string;
}

export interface DescribedWorkbenchDistro {
  readonly profile?: { readonly id: string; readonly name: string; readonly revision: number };
  readonly selectedSuites?: readonly string[];
  readonly mode: 'live' | 'offline';
  readonly distro: {
    readonly id: string;
    readonly name: string;
    readonly version: string;
    readonly shell: readonly string[];
  };
  readonly layers: DistroProvenance['layers'];
  readonly modules: readonly DescribedDistroModule[];
}

function buildRecoveryHint(item: ListedFactoryModule): string | undefined {
  if (item.active) return undefined;
  if (item.inactiveReason === 'user-disabled') {
    return `在「设置 → 功能模块」中重新启用 ${item.name ?? item.id}。`;
  }
  if (item.inactiveReason === 'needs-reapproval') {
    return '模块内容或绑定权限已变更，请重新审批后再启用。';
  }
  if (item.inactiveReason === 'no-provider' && item.missing?.length) {
    const providers = item.missing.flatMap((cap) => item.possibleProviders?.[cap] ?? []);
    if (providers.length > 0) {
      return `启用提供所需能力的模块（${[...new Set(providers)].join('、')}）后将自动恢复。`;
    }
    return `缺少能力 ${item.missing.join('、')}，请安装或启用对应提供方模块。`;
  }
  if (item.inactiveReason === 'failed') {
    return '模块启动失败，可在模块管理中点击重试。';
  }
  return undefined;
}

/**
 * Produces a read-only, sanitized description of the effective distribution manifest,
 * field-level provenance, and (when live) runtime states and recovery hints (ADR 0003 W35-14).
 * Contains zero credentials, executable code, or writable host objects.
 */
export function describeWorkbenchDistro(input: {
  readonly composition?: CompositionSession;
  readonly manifest: DistroManifest;
  readonly provenance: DistroProvenance;
  readonly runtimeModules?: readonly ListedFactoryModule[];
  readonly kernelInspection?: KernelInspection;
}): DescribedWorkbenchDistro {
  const { manifest, provenance, runtimeModules, kernelInspection } = input;
  const profile = input.composition?.revision;
  const choices = input.composition?.preview(input.composition.selection);
  const live = Boolean(runtimeModules || kernelInspection);
  const runtimeById = new Map((runtimeModules ?? []).map((item) => [item.id, item]));
  const inspectedById = new Map(
    (kernelInspection?.modules ?? []).map((item) => [item.manifest.id, item]),
  );

  const modules: DescribedDistroModule[] = manifest.modules.map((entry) => {
    const prov = provenance.modules[entry.id];
    const reqNames = (entry.requires ?? []).map((req) =>
      typeof req === 'string' ? req : req.name,
    );
    const base: DescribedDistroModule = {
      ...(choices && { sources: choices.modules.find(m => m.id === entry.id)?.sources }),
      id: entry.id,
      ...(entry.name !== undefined ? { name: entry.name } : {}),
      ...(entry.groupId !== undefined ? { groupId: entry.groupId } : {}),
      domain: distroEntryDomain(entry),
      exposure: distroEntryExposure(entry),
      ...(entry.hostModule !== undefined && { hostModule: entry.hostModule }),
      origin: entry.origin ?? 'factory',
      enabledByDefault: distroEntryEnabledByDefault(entry),
      requires: Object.freeze(reqNames),
      provides: Object.freeze([...(entry.provides ?? [])]),
      ...(prov ? { provenance: prov } : {}),
    };

    if (!live) return Object.freeze(base);

    const rt = runtimeById.get(entry.id);
    const insp = inspectedById.get(entry.id);
    const state = rt?.deferred ? 'deferred' : rt?.state ?? insp?.state ?? (runtimeModules ? 'filtered' : 'disabled');
    const active = rt ? rt.active : state === 'active';
    const missing = rt?.missing ?? insp?.missing;
    const waitingReason = rt?.waitingReason ?? insp?.waitingReason;
    const needsReapproval = rt?.needsReapproval ?? insp?.needsReapproval;
    const recoveryHint = rt ? buildRecoveryHint(rt) : undefined;

    return Object.freeze({
      ...base,
      active,
      state,
      ...(missing?.length ? { missing: [...missing] } : {}),
      ...(rt?.possibleProviders ? { possibleProviders: rt.possibleProviders } : {}),
      ...(waitingReason !== undefined && state === 'waiting' ? { waitingReason } : {}),
      ...(needsReapproval ? { needsReapproval: true } : {}),
      ...(rt?.inactiveReason !== undefined ? { inactiveReason: rt.inactiveReason } : {}),
      ...(recoveryHint !== undefined ? { recoveryHint } : {}),
    });
  });

  for (const choice of choices?.installations ?? []) {
    const sources: CompositionSource[] = [{
      kind: 'generated', digest: choice.digest, version: choice.version, enabled: choice.enabled,
    }];
    if (choice.preference !== undefined) sources.push({ kind: 'manual', enabled: choice.preference });
    modules.push(Object.freeze({
      id: choice.id, domain: 'sandboxed', exposure: 'builtin', origin: 'user', enabledByDefault: false,
      sources, requires: [], provides: [], state: 'installed',
      recoveryHint: '在种子工作台核对实际运行状态和授权',
    }));
  }
  return Object.freeze({
    ...(profile && { profile: { id: profile.current.id, name: profile.current.name, revision: profile.document.revision } }),
    ...(choices && { selectedSuites: choices.selection.suites }),
    mode: live ? 'live' : 'offline',
    distro: Object.freeze({
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      shell: Object.freeze([...manifest.shell]),
    }),
    layers: provenance.layers,
    modules: Object.freeze(modules),
  });
}
