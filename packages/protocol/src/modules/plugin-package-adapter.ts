// SPDX-License-Identifier: Apache-2.0
import {
  parsePluginPackage,
  type PluginManifest,
  type PluginPackage,
  type PluginUiBundle,
} from '../plugins/extensions';
import {
  pluginManifestToKernelManifest,
  summarizeTanoCapabilities,
  type KernelCapabilityRequirement,
  type MappedKernelManifestSeed,
} from './sdk-capabilities';

export interface KernelAssetDescriptor {
  path: string;
  digest: string;
  bytes: number;
  mimeType: string;
}

export interface ConvertedKernelModulePackage {
  manifest: MappedKernelManifestSeed;
  worker: string;
  ui?: PluginUiBundle;
  views?: Record<string, PluginUiBundle>;
  assets?: KernelAssetDescriptor[];
}

export interface ConvertPluginToKernelOptions {
  origin?: 'user' | 'workspace' | 'community';
  pathScopes?: readonly string[];
  assets?: readonly KernelAssetDescriptor[];
}

export interface UnifiedModuleSummary {
  id: string;
  version: string;
  origin: 'factory' | 'user' | 'workspace' | 'community';
  domain: 'trusted' | 'sandboxed';
  capabilities: string[];
  capabilitySummaries: string[];
  highRiskCapabilities: string[];
  isHighRisk: boolean;
  networkOrigins: string[];
  nativeCommands: string[];
  pathScopes: string[];
}

const HIGH_RISK_CAPABILITIES = new Set([
  'tano.documents.write',
  'tano.documents.move',
  'tano.documents.trash',
  'tano.attachments.write',
  'tano.network',
  'tano.connections',
  'tano.native',
  'tano.ai',
  'tano.automations',
  'kernel.modules',
  'workspace.write',
]);

/**
 * Automatically converts any Plugin V1 or V2 package into a canonical `@tano.page/kernel` ABI 1
 * `SandboxedModulePackage` shape so existing installed plugins and bundled V2 plugins
 * run seamlessly on the unified kernel module format.
 */
export function convertPluginPackageToKernelPackage(
  pkg: PluginPackage,
  options?: ConvertPluginToKernelOptions,
): ConvertedKernelModulePackage {
  const manifest = pluginManifestToKernelManifest(pkg.manifest, {
    origin: options?.origin ?? 'user',
    pathScopes: options?.pathScopes,
  });

  const worker =
    pkg.manifest.manifestVersion === 2 && pkg.source?.trim()
      ? pkg.source
      : '// Declarative Tano module (no executable worker body)\n';

  const viewEntries = pkg.ui ? Object.entries(pkg.ui) : [];
  let ui: PluginUiBundle | undefined;
  let views: Record<string, PluginUiBundle> | undefined;

  if (viewEntries.length === 1) {
    const [viewId, bundle] = viewEntries[0]!;
    // Preserve multi-view map by viewId so multi-view hosts and single-view ABI 1 hosts both work.
    views = { [viewId]: { html: bundle.html, css: bundle.css, source: bundle.source } };
  } else if (viewEntries.length > 1) {
    views = Object.fromEntries(
      viewEntries.map(([viewId, bundle]) => [
        viewId,
        { html: bundle.html, css: bundle.css, source: bundle.source },
      ]),
    );
  }

  return {
    manifest,
    worker,
    ...(ui ? { ui } : {}),
    ...(views ? { views } : {}),
    ...(options?.assets?.length ? { assets: options.assets.map((asset) => ({ ...asset })) } : {}),
  };
}

/**
 * Detects whether an unknown JSON object is already a `@tano.page/kernel` ABI 1 sandbox package
 * (as opposed to a legacy Plugin V1/V2 manifest or `packageVersion: 1` bundle).
 */
