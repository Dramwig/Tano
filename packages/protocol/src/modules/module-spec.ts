// SPDX-License-Identifier: Apache-2.0
/**
 * Module Specification & Data Contract Format (ADR 0008 / ADR 0006 E7 & E8).
 *
 * Every regenerable module may ship a `spec/spec.json` bundle carrying:
 * - Goal statement and declared capability surface
 * - Versioned data contracts with storage-tier priority (workspace-files -> tano-objects -> private-cache)
 * - Shell-independent AUTP/capability acceptance cases (no layout paths or screen coordinates)
 * - Optional lineage metadata (local by default; never auto-uploaded)
 */

export const MODULE_SPEC_VERSION = 1 as const;

export type ModuleStorageTier = 'workspace-files' | 'tano-objects' | 'private-cache';
export type ModuleDataCompatibility = 'additive' | 'breaking-migration';

export interface ModuleDataMigration {
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly sandboxEntry?: string;
  readonly requiresApproval: true;
}

export interface ModuleDataContract {
  readonly id: string;
  readonly version: number;
  readonly storageTier: ModuleStorageTier;
  readonly paths?: readonly string[];
  readonly schema: Record<string, unknown>;
  readonly compatibility: ModuleDataCompatibility;
  readonly migration?: ModuleDataMigration;
  readonly privateCacheJustification?: string;
}

export interface ModuleAcceptanceStep {
  readonly kind: 'autp-action' | 'autp-assert' | 'capability-call' | 'restart-verify';
  readonly target: string;
  readonly op?: string;
  readonly input?: Record<string, unknown>;
  readonly expect?: Record<string, unknown>;
}

export interface ModuleAcceptanceCase {
  readonly id: string;
  readonly title: string;
  readonly targetRoot: string;
  readonly sideEffects: 'isolated-only';
  readonly steps: readonly ModuleAcceptanceStep[];
}

export interface ModuleSpecLineage {
  readonly parentDigest?: string;
  readonly generatedBy?: string;
}

export interface ModuleSpecManifest {
  readonly specVersion: typeof MODULE_SPEC_VERSION;
  readonly moduleId: string;
  readonly moduleVersion: string;
  readonly goal: string;
  readonly capabilitiesRequired: readonly string[];
  readonly capabilitiesProvided: readonly string[];
  readonly dataContracts: readonly ModuleDataContract[];
  readonly acceptanceCases: readonly ModuleAcceptanceCase[];
  readonly lineage?: ModuleSpecLineage;
}

export type ModuleSpecValidationResult =
  | { readonly ok: true; readonly spec: ModuleSpecManifest }
  | { readonly ok: false; readonly errors: readonly string[] };

const MODULE_ID_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const FORBIDDEN_SHELL_TARGET_RE = /(?:^|[./:\s])(shell\.workbench|sidebar|topbar|headerItems|tabBar|screenX|screenY|clientX|clientY|boundingBox)(?:$|[./:\s])/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string' && item.trim().length > 0);
}

