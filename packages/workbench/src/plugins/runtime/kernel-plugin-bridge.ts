// SPDX-License-Identifier: Apache-2.0
import {
  SANDBOX_LIMITS,
  packageBytes,
  parseSandboxPackage,
  type ApprovalPresenter,
  type BootGuardStore,
  type CapabilityRequirement,
  type ModuleApproval,
  type SandboxAssetEntry,
  type SandboxUiBundle,
  type SandboxedModulePackage,
  type StageIssue,
} from '@tano.page/kernel';
import { createKernelRepository } from '@tano.page/kernel/dom';
import { validateActivationHints, type DistroActivationHints } from '@tano.page/protocol/distro';
import {
  convertPluginPackageToKernelPackage,
  summarizeUnifiedModuleManifest,
  type ConvertPluginToKernelOptions,
  type PluginPackage,
} from '@tano.page/protocol';
import { createApprovalPresenter } from '../../kernel-host/kernel/approval';
import {
  resolveWorkbenchCapabilityBridge,
  type CapabilityBridge,
} from '../../kernel-host/factory/capability-bridge';
import { pluginApplicationStorage } from '../catalog/packages';
import { distroEntryDomain, getDefaultDistroManifest } from '../../kernel-host/factory/distro-manifest-schema';

const TANO_SERVICE_PREFIX = 'tano.service.';

/** Finds a factory trusted module declaring the capability, even while it is not loaded. */
function findFactoryTrustedProvider(targetId: string, serviceName: string) {
  for (const entry of getDefaultDistroManifest().modules) {
    if (distroEntryDomain(entry) !== 'trusted') continue;
    for (const capability of entry.provides ?? []) {
      if ((entry.id === targetId && capability === serviceName) || capability === `${targetId}.${serviceName}`) {
        return { moduleId: entry.id, capability };
      }
    }
  }
  return undefined;
}
import {
  TANO_RUNTIME_CAPABILITY,
  TANO_WORKSPACE_WRITE_EFFECT_CAPABILITY,
  tanoPluginDispatchCapability,
} from '../kernel/capability-map';

export interface UnifiedConvertedPluginPackage {
  pkg: SandboxedModulePackage;
  /** Host-side discovery only. Not a kernel capability or a grant. */
  activationHints?: DistroActivationHints;
  externalizedAssets: ReadonlyMap<string, Uint8Array>;
  bytes: number;
  hash: string;
}

const encoder = new TextEncoder();

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Converts a Plugin V1/V2 package into a validated `@tano.page/kernel` ABI 1 `SandboxedModulePackage`.
 * For heavy offline plugins (such as Excalidraw ~3.7 MB or Word/Presentation previews) whose
 * inline UI or worker payloads exceed `SANDBOX_LIMITS.sourceBytes`, oversized bundles are
 * automatically externalized into content-addressed `assets` descriptors with thin bootstrap stubs,
 * fulfilling ADR 0002 D7 without weakening kernel byte budgets.
 */
export interface ConvertPluginToKernelBridgeOptions extends ConvertPluginToKernelOptions {
  /**
   * Capabilities withheld at kernel binding time (for example, workspace write capabilities
   * denied to personal-scope modules under `personalCodePolicy: 'read-only'`).
   */
  deniedCapabilities?: ReadonlySet<string>;
}

