// SPDX-License-Identifier: Apache-2.0
import {
  DISTRO_MANIFEST_VERSION,
  distroEntryDomain,
  validateDistroManifest,
  type DistroManifest,
  type DistroModuleEntry,
} from './distro-manifest-schema';

export const DISTRO_OVERLAY_VERSION = 1 as const;

export type DistroOverlayLayer = 'product' | 'dev' | 'user';

const LAYER_RANK: Record<DistroOverlayLayer, number> = {
  product: 1,
  dev: 2,
  user: 3,
};

const PRODUCT_DEV_SET_WHITELIST = new Set<keyof DistroModuleEntry>([
  'name',
  'description',
  'enabledByDefault',
  'optional',
  'platforms',
  'localWorkspaceOnly',
  'feature',
  'order',
]);

const USER_SET_WHITELIST = new Set<keyof DistroModuleEntry>([
  'enabledByDefault',
  'feature',
]);

export type DistroOverlayOperation =
  | { readonly op: 'add'; readonly entry: DistroModuleEntry; readonly after?: string }
  | { readonly op: 'remove'; readonly id: string }
  | { readonly op: 'set'; readonly id: string; readonly patch: Partial<DistroModuleEntry> }
  | { readonly op: 'replace'; readonly id: string; readonly entry: DistroModuleEntry };

export interface DistroOverlay {
  readonly overlayVersion: typeof DISTRO_OVERLAY_VERSION;
  readonly id: string;
  readonly layer: DistroOverlayLayer;
  /** Target base distro ID or preceding overlay ID. */
  readonly extends: string;
  readonly name?: string;
  readonly version?: string;
  readonly operations: readonly DistroOverlayOperation[];
}

export interface DistroFieldProvenance {
  readonly layer: 'base' | DistroOverlayLayer;
  readonly overlayId: string;
}

export interface DistroModuleProvenance {
  readonly addedBy: DistroFieldProvenance;
  readonly fields: Readonly<Record<string, DistroFieldProvenance>>;
}

export interface DistroProvenance {
  readonly baseId: string;
  readonly layers: readonly { readonly id: string; readonly layer: 'base' | DistroOverlayLayer }[];
  readonly modules: Readonly<Record<string, DistroModuleProvenance>>;
}

export interface ComposeDistroOptions {
  /** Host-registered trusted module loader IDs (enforced on `add`/`replace` when provided). */
  readonly registeredLoaderIds?: Iterable<string>;
  /** Protected module IDs that overlays cannot remove or replace. */
  readonly protectedModuleIds?: Iterable<string>;
}

export interface ComposedDistro {
  readonly manifest: DistroManifest;
  readonly provenance: DistroProvenance;
}

// Preserve the field sources of composed manifests when the host adds profile preferences.
// The association is per manifest identity, never keyed by a shared distro ID.
const sources = new WeakMap<DistroManifest, DistroProvenance>();

function hasEmbeddedExecutableCode(entry: unknown): boolean {
  if (!entry || typeof entry !== 'object') return false;
  const record = entry as Record<string, unknown>;
  return 'worker' in record || 'code' in record || 'activate' in record;
}

function cloneEntry(entry: DistroModuleEntry): Record<string, unknown> {
  return {
    ...entry,
    ...(entry.platforms ? { platforms: [...entry.platforms] } : {}),
    ...(entry.requires ? { requires: [...entry.requires] } : {}),
    ...(entry.provides ? { provides: [...entry.provides] } : {}),
  };
}

/**
 * Pure, side-effect-free distro composition function (ADR 0003 D11 / W35-12).
 * Applies overlays in strict layer order (`base -> product -> dev -> user`),
 * enforces per-layer operation and field whitelists, validates the final manifest
 * and dependency graph atomically, and records field-level provenance.
 */
