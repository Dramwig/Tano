// SPDX-License-Identifier: Apache-2.0
import { validateManifest } from '../manifest.js';
import {
  SANDBOX_LIMITS,
  type SandboxAssetEntry,
  type SandboxUiBundle,
  type SandboxedModulePackage,
} from '../sandbox/index.js';
import type { ModuleOrigin } from '../types.js';

const VIEW_ID_RE = /^[a-zA-Z][a-zA-Z0-9._-]{0,63}$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const MIME_TYPE_RE = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i;

function parseUiBundle(value: unknown, label: string): SandboxUiBundle {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof (value as SandboxUiBundle).html !== 'string' ||
    typeof (value as SandboxUiBundle).css !== 'string' ||
    typeof (value as SandboxUiBundle).source !== 'string'
  ) {
    throw new Error(`Invalid sandbox ${label}`);
  }
  const bundle = value as SandboxUiBundle;
  return Object.freeze({ html: bundle.html, css: bundle.css, source: bundle.source });
}

function parseViews(value: unknown): Readonly<Record<string, SandboxUiBundle>> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid sandbox views map');
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0 || entries.length > SANDBOX_LIMITS.maxViews) {
    throw new Error(`Sandbox views must contain 1..${SANDBOX_LIMITS.maxViews} entries`);
  }
  const out: Record<string, SandboxUiBundle> = {};
  for (const [viewId, bundle] of entries) {
    if (!VIEW_ID_RE.test(viewId) || viewId === '__proto__' || viewId === 'constructor' || viewId === 'prototype') {
      throw new Error(`Invalid sandbox view id: ${viewId}`);
    }
    out[viewId] = parseUiBundle(bundle, `view "${viewId}"`);
  }
  return Object.freeze(out);
}

function validateAssetPath(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error('Invalid sandbox asset path');
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.length > 240 ||
    trimmed.startsWith('/') ||
    trimmed.endsWith('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('//') ||
    /[\u0000-\u001f]/.test(trimmed) ||
    trimmed === '.tano' ||
    trimmed.startsWith('.tano/')
  ) {
    throw new Error(`Invalid sandbox asset path: ${raw}`);
  }
  const segments = trimmed.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    throw new Error(`Invalid sandbox asset path: ${raw}`);
  }
  return trimmed;
}

function parseAssets(value: unknown): readonly SandboxAssetEntry[] {
  if (!Array.isArray(value)) throw new Error('Invalid sandbox assets manifest');
  if (value.length > SANDBOX_LIMITS.maxAssets) {
    throw new Error(`Sandbox assets exceed ${SANDBOX_LIMITS.maxAssets} entries`);
  }
  const seenPaths = new Set<string>();
  let totalBytes = 0;
  const out: SandboxAssetEntry[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('Invalid sandbox asset entry');
    }
    const candidate = item as SandboxAssetEntry;
    const assetPath = validateAssetPath(candidate.path);
    if (seenPaths.has(assetPath)) {
      throw new Error(`Duplicate sandbox asset path: ${assetPath}`);
    }
    seenPaths.add(assetPath);
    if (typeof candidate.digest !== 'string' || !SHA256_HEX_RE.test(candidate.digest)) {
      throw new Error(`Invalid SHA-256 digest for asset ${assetPath}`);
    }
    if (
      typeof candidate.bytes !== 'number' ||
      !Number.isInteger(candidate.bytes) ||
      candidate.bytes < 0 ||
      candidate.bytes > SANDBOX_LIMITS.maxAssetBytes
    ) {
      throw new Error(`Invalid byte size for asset ${assetPath}`);
    }
    totalBytes += candidate.bytes;
    if (totalBytes > SANDBOX_LIMITS.maxTotalAssetBytes) {
      throw new Error(`Total sandbox assets exceed ${SANDBOX_LIMITS.maxTotalAssetBytes} bytes`);
    }
    if (candidate.mimeType !== undefined) {
      if (
        typeof candidate.mimeType !== 'string' ||
        candidate.mimeType.length > 120 ||
        !MIME_TYPE_RE.test(candidate.mimeType)
      ) {
        throw new Error(`Invalid mimeType for asset ${assetPath}`);
      }
    }
    out.push(
      Object.freeze({
        path: assetPath,
        digest: candidate.digest,
        bytes: candidate.bytes,
        ...(candidate.mimeType !== undefined && { mimeType: candidate.mimeType }),
      }),
    );
  }
  return Object.freeze(out);
}