export async function convertPluginToKernelSandboxPackage(
  legacyPkg: PluginPackage,
  options?: ConvertPluginToKernelBridgeOptions,
): Promise<UnifiedConvertedPluginPackage> {
  const origin = options?.origin ?? 'user';
  const converted = convertPluginPackageToKernelPackage(legacyPkg, { ...options, origin });
  const externalizedAssets = new Map<string, Uint8Array>();
  const assets: SandboxAssetEntry[] = [...(converted.assets ?? [])];

  // For executable Plugin V2 packages, include the base `tano.runtime` capability and per-module
  // host dispatch capability, and mark cross-plugin `tano.service.*` links optional so lazy
  // provider plugins can be woken on demand via `services.call`.
  const denied = options?.deniedCapabilities;
  const normalizedRequires: CapabilityRequirement[] = (converted.manifest.requires as CapabilityRequirement[])
    .filter((req) => !denied?.has(req.name))
    .map((req) => (req.name.startsWith('tano.service.') && !req.optional ? { ...req, optional: true } : req));
  const normalizedProvides = [...converted.manifest.provides];
  if (legacyPkg.manifest.manifestVersion === 2) {
    if (!normalizedRequires.some((req) => req.name === TANO_RUNTIME_CAPABILITY)) {
      normalizedRequires.push({ name: TANO_RUNTIME_CAPABILITY });
    }
    if (
      !denied?.has(TANO_WORKSPACE_WRITE_EFFECT_CAPABILITY) &&
      !normalizedRequires.some((req) => req.name === TANO_WORKSPACE_WRITE_EFFECT_CAPABILITY)
    ) {
      normalizedRequires.push({ name: TANO_WORKSPACE_WRITE_EFFECT_CAPABILITY });
    }
    const dispatchCap = tanoPluginDispatchCapability(converted.manifest.id);
    if (!normalizedProvides.includes(dispatchCap)) {
      normalizedProvides.push(dispatchCap);
    }
  }
  const kernelManifest = {
    ...converted.manifest,
    requires: normalizedRequires,
    provides: normalizedProvides,
  };

  let worker = converted.worker;
  let views: Record<string, SandboxUiBundle> | undefined = converted.views
    ? { ...converted.views }
    : undefined;

  const currentSize = () =>
    packageBytes({
      manifest: kernelManifest,
      worker,
      ...(views ? { views } : {}),
      ...(assets.length ? { assets } : {}),
    }).length;

  // Externalize oversized view sources/styles first if the inline package exceeds SANDBOX_LIMITS.sourceBytes.
  if (currentSize() > SANDBOX_LIMITS.sourceBytes && views) {
    for (const [viewId, bundle] of Object.entries(views)) {
      const nextBundle: { html: string; css: string; source: string } = {
        html: bundle.html,
        css: bundle.css,
        source: bundle.source,
      };
      const sourceBytes = encoder.encode(bundle.source);
      if (sourceBytes.byteLength > 24 * 1024) {
        const digest = await sha256Hex(sourceBytes);
        const assetPath = `assets/views/${viewId}.js`;
        externalizedAssets.set(assetPath, sourceBytes);
        assets.push({
          path: assetPath,
          digest,
          bytes: sourceBytes.byteLength,
          mimeType: 'application/javascript',
        });
        nextBundle.source = `/* externalized-asset:${assetPath}#${digest} */\n`;
      }
      const cssBytes = encoder.encode(bundle.css);
      if (cssBytes.byteLength > 24 * 1024) {
        const digest = await sha256Hex(cssBytes);
        const assetPath = `assets/views/${viewId}.css`;
        externalizedAssets.set(assetPath, cssBytes);
        assets.push({
          path: assetPath,
          digest,
          bytes: cssBytes.byteLength,
          mimeType: 'text/css',
        });
        nextBundle.css = `/* externalized-asset:${assetPath}#${digest} */`;
      }
      views[viewId] = nextBundle;
    }
  }

  // Externalize oversized worker payload if still over the inline source budget.
  if (currentSize() > SANDBOX_LIMITS.sourceBytes) {
    const workerBytes = encoder.encode(worker);
    const digest = await sha256Hex(workerBytes);
    const assetPath = 'assets/worker.js';
    externalizedAssets.set(assetPath, workerBytes);
    assets.push({
      path: assetPath,
      digest,
      bytes: workerBytes.byteLength,
      mimeType: 'application/javascript',
    });
    worker = `/* externalized-asset:${assetPath}#${digest} */\n`;
  }

  const candidate = {
    manifest: kernelManifest,
    worker,
    ...(views ? { views } : {}),
    ...(assets.length ? { assets } : {}),
  };

  const pkg = parseSandboxPackage(candidate, origin);
  const encoded = packageBytes(pkg);
  const hash = await sha256Hex(encoded);
  return {
    pkg,
    ...(legacyPkg.manifest.manifestVersion === 2 && legacyPkg.manifest.activationHints !== undefined && {
      activationHints: validateActivationHints(legacyPkg.manifest.activationHints, pkg.manifest.id),
    }),
    externalizedAssets,
    bytes: encoded.length,
    hash,
  };
}

/**
 * Builds a standard `@tano.page/kernel` `ModuleApproval` request from a Plugin V1/V2 package so
 * plugin installs, updates, and rollbacks share the exact same kernel approval UI.
 */
