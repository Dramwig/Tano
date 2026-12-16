// SPDX-License-Identifier: Apache-2.0
import {
  packageBytes,
  parseSandboxPackage,
  type ModuleOrigin,
  type SandboxedModulePackage,
} from '@tano.page/kernel';
import {
  canonicalPluginJson,
  parsePluginPackage,
  type PluginManifest,
  type PluginPackage,
} from '@tano.page/protocol';

export type DistroSandboxPackageFormat = 'plugin-v2' | 'kernel-sandbox';

export interface LoadedDistroSandboxPackage {
  readonly format: DistroSandboxPackageFormat;
  readonly id: string;
  readonly version: string;
  /** SHA-256 hex digest computed and locked on first load. */
  readonly digest: string;
  readonly pluginPackage?: PluginPackage;
  readonly kernelPackage?: SandboxedModulePackage;
}

export interface DistroSandboxPackageLoader {
  readonly format: DistroSandboxPackageFormat;
  /** Optional pinned SHA-256 hex digest verified on load. */
  readonly expectedDigest?: string;
  /** True for system plugins (default enabled, toggleable, cannot be uninstalled). */
  readonly system?: boolean;
  /** Lightweight manifest preview available without loading the bundle payload. */
  readonly pluginManifest?: PluginManifest;
  /** Optional marketplace category metadata. */
  readonly category?: { readonly id: string; readonly label: string };
  /** Returns the locked digest once loaded (or `expectedDigest` if pre-pinned). */
  lockedDigest(): string | undefined;
  /** Lazy-loads the bundle, verifies its ID and SHA-256 digest, and caches the locked result. */
  load(): Promise<LoadedDistroSandboxPackage>;
}

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const textEncoder = new TextEncoder();

export async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function isValidDistroDigest(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_RE.test(value);
}

function unwrapDefaultExport(raw: unknown): unknown {
  if (raw && typeof raw === 'object' && 'default' in raw && (raw as { default?: unknown }).default !== undefined) {
    return (raw as { default: unknown }).default;
  }
  return raw;
}

export interface CreatePluginV2DistroLoaderOptions {
  readonly id: string;
  readonly system?: boolean;
  readonly pluginManifest?: PluginManifest;
  readonly category?: { readonly id: string; readonly label: string };
  readonly expectedDigest?: string;
  readonly loadBundle: () => Promise<unknown>;
}

/**
 * Creates a lazy Plugin V2 bundle loader for a factory sandboxed distribution module.
 * The heavy bundle JSON is imported only when `load()` is called, then parsed, hashed
 * with SHA-256 (matching `pluginIntegrity`), and locked against drift or tampering.
 */
export function createPluginV2DistroSandboxLoader(
  options: CreatePluginV2DistroLoaderOptions,
): DistroSandboxPackageLoader {
  if (options.expectedDigest !== undefined && !isValidDistroDigest(options.expectedDigest)) {
    throw new Error(`Invalid expectedDigest for distro module ${options.id}`);
  }
  let locked: string | undefined = options.expectedDigest;
  let pending: Promise<LoadedDistroSandboxPackage> | undefined;

  return Object.freeze({
    format: 'plugin-v2' as const,
    ...(options.expectedDigest !== undefined && { expectedDigest: options.expectedDigest }),
    ...(options.system !== undefined && { system: options.system }),
    ...(options.pluginManifest !== undefined && { pluginManifest: options.pluginManifest }),
    ...(options.category !== undefined && { category: Object.freeze({ ...options.category }) }),
    lockedDigest: () => locked,
    load() {
      if (!pending) {
        pending = (async () => {
          const raw = unwrapDefaultExport(await options.loadBundle());
          const pkg = parsePluginPackage(typeof raw === 'string' ? raw : JSON.stringify(raw));
          if (pkg.manifest.id !== options.id) {
            throw new Error(
              `出厂沙箱模块包 ID 不匹配：预期 ${options.id}，实际 ${pkg.manifest.id}`,
            );
          }
          const digest = await sha256HexBytes(textEncoder.encode(canonicalPluginJson(pkg)));
          if (locked !== undefined && locked !== digest) {
            throw new Error(`出厂沙箱模块 ${options.id} 内容摘要校验失败`);
          }
          locked = digest;
          return Object.freeze({
            format: 'plugin-v2' as const,
            id: pkg.manifest.id,
            version: pkg.manifest.version,
            digest,
            pluginPackage: pkg,
          });
        })().catch((error) => {
          pending = undefined;
          throw error;
        });
      }
      return pending;
    },
  });
}

export interface CreateKernelDistroLoaderOptions {
  readonly id: string;
  readonly origin?: ModuleOrigin;
  readonly expectedDigest?: string;
  readonly loadPackage: () => Promise<SandboxedModulePackage>;
}

/**
 * Creates a lazy `@tano.page/kernel` sandbox package loader for a factory sandboxed distribution
 * module (such as `agent.chat`). Computes and locks the SHA-256 digest of canonical package bytes.
 */
export function createKernelDistroSandboxLoader(
  options: CreateKernelDistroLoaderOptions,
): DistroSandboxPackageLoader {
  if (options.expectedDigest !== undefined && !isValidDistroDigest(options.expectedDigest)) {
    throw new Error(`Invalid expectedDigest for distro module ${options.id}`);
  }
  let locked: string | undefined = options.expectedDigest;
  let pending: Promise<LoadedDistroSandboxPackage> | undefined;

  return Object.freeze({
    format: 'kernel-sandbox' as const,
    ...(options.expectedDigest !== undefined && { expectedDigest: options.expectedDigest }),
    lockedDigest: () => locked,
    load() {
      if (!pending) {
        pending = (async () => {
          const raw = await options.loadPackage();
          const pkg = parseSandboxPackage(raw, options.origin ?? 'factory');
          if (pkg.manifest.id !== options.id) {
            throw new Error(
              `出厂沙箱模块包 ID 不匹配：预期 ${options.id}，实际 ${pkg.manifest.id}`,
            );
          }
          const digest = await sha256HexBytes(packageBytes(pkg));
          if (locked !== undefined && locked !== digest) {
            throw new Error(`出厂沙箱模块 ${options.id} 内容摘要校验失败`);
          }
          locked = digest;
          return Object.freeze({
            format: 'kernel-sandbox' as const,
            id: pkg.manifest.id,
            version: pkg.manifest.version,
            digest,
            kernelPackage: pkg,
          });
        })().catch((error) => {
          pending = undefined;
          throw error;
        });
      }
      return pending;
    },
  });
}