export function validateModuleSpec(input: unknown): ModuleSpecValidationResult {
  const errors: string[] = [];
  if (!isRecord(input)) {
    return { ok: false, errors: ['spec must be a JSON object'] };
  }
  if (input.specVersion !== MODULE_SPEC_VERSION) {
    errors.push(`specVersion must be ${MODULE_SPEC_VERSION}`);
  }
  if (typeof input.moduleId !== 'string' || !MODULE_ID_RE.test(input.moduleId)) {
    errors.push('moduleId must be a valid module identifier');
  }
  if (typeof input.moduleVersion !== 'string' || !SEMVER_RE.test(input.moduleVersion)) {
    errors.push('moduleVersion must be a valid semantic version');
  }
  if (typeof input.goal !== 'string' || input.goal.trim().length < 8) {
    errors.push('goal must be a non-empty description (at least 8 characters)');
  }
  if (!isStringArray(input.capabilitiesRequired)) {
    errors.push('capabilitiesRequired must be an array of non-empty capability names');
  }
  if (!isStringArray(input.capabilitiesProvided)) {
    errors.push('capabilitiesProvided must be an array of non-empty capability names');
  }

  if (!Array.isArray(input.dataContracts)) {
    errors.push('dataContracts must be an array');
  } else {
    const seenContractIds = new Set<string>();
    input.dataContracts.forEach((raw, index) => {
      const prefix = `dataContracts[${index}]`;
      if (!isRecord(raw)) {
        errors.push(`${prefix} must be an object`);
        return;
      }
      if (typeof raw.id !== 'string' || !MODULE_ID_RE.test(raw.id)) {
        errors.push(`${prefix}.id must be a valid identifier`);
      } else if (seenContractIds.has(raw.id)) {
        errors.push(`${prefix}.id duplicates "${raw.id}"`);
      } else {
        seenContractIds.add(raw.id);
      }
      if (typeof raw.version !== 'number' || !Number.isInteger(raw.version) || raw.version < 1) {
        errors.push(`${prefix}.version must be a positive integer`);
      }
      if (raw.storageTier !== 'workspace-files' && raw.storageTier !== 'tano-objects' && raw.storageTier !== 'private-cache') {
        errors.push(`${prefix}.storageTier must be workspace-files, tano-objects, or private-cache`);
      }
      if (raw.storageTier === 'private-cache') {
        if (typeof raw.privateCacheJustification !== 'string' || raw.privateCacheJustification.trim().length < 8) {
          errors.push(`${prefix}.privateCacheJustification is required for private-cache storage (ADR 0006 E7.2)`);
        }
      }
      if (raw.paths !== undefined && !isStringArray(raw.paths)) {
        errors.push(`${prefix}.paths must be an array of non-empty path patterns`);
      }
      if (!isRecord(raw.schema)) {
        errors.push(`${prefix}.schema must be a JSON Schema object`);
      }
      if (raw.compatibility !== 'additive' && raw.compatibility !== 'breaking-migration') {
        errors.push(`${prefix}.compatibility must be additive or breaking-migration`);
      }
      if (raw.compatibility === 'breaking-migration') {
        if (!isRecord(raw.migration)) {
          errors.push(`${prefix}.migration is required when compatibility is breaking-migration (ADR 0006 E7.3)`);
        } else {
          if (raw.migration.requiresApproval !== true) {
            errors.push(`${prefix}.migration.requiresApproval must be true for breaking migrations`);
          }
          if (
            typeof raw.migration.fromVersion !== 'number' ||
            typeof raw.migration.toVersion !== 'number' ||
            raw.migration.toVersion <= raw.migration.fromVersion
          ) {
            errors.push(`${prefix}.migration must declare increasing fromVersion -> toVersion`);
          }
        }
      }
    });
  }

  if (!Array.isArray(input.acceptanceCases) || input.acceptanceCases.length === 0) {
    errors.push('acceptanceCases must include at least one shell-independent acceptance case');
  } else {
    const seenCaseIds = new Set<string>();
    input.acceptanceCases.forEach((raw, index) => {
      const prefix = `acceptanceCases[${index}]`;
      if (!isRecord(raw)) {
        errors.push(`${prefix} must be an object`);
        return;
      }
      if (typeof raw.id !== 'string' || !MODULE_ID_RE.test(raw.id)) {
        errors.push(`${prefix}.id must be a valid identifier`);
      } else if (seenCaseIds.has(raw.id)) {
        errors.push(`${prefix}.id duplicates "${raw.id}"`);
      } else {
        seenCaseIds.add(raw.id);
      }
      if (typeof raw.title !== 'string' || raw.title.trim().length === 0) {
        errors.push(`${prefix}.title must be non-empty`);
      }
      if (typeof raw.targetRoot !== 'string' || !raw.targetRoot.startsWith('module:')) {
        errors.push(`${prefix}.targetRoot must start with "module:" (ADR 0007 S6)`);
      } else if (FORBIDDEN_SHELL_TARGET_RE.test(raw.targetRoot)) {
        errors.push(`${prefix}.targetRoot must not reference shell layout identifiers`);
      }
      if (raw.sideEffects !== 'isolated-only') {
        errors.push(`${prefix}.sideEffects must be "isolated-only" (ADR 0006 E8.4)`);
      }
      if (!Array.isArray(raw.steps) || raw.steps.length === 0) {
        errors.push(`${prefix}.steps must contain at least one step`);
      } else {
        raw.steps.forEach((step, sIdx) => {
          const sPrefix = `${prefix}.steps[${sIdx}]`;
          if (!isRecord(step)) {
            errors.push(`${sPrefix} must be an object`);
            return;
          }
          if (
            step.kind !== 'autp-action' &&
            step.kind !== 'autp-assert' &&
            step.kind !== 'capability-call' &&
            step.kind !== 'restart-verify'
          ) {
            errors.push(`${sPrefix}.kind is invalid`);
          }
          if (typeof step.target !== 'string' || step.target.trim().length === 0) {
            errors.push(`${sPrefix}.target must be a non-empty string`);
          } else if (FORBIDDEN_SHELL_TARGET_RE.test(step.target)) {
            errors.push(`${sPrefix}.target must not depend on shell layout or coordinates (ADR 0006 E8.3)`);
          }
        });
      }
    });
  }

  if (input.lineage !== undefined) {
    if (!isRecord(input.lineage)) {
      errors.push('lineage must be an object when provided');
    } else {
      if (
        input.lineage.parentDigest !== undefined &&
        (typeof input.lineage.parentDigest !== 'string' || !/^[0-9a-f]{64}$/.test(input.lineage.parentDigest))
      ) {
        errors.push('lineage.parentDigest must be a 64-char lowercase hex SHA-256');
      }
      if (
        input.lineage.generatedBy !== undefined &&
        (typeof input.lineage.generatedBy !== 'string' || input.lineage.generatedBy.trim().length === 0)
      ) {
        errors.push('lineage.generatedBy must be a non-empty string');
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, spec: input as unknown as ModuleSpecManifest };
}