export function isKernelSandboxPackageShape(value: unknown): value is ConvertedKernelModulePackage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  if (typeof obj.worker !== 'string') return false;
  const manifest = obj.manifest;
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return false;
  const m = manifest as Record<string, unknown>;
  return m.abi === 1 && typeof m.id === 'string' && typeof m.version === 'string';
}

export interface ParsedUnifiedPackage {
  format: 'kernel-abi-1' | 'legacy-plugin-v1' | 'legacy-plugin-v2';
  kernelPackage: ConvertedKernelModulePackage;
  legacyPluginPackage?: PluginPackage;
}

/**
 * Unified entry point accepting either a modern `@tano.page/kernel` ABI 1 module package JSON
 * or a legacy Plugin V1/V2 package JSON, automatically converting legacy packages to the
 * unified kernel module representation.
 */
export function parseUnifiedModuleOrPluginPackage(
  content: string,
  options?: ConvertPluginToKernelOptions,
): ParsedUnifiedPackage {
  const raw: unknown = JSON.parse(content);
  if (isKernelSandboxPackageShape(raw)) {
    return {
      format: 'kernel-abi-1',
      kernelPackage: raw,
    };
  }
  const legacy = parsePluginPackage(content);
  const kernelPackage = convertPluginPackageToKernelPackage(legacy, options);
  return {
    format: legacy.manifest.manifestVersion === 2 ? 'legacy-plugin-v2' : 'legacy-plugin-v1',
    kernelPackage,
    legacyPluginPackage: legacy,
  };
}

/**
 * Produces a unified capability & risk summary from either a kernel manifest or a legacy PluginManifest
 * so approval dialogs, trust prompts, and catalog listings share one canonical representation.
 */
export function summarizeUnifiedModuleManifest(
  manifest:
    | PluginManifest
    | {
        id: string;
        version: string;
        origin?: 'factory' | 'user' | 'workspace' | 'community';
        domain?: 'trusted' | 'sandboxed';
        requires?: readonly KernelCapabilityRequirement[];
      },
): UnifiedModuleSummary {
  const normalized =
    'manifestVersion' in manifest
      ? pluginManifestToKernelManifest(manifest)
      : {
          id: manifest.id,
          version: manifest.version,
          origin: manifest.origin ?? ('user' as const),
          domain: manifest.domain ?? ('sandboxed' as const),
          requires: manifest.requires ?? [],
        };

  const capabilities = normalized.requires.map((req) => req.name);
  const highRiskCapabilities = capabilities.filter((name) => HIGH_RISK_CAPABILITIES.has(name));
  const networkOrigins: string[] = [];
  const nativeCommands: string[] = [];
  const pathScopes: string[] = [];

  for (const req of normalized.requires) {
    const cfg = req.config && typeof req.config === 'object' ? (req.config as Record<string, unknown>) : undefined;
    if (!cfg) continue;
    if ((req.name === 'tano.network' || req.name === 'tano.connections') && Array.isArray(cfg.origins)) {
      for (const origin of cfg.origins) {
        if (typeof origin === 'string' && !networkOrigins.includes(origin)) networkOrigins.push(origin);
      }
    }
    if (req.name === 'tano.native' && Array.isArray(cfg.commands)) {
      for (const cmd of cfg.commands) {
        if (typeof cmd === 'string' && !nativeCommands.includes(cmd)) nativeCommands.push(cmd);
      }
    }
    if (Array.isArray(cfg.pathScopes)) {
      for (const scope of cfg.pathScopes) {
        if (typeof scope === 'string' && !pathScopes.includes(scope)) pathScopes.push(scope);
      }
    }
  }

  return {
    id: normalized.id,
    version: normalized.version,
    origin: normalized.origin,
    domain: normalized.domain,
    capabilities,
    capabilitySummaries: summarizeTanoCapabilities(normalized.requires),
    highRiskCapabilities,
    isHighRisk: highRiskCapabilities.length > 0,
    networkOrigins,
    nativeCommands,
    pathScopes,
  };
}