export function composeDistro(
  base: DistroManifest,
  overlays: readonly DistroOverlay[],
  options: ComposeDistroOptions = {},
): ComposedDistro {
  const validatedBase = validateDistroManifest(base);
  const shellIds = new Set(validatedBase.shell);
  const protectedIds = new Set<string>([...shellIds, ...(options.protectedModuleIds ?? [])]);
  const registeredLoaders = options.registeredLoaderIds
    ? new Set<string>(options.registeredLoaderIds)
    : undefined;

  let currentId = validatedBase.id;
  let currentName = validatedBase.name;
  let currentVersion = validatedBase.version;

  const moduleList: Array<Record<string, unknown>> = validatedBase.modules.map(cloneEntry);
  const moduleProvenance = new Map<
    string,
    { addedBy: DistroFieldProvenance; fields: Record<string, DistroFieldProvenance> }
  >();

  const inherited = sources.get(base);
  const baseSource: DistroFieldProvenance = Object.freeze({ layer: 'base', overlayId: validatedBase.id });
  for (const entry of validatedBase.modules) {
    const fields: Record<string, DistroFieldProvenance> = {};
    for (const key of Object.keys(entry)) {
      fields[key] = baseSource;
    }
    const prior = inherited?.modules[entry.id];
    moduleProvenance.set(entry.id, prior ? { addedBy: prior.addedBy, fields: { ...prior.fields } } : { addedBy: baseSource, fields });
  }

  const layers: Array<{ id: string; layer: 'base' | DistroOverlayLayer }> = [
    ...(inherited?.layers ?? [{ id: validatedBase.id, layer: 'base' as const }]),
  ];
  const validExtends = new Set<string>([validatedBase.id]);
  const lastLayer = layers[layers.length - 1].layer;
  let lastRank = lastLayer === 'base' ? 0 : LAYER_RANK[lastLayer];

  for (const overlay of overlays) {
    if (!overlay || typeof overlay !== 'object') {
      throw new Error('Invalid distro overlay: expected an object');
    }
    if (overlay.overlayVersion !== DISTRO_OVERLAY_VERSION) {
      throw new Error(
        `Unsupported distro overlayVersion in overlay "${String(overlay.id)}": ${String(overlay.overlayVersion)}`,
      );
    }
    if (typeof overlay.id !== 'string' || !overlay.id.trim()) {
      throw new Error('Invalid distro overlay: missing id');
    }
    if (!Object.hasOwn(LAYER_RANK, overlay.layer)) {
      throw new Error(
        `Disallowed distro overlay layer "${String(overlay.layer)}" in overlay "${overlay.id}" (allowed: product, dev, user)`,
      );
    }
    const rank = LAYER_RANK[overlay.layer];
    if (rank < lastRank) {
      throw new Error(
        `Out-of-order distro overlay "${overlay.id}" (layer "${overlay.layer}" cannot follow a higher-precedence layer)`,
      );
    }
    lastRank = rank;

    if (!validExtends.has(overlay.extends)) {
      throw new Error(
        `Distro overlay "${overlay.id}" extends unknown target "${overlay.extends}" (expected one of: ${[...validExtends].join(', ')})`,
      );
    }
    if (!Array.isArray(overlay.operations)) {
      throw new Error(`Distro overlay "${overlay.id}" must declare an operations array`);
    }

    if (overlay.layer === 'product') {
      currentId = overlay.id;
      if (overlay.name !== undefined) currentName = overlay.name;
      if (overlay.version !== undefined) currentVersion = overlay.version;
    }

    const source: DistroFieldProvenance = Object.freeze({ layer: overlay.layer, overlayId: overlay.id });
    const removedInOverlay = new Set<string>();

    for (const op of overlay.operations) {
      if (op.op === 'add') {
        if (overlay.layer === 'user') {
          throw new Error(
            `Overlay "${overlay.id}" (layer "user") is not permitted to add module "${op.entry?.id}"`,
          );
        }
        if (!op.entry || typeof op.entry !== 'object' || typeof op.entry.id !== 'string') {
          throw new Error(`Overlay "${overlay.id}" add operation requires a valid module entry`);
        }
        if (hasEmbeddedExecutableCode(op.entry)) {
          throw new Error(
            `Overlay "${overlay.id}" cannot embed executable code in module "${op.entry.id}"`,
          );
        }
        if (shellIds.has(op.entry.id)) {
          throw new Error(
            `Overlay "${overlay.id}" cannot add shell module "${op.entry.id}"`,
          );
        }
        if (removedInOverlay.has(op.entry.id)) {
          throw new Error(
            `Overlay "${overlay.id}" cannot remove and re-add module "${op.entry.id}" to bypass replacement rules`,
          );
        }
        if (moduleList.some((item) => item.id === op.entry.id)) {
          throw new Error(
            `Overlay "${overlay.id}" cannot add duplicate module "${op.entry.id}"`,
          );
        }
        if (
          registeredLoaders &&
          distroEntryDomain(op.entry) === 'trusted' &&
          !registeredLoaders.has(op.entry.id)
        ) {
          throw new Error(
            `Overlay "${overlay.id}" references unregistered trusted module loader "${op.entry.id}"`,
          );
        }
        const cloned = cloneEntry(op.entry);
        if (op.after !== undefined) {
          const idx = moduleList.findIndex((item) => item.id === op.after);
          if (idx < 0) {
            throw new Error(
              `Overlay "${overlay.id}" add "${op.entry.id}" references unknown after target "${op.after}"`,
            );
          }
          moduleList.splice(idx + 1, 0, cloned);
        } else {
          moduleList.push(cloned);
        }
        const fields: Record<string, DistroFieldProvenance> = {};
        for (const key of Object.keys(op.entry)) {
          fields[key] = source;
        }
        moduleProvenance.set(op.entry.id, { addedBy: source, fields });
        continue;
      }

      if (op.op === 'remove') {
        if (overlay.layer === 'user') {
          throw new Error(
            `Overlay "${overlay.id}" (layer "user") is not permitted to remove module "${op.id}"`,
          );
        }
        if (protectedIds.has(op.id)) {
          throw new Error(
            `Overlay "${overlay.id}" cannot remove protected or shell module "${op.id}"`,
          );
        }
        const idx = moduleList.findIndex((item) => item.id === op.id);
        if (idx < 0) {
          throw new Error(
            `Overlay "${overlay.id}" cannot remove unknown module "${op.id}"`,
          );
        }
        moduleList.splice(idx, 1);
        moduleProvenance.delete(op.id);
        removedInOverlay.add(op.id);
        continue;
      }

      if (op.op === 'set') {
        const idx = moduleList.findIndex((item) => item.id === op.id);
        if (idx < 0) {
          throw new Error(
            `Overlay "${overlay.id}" cannot set fields on unknown module "${op.id}"`,
          );
        }
        if (!op.patch || typeof op.patch !== 'object' || Array.isArray(op.patch)) {
          throw new Error(
            `Overlay "${overlay.id}" set on module "${op.id}" requires a patch object`,
          );
        }
        const whitelist =
          overlay.layer === 'user' ? USER_SET_WHITELIST : PRODUCT_DEV_SET_WHITELIST;
        const target = moduleList[idx];
        const prov = moduleProvenance.get(op.id)!;
        for (const [key, value] of Object.entries(op.patch)) {
          if (!whitelist.has(key as keyof DistroModuleEntry)) {
            throw new Error(
              `Overlay "${overlay.id}" (layer "${overlay.layer}") is not permitted to modify field "${key}" on module "${op.id}"`,
            );
          }
          target[key] = Array.isArray(value) ? [...value] : value;
          prov.fields[key] = source;
        }
        continue;
      }

      if (op.op === 'replace') {
        if (overlay.layer !== 'product') {
          throw new Error(
            `Overlay "${overlay.id}" (layer "${overlay.layer}") is not permitted to replace module "${op.id}" (only product layer may replace)`,
          );
        }
        if (protectedIds.has(op.id)) {
          throw new Error(
            `Overlay "${overlay.id}" cannot replace protected or shell module "${op.id}"`,
          );
        }
        const idx = moduleList.findIndex((item) => item.id === op.id);
        if (idx < 0) {
          throw new Error(
            `Overlay "${overlay.id}" cannot replace unknown module "${op.id}"`,
          );
        }
        if (!op.entry || op.entry.id !== op.id) {
          throw new Error(
            `Overlay "${overlay.id}" replace entry id must match "${op.id}"`,
          );
        }
        if (hasEmbeddedExecutableCode(op.entry)) {
          throw new Error(
            `Overlay "${overlay.id}" cannot embed executable code when replacing module "${op.id}"`,
          );
        }
        const existing = moduleList[idx] as unknown as DistroModuleEntry;
        const existingDomain = distroEntryDomain(existing);
        const nextDomain = distroEntryDomain(op.entry);
        if (existingDomain === 'sandboxed' && nextDomain === 'trusted') {
          throw new Error(
            `Overlay "${overlay.id}" cannot elevate module "${op.id}" from sandboxed to trusted`,
          );
        }
        if (
          registeredLoaders &&
          nextDomain === 'trusted' &&
          !registeredLoaders.has(op.entry.id)
        ) {
          throw new Error(
            `Overlay "${overlay.id}" replace references unregistered trusted module loader "${op.entry.id}"`,
          );
        }
        moduleList[idx] = cloneEntry(op.entry);
        const fields: Record<string, DistroFieldProvenance> = {};
        for (const key of Object.keys(op.entry)) {
          fields[key] = source;
        }
        moduleProvenance.set(op.id, { addedBy: source, fields });
        continue;
      }

      throw new Error(`Overlay "${overlay.id}" contains unknown operation`);
    }

    layers.push({ id: overlay.id, layer: overlay.layer });
    validExtends.add(overlay.id);
  }

  const finalManifest = validateDistroManifest({
    ...validatedBase,
    manifestVersion: DISTRO_MANIFEST_VERSION,
    id: currentId,
    name: currentName,
    version: currentVersion,
    shell: [...validatedBase.shell],
    modules: moduleList as unknown as readonly DistroModuleEntry[],
  });

  const frozenModules: Record<string, DistroModuleProvenance> = {};
  for (const [id, prov] of moduleProvenance) {
    frozenModules[id] = Object.freeze({
      addedBy: Object.freeze({ ...prov.addedBy }),
      fields: Object.freeze({ ...prov.fields }),
    });
  }

  const provenance = Object.freeze({
    baseId: inherited?.baseId ?? validatedBase.id,
    layers: Object.freeze(layers.map((item) => Object.freeze({ ...item }))),
    modules: Object.freeze(frozenModules),
  });
  sources.set(finalManifest, provenance);
  return Object.freeze({ manifest: finalManifest, provenance });
}
