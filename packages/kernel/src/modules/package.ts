// SPDX-License-Identifier: Apache-2.0
import { validateManifest } from '../manifest.js';
import { SANDBOX_LIMITS, type SandboxedModulePackage } from '../sandbox/index.js';

export function parseSandboxPackage(input: unknown, origin: 'user' | 'factory' = 'user'): SandboxedModulePackage {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid sandbox module package');
  const source = input as SandboxedModulePackage;
  const manifest = validateManifest(source.manifest);
  if (manifest.origin !== origin || manifest.domain !== 'sandboxed') {
    throw new Error(`Sandbox packages require origin "${origin}" and domain "sandboxed"`);
  }
  if (manifest.id.length > 120 || manifest.version.length > 80) throw new Error('Module identity is too long');
  for (const names of [manifest.requires?.map(requirement => requirement.name), manifest.provides, manifest.surfaces]) {
    if (names && (names.length > 32 || names.some(name => name.length > 120))) {
      throw new Error('Module declaration exceeds resource limits');
    }
  }
  if (typeof source.worker !== 'string') throw new Error('A sandbox module requires Worker source');
  const takesRoot = manifest.surfaces?.includes('root') ?? false;
  if (takesRoot && source.ui === undefined) throw new Error('A root surface requires a UI bundle');
  if (!takesRoot && source.ui !== undefined && !manifest.requires?.some(({ config }) => config !== undefined)) {
    throw new Error('A UI bundle requires a surface or configured capability');
  }
  let ui: SandboxedModulePackage['ui'];
  if (source.ui !== undefined) {
    if (!source.ui || typeof source.ui !== 'object' ||
      typeof source.ui.html !== 'string' || typeof source.ui.css !== 'string' || typeof source.ui.source !== 'string') {
      throw new Error('Invalid sandbox UI bundle');
    }
    ui = Object.freeze({ html: source.ui.html, css: source.ui.css, source: source.ui.source });
  }
  return Object.freeze({ manifest, worker: source.worker, ...(ui && { ui }) });
}

export function packageBytes(pkg: SandboxedModulePackage) {
  return new TextEncoder().encode(JSON.stringify(pkg));
}

export async function packageHash(bytes: Uint8Array<ArrayBuffer>) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
}

export function checkPackageSize(bytes: number) {
  if (bytes > SANDBOX_LIMITS.sourceBytes) throw new Error(`Package exceeds ${SANDBOX_LIMITS.sourceBytes} bytes`);
}

function reviewText(pkg: SandboxedModulePackage | undefined): string[] {
  if (!pkg) return [];
  const { manifest, worker, ui } = pkg;
  const text = ['[manifest]', JSON.stringify(manifest, null, 2), '[worker]', worker];
  if (ui) text.push('[ui.html]', ui.html, '[ui.css]', ui.css, '[ui.source]', ui.source);
  return text.join('\n').split(/\r?\n/);
}

export function packageDiff(previous: SandboxedModulePackage | undefined, next: SandboxedModulePackage): string {
  const before = reviewText(previous);
  const after = reviewText(next);
  let prefix = 0, suffix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
  while (prefix + suffix < before.length && prefix + suffix < after.length &&
    before[before.length - suffix - 1] === after[after.length - suffix - 1]) suffix++;
  return [
    `--- ${previous?.manifest.version ?? '(new module)'}`,
    `+++ ${next.manifest.version}`,
    ...before.slice(Math.max(0, prefix - 3), prefix).map(line => ' ' + line),
    ...before.slice(prefix, before.length - suffix).map(line => '-' + line),
    ...after.slice(prefix, after.length - suffix).map(line => '+' + line),
    ...after.slice(after.length - suffix, after.length - Math.max(0, suffix - 3)).map(line => ' ' + line),
  ].join('\n');
}