export function parseSandboxPackage(
  input: unknown,
  origin: ModuleOrigin | readonly ModuleOrigin[] = 'user',
): SandboxedModulePackage {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid sandbox module package');
  }
  const source = input as SandboxedModulePackage;
  const manifest = validateManifest(source.manifest);
  const allowedOrigins = Array.isArray(origin) ? origin : [origin];
  if (!allowedOrigins.includes(manifest.origin) || manifest.domain !== 'sandboxed') {
    throw new Error(
      `Sandbox packages require origin ${allowedOrigins.map((o) => `"${o}"`).join(' or ')} and domain "sandboxed"`,
    );
  }
  if (manifest.id.length > 120 || manifest.version.length > 80) {
    throw new Error('Module identity is too long');
  }
  for (const names of [manifest.requires?.map((requirement) => requirement.name), manifest.provides, manifest.surfaces]) {
    if (names && (names.length > 32 || names.some((name) => name.length > 120))) {
      throw new Error('Module declaration exceeds resource limits');
    }
  }
  if (typeof source.worker !== 'string') throw new Error('A sandbox module requires Worker source');
  const takesRoot = manifest.surfaces?.includes('root') ?? false;
  const hasConfiguredRequirement = manifest.requires?.some(({ config }) => config !== undefined) ?? false;
  if (takesRoot && source.ui === undefined) throw new Error('A root surface requires a UI bundle');
  if (!takesRoot && source.ui !== undefined && !hasConfiguredRequirement) {
    throw new Error('A UI bundle requires a surface or configured capability');
  }
  if (!takesRoot && source.views !== undefined && !hasConfiguredRequirement) {
    throw new Error('Multi-view UI bundles require a surface or configured capability');
  }
  const ui = source.ui !== undefined ? parseUiBundle(source.ui, 'UI bundle') : undefined;
  const views = source.views !== undefined ? parseViews(source.views) : undefined;
  const assets = source.assets !== undefined ? parseAssets(source.assets) : undefined;
  return Object.freeze({
    manifest,
    worker: source.worker,
    ...(ui && { ui }),
    ...(views && { views }),
    ...(assets && { assets }),
  });
}

export function packageBytes(pkg: SandboxedModulePackage) {
  return new TextEncoder().encode(JSON.stringify(pkg));
}

export async function packageHash(bytes: Uint8Array<ArrayBuffer>) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('');
}

export function checkPackageSize(bytes: number) {
  if (bytes > SANDBOX_LIMITS.sourceBytes) throw new Error(`Package exceeds ${SANDBOX_LIMITS.sourceBytes} bytes`);
}

function reviewText(pkg: SandboxedModulePackage | undefined): string[] {
  if (!pkg) return [];
  const { manifest, worker, ui, views, assets } = pkg;
  const text = ['[manifest]', JSON.stringify(manifest, null, 2), '[worker]', worker];
  if (ui) text.push('[ui.html]', ui.html, '[ui.css]', ui.css, '[ui.source]', ui.source);
  if (views) {
    for (const viewId of Object.keys(views).sort()) {
      const bundle = views[viewId]!;
      text.push(`[views.${viewId}.html]`, bundle.html, `[views.${viewId}.css]`, bundle.css, `[views.${viewId}.source]`, bundle.source);
    }
  }
  if (assets?.length) {
    text.push('[assets]');
    for (const asset of [...assets].sort((a, b) => a.path.localeCompare(b.path))) {
      text.push(`${asset.path} ${asset.digest} ${asset.bytes}${asset.mimeType ? ` ${asset.mimeType}` : ''}`);
    }
  }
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
    ...before.slice(Math.max(0, prefix - 3), prefix).map((line) => ' ' + line),
    ...before.slice(prefix, before.length - suffix).map((line) => '-' + line),
    ...after.slice(prefix, after.length - suffix).map((line) => '+' + line),
    ...after.slice(after.length - suffix, after.length - Math.max(0, suffix - 3)).map((line) => ' ' + line),
  ].join('\n');
}
