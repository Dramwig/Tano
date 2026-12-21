// SPDX-License-Identifier: Apache-2.0
/**
 * Public Workbench API version and Distro Manifest / Overlay contract types
 * (ADR 0003 D6, D7, D11 / W6).
 *
 * `WORKBENCH_API_VERSION` starts at `0.1.0` (experimental) and will freeze to
 * `1.0.0` only after validating a full cycle across Tano's own distros and
 * external templates.
 */

export const WORKBENCH_API_VERSION = '0.1.0' as const;
export const DISTRO_MANIFEST_VERSION = 1 as const;
export const DISTRO_OVERLAY_VERSION = 1 as const;

export type DistroPlatform = 'desktop' | 'web' | 'mobile';

export type DistroOverlayLayer = 'product' | 'dev' | 'user';

export interface DistroProductIdentity {
  readonly name: string;
  readonly shortName?: string;
  readonly icon?: string;
  readonly aboutUrl?: string;
  readonly updateChannel?: string;
  readonly defaultLocale?: string;
}

export interface DistroDefaultLayout {
  readonly sidebarVisible?: boolean;
  readonly sidebarWidth?: number;
  readonly topbarVisible?: boolean;
  readonly tabsEnabled?: boolean;
}

export interface DistroFeatureDeclaration {
  readonly enabled: boolean;
  readonly userConfigurable?: boolean;
  readonly note?: string;
}

export interface DistroNativeRequirements {
  /** True when the distribution only requires `tano-host` without `tano-native`. */
  readonly hostOnly?: boolean;
  /** Optional `tano-native` Cargo features required by this distribution. */
  readonly features?: readonly string[];
}

/** Declarative discovery metadata. Looking up a hint never executes module code. */
export interface DistroActivationHints {
  readonly schemes?: readonly string[];
  readonly extensions?: readonly string[];
  readonly commands?: readonly string[];
}

const hintPatterns = {
  schemes: /^[a-z][a-z0-9+.-]*$/,
  extensions: /^(?:\.[a-z0-9_+-]+)+$/,
  commands: /^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/,
};

/** Validate metadata before loading any plugin code. These hints confer no permissions. */
export function validateActivationHints(value: unknown, id: string): DistroActivationHints {
  const label = 'activationHints for ' + id;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
      Object.keys(value).some(key => !Object.hasOwn(hintPatterns, key))) {
    throw new Error('Invalid fields for ' + label);
  }
  const result: Partial<Record<keyof DistroActivationHints, readonly string[]>> = {};
  for (const key of Object.keys(hintPatterns) as (keyof DistroActivationHints)[]) {
    if (!Object.hasOwn(value, key)) continue;
    const items = (value as Record<string, unknown>)[key];
    if (!Array.isArray(items) || items.length > 50 || new Set(items).size !== items.length ||
        [...items].some(item => typeof item !== 'string' || item.length > 128 || !hintPatterns[key].test(item))) {
      throw new Error('Invalid or duplicate value in ' + label);
    }
    result[key] = Object.freeze([...items]);
  }
  return Object.freeze(result);
}

export interface DistroSuite {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly icon?: string;
  readonly modules: readonly string[];
  readonly platformModules?: Readonly<Partial<Record<DistroPlatform, readonly string[]>>>;
  readonly platforms?: readonly DistroPlatform[];
  readonly recommended?: boolean;
}

/** Portable user choices. A missing module key follows all selected suites. */
export interface CompositionSelection {
  readonly version: 1;
  readonly distroId: string;
  readonly suites: readonly string[];
  readonly modules: Readonly<Record<string, boolean>>;
  readonly home?: string;
  /** Optional active shell module ID (ADR 0007 S3.5). Suites and home resolution never branch on this. */
  readonly shellId?: string;
}

export interface DistroManifestMetadata {
  readonly suites?: readonly DistroSuite[];
  /** Recovery copies are protected. This does not grant runtime access. */
  readonly seedModules?: readonly string[];
  readonly product?: DistroProductIdentity;
  /** Required `@tano.page/workbench` API version range (e.g. `^0.1.0` or `0.1.0`). */
  readonly workbenchApi?: string;
  /** Default root view resource URI when no workspace is open (e.g. `view:home`). */
  readonly rootView?: string;
  readonly defaultLayout?: DistroDefaultLayout;
  readonly features?: Readonly<Record<string, DistroFeatureDeclaration>>;
  readonly native?: DistroNativeRequirements;
}

/**
 * Checks whether `current` (`major.minor.patch`) satisfies a simple `workbenchApi`
 * requirement (`"0.1.0"` exact or `"^0.1.0"` caret range; during `0.x`, caret
 * requires matching `0.minor` and `patch >= required`).
 */
export function isCompatibleWorkbenchApi(
  requiredRange: string,
  current: string = WORKBENCH_API_VERSION,
): boolean {
  const parse = (v: string) => {
    const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v.trim());
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] as const : null;
  };
  const cur = parse(current);
  if (!cur) return false;
  const trimmed = requiredRange.trim();
  const isCaret = trimmed.startsWith('^');
  const req = parse(isCaret ? trimmed.slice(1) : trimmed);
  if (!req) return false;
  if (!isCaret) {
    return cur[0] === req[0] && cur[1] === req[1] && cur[2] === req[2];
  }
  if (req[0] === 0) {
    return cur[0] === 0 && cur[1] === req[1] && cur[2] >= req[2];
  }
  return cur[0] === req[0] && (cur[1] > req[1] || (cur[1] === req[1] && cur[2] >= req[2]));
}