export async function buildKernelApprovalRequestForPlugin(
  legacyPkg: PluginPackage,
  options?: {
    operation?: 'install' | 'replace' | 'rollback';
    origin?: 'user' | 'workspace' | 'community';
    pathScopes?: readonly string[];
    diff?: string;
    warnings?: readonly StageIssue[];
    capabilityBridge?: CapabilityBridge;
  },
): Promise<ModuleApproval> {
  const { pkg, bytes, hash } = await convertPluginToKernelSandboxPackage(legacyPkg, {
    origin: options?.origin ?? 'user',
    pathScopes: options?.pathScopes,
  });
  const bridge = options?.capabilityBridge ?? resolveWorkbenchCapabilityBridge();
  const usesServices = legacyPkg.manifest.manifestVersion === 2 ? (legacyPkg.manifest.usesServices ?? []) : [];
  const trustedServiceSummaries = new Map<string, string>();
  const extraWarnings: StageIssue[] = [...(options?.warnings ?? [])];

  if (bridge && usesServices.length > 0) {
    for (const dep of usesServices) {
      const info = bridge.describeForApproval(dep.pluginId, dep.service);
      if (!info) continue;
      const key = `${dep.pluginId}.${dep.service}`;
      if (info.exposed) {
        trustedServiceSummaries.set(
          key,
          `调用受信模块能力 ${info.capabilityName}（${info.providerModuleId}）：${info.approvalSummary}${dep.optional ? '（可选）' : ''}`,
        );
      } else {
        trustedServiceSummaries.set(
          key,
          `请求调用未对沙箱开放的受信能力 ${info.capabilityName}（运行时将被拒绝）`,
        );
        extraWarnings.push({
          code: 'UNEXPOSED_TRUSTED_CAPABILITY',
          location: 'manifest.usesServices',
          message: `受信模块能力 ${info.capabilityName} 未对沙箱开放，调用将被拒绝。`,
        });
      }
    }
  }

  // Service requirements are described here from the structured `usesServices` declaration
  // instead of rewriting generic summary text, so wording changes cannot desync the two.
  const requires = (pkg.manifest.requires ?? []).filter((req) => req.name !== TANO_RUNTIME_CAPABILITY);
  const serviceRequires = requires.filter((req) => req.name.startsWith(TANO_SERVICE_PREFIX));
  const summary = summarizeUnifiedModuleManifest({
    ...pkg.manifest,
    requires: requires.filter((req) => !req.name.startsWith(TANO_SERVICE_PREFIX)),
  });
  const serviceLines = serviceRequires.map((req) => {
    const key = req.name.slice(TANO_SERVICE_PREFIX.length);
    const optional = Boolean(req.optional) || usesServices.some((dep) => `${dep.pluginId}.${dep.service}` === key && dep.optional);
    const trusted = trustedServiceSummaries.get(key);
    if (trusted) return trusted;
    const dep = usesServices.find((item) => `${item.pluginId}.${item.service}` === key);
    const factoryProvider = dep ? findFactoryTrustedProvider(dep.pluginId, dep.service) : undefined;
    if (factoryProvider) {
      return `调用受信模块能力 ${factoryProvider.capability}（${factoryProvider.moduleId}，当前未加载，启用后按其开放范围校验）${optional ? '（可选）' : ''}`;
    }
    return `调用模块服务 ${key}${optional ? '（可选）' : ''}`;
  });
  const bindings = [...summary.capabilitySummaries, ...serviceLines];
  return {
    operation: options?.operation ?? 'install',
    manifest: pkg.manifest,
    takesRoot: pkg.manifest.surfaces?.includes('root') ?? false,
    bytes,
    hash,
    diff: options?.diff ?? '',
    report: {
      errors: [],
      warnings: extraWarnings,
    },
    bindings,
  };
}

/**
 * Presents a Plugin V1/V2 approval request through the unified `@tano.page/kernel` approval presenter.
 */
export async function requestKernelPluginApproval(
  legacyPkg: PluginPackage,
  options?: {
    operation?: 'install' | 'replace' | 'rollback';
    origin?: 'user' | 'workspace' | 'community';
    pathScopes?: readonly string[];
    diff?: string;
    warnings?: readonly StageIssue[];
    presenter?: ApprovalPresenter;
    signal?: AbortSignal;
    document?: Document;
    allowUntrustedForTest?: boolean;
  },
): Promise<boolean> {
  const request = await buildKernelApprovalRequestForPlugin(legacyPkg, options);
  const presenter =
    options?.presenter ??
    createApprovalPresenter(options?.document ?? document, {
      allowUntrustedForTest: options?.allowUntrustedForTest,
    });
  return presenter(request, options?.signal);
}

/**
 * Shares `@tano.page/kernel/dom`'s boot guard (`tano.kernel.boot.v1`) so plugins and kernel modules
 * use a single startup crash-protection ledger.
 */
export function createUnifiedPluginBootGuard(
  storage: Pick<Storage, 'getItem' | 'setItem'> = pluginApplicationStorage(),
): BootGuardStore {
  return createKernelRepository(storage).bootGuard;
}
