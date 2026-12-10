// SPDX-License-Identifier: Apache-2.0
import {
  matchesPluginPathScopes,
  parsePluginPathScopes,
  parsePluginSettings,
  pluginRecord,
  pluginText,
  type PluginMode,
  type WorkspacePersonalPluginPolicy,
  type WorkspacePluginPolicy,
} from '../plugins/extensions';

export const WORKSPACE_MODULES_DIR = '.tano/modules';
export const WORKSPACE_MODULE_POLICY_PATH = '.tano/modules/policy.tano.json';
export const WORKSPACE_MODULE_POLICY_VERSION = 1 as const;
export const WORKSPACE_MODULE_POLICY_MAX_BYTES = 1 * 1024 * 1024;
export const WORKSPACE_MODULE_MAX_RULES = 100;
export const WORKSPACE_MODULE_MAX_HISTORY = 10;

export const WORKSPACE_MODULE_ID_PATTERN = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*$/;
export const WORKSPACE_MODULE_SHA256_PATTERN = /^[a-f0-9]{64}$/;

export type WorkspaceModuleMode = PluginMode;
export type WorkspacePersonalModulePolicy = WorkspacePersonalPluginPolicy;
export type WorkspaceModuleSourceKind = 'workspace-package' | 'registry' | 'legacy-plugin';

export interface WorkspaceModuleVersionRef {
  version: string;
  contentHash?: string;
  sourceUrl?: string;
  recordedAt: string;
}

export interface WorkspaceModuleRule {
  id: string;
  version: string;
  name?: string;
  description?: string;
  mode: WorkspaceModuleMode;
  sourceKind: WorkspaceModuleSourceKind;
  executable: boolean;
  /** Canonical SHA-256 of the module package; required for executable modules. */
  contentHash?: string;
  sourceUrl?: string;
  settings: Record<string, unknown>;
  /** Optional directory prefix allowlist restricting document/attachment access (each ends with '/'). */
  pathScopes?: string[];
  history?: WorkspaceModuleVersionRef[];
}

export interface WorkspaceModulePolicy {
  version: typeof WORKSPACE_MODULE_POLICY_VERSION;
  /** Team workspace policy controlling user-scoped executable modules accessing this workspace. */
  personalCodeModules?: WorkspacePersonalModulePolicy;
  modules: WorkspaceModuleRule[];
}

export interface WorkspaceModuleTrustKey {
  workspaceId: string;
  moduleId: string;
  contentHash: string;
}

export interface WorkspaceModuleTrustRecord extends WorkspaceModuleTrustKey {
  decision: 'approved' | 'denied';
  decidedAt: string;
  approvedCapabilities?: string[];
}

export interface WorkspaceModuleAccessInput {
  scope: 'workspace' | 'user';
  moduleId: string;
  executable: boolean;
  contentHash?: string;
  workspaceId: string;
  policy: WorkspaceModulePolicy | null;
  trustRecords: readonly WorkspaceModuleTrustRecord[];
  requestedPath?: string;
}

export type WorkspaceModuleAccessReason =
  | 'allowed'
  | 'disabled-by-workspace'
  | 'blocked-by-personal-policy'
  | 'read-only-personal-policy'
  | 'untrusted-workspace-module'
  | 'missing-content-hash'
  | 'path-out-of-scope';

export interface WorkspaceModuleAccessDecision {
  allowed: boolean;
  readOnly: boolean;
  requiresApproval: boolean;
  forcedDomain: 'sandboxed';
  reason: WorkspaceModuleAccessReason;
  effectivePathScopes?: readonly string[];
}

export function isValidWorkspaceModuleId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 80 &&
    WORKSPACE_MODULE_ID_PATTERN.test(value)
  );
}

export function isValidContentHash(value: unknown): value is string {
  return typeof value === 'string' && WORKSPACE_MODULE_SHA256_PATTERN.test(value);
}

export function workspaceModuleDir(moduleId: string): string {
  if (!isValidWorkspaceModuleId(moduleId)) throw new Error(`工作区模块 ID 无效：${String(moduleId)}`);
  return `${WORKSPACE_MODULES_DIR}/${moduleId}`;
}

export function workspaceModulePackagePath(moduleId: string): string {
  return `${workspaceModuleDir(moduleId)}/package.json`;
}

export function workspaceModuleAssetPath(moduleId: string, digest: string): string {
  if (!isValidContentHash(digest)) throw new Error(`工作区模块资产摘要无效：${String(digest)}`);
  return `${workspaceModuleDir(moduleId)}/assets/${digest}`;
}

export type ParsedWorkspaceModulePath =
  | { moduleId: string; kind: 'package' }
  | { moduleId: string; kind: 'asset'; digest: string };

export function parseWorkspaceModulePath(rawPath: string): ParsedWorkspaceModulePath | null {
  const normalized = rawPath.replaceAll('\\', '/').replace(/^\/+/, '');
  if (!normalized.startsWith(`${WORKSPACE_MODULES_DIR}/`)) return null;
  const rest = normalized.slice(`${WORKSPACE_MODULES_DIR}/`.length);
  const segments = rest.split('/');
  if (segments.length === 2 && segments[1] === 'package.json' && isValidWorkspaceModuleId(segments[0])) {
    return { moduleId: segments[0], kind: 'package' };
  }
  if (
    segments.length === 3 &&
    segments[1] === 'assets' &&
    isValidWorkspaceModuleId(segments[0]) &&
    isValidContentHash(segments[2])
  ) {
    return { moduleId: segments[0], kind: 'asset', digest: segments[2] };
  }
  return null;
}

function assertKeys(value: unknown, allowed: readonly string[], label: string): Record<string, unknown> {
  if (!pluginRecord(value) || Object.keys(value).some((key) => !allowed.includes(key))) {
    throw new Error(`${label}包含不支持的字段`);
  }
  return value;
}

function validateHttpsSourceUrl(value: unknown): string {
  if (!pluginText(value, 2048)) throw new Error('模块下载地址无效');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('模块下载地址格式无效');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw new Error('模块下载地址必须为 HTTPS 且不能包含凭据或锚点');
  }
  return value;
}

const VALID_MODES = new Set<WorkspaceModuleMode>(['required', 'recommended', 'optional', 'disabled']);
const VALID_PERSONAL_POLICIES = new Set<WorkspacePersonalModulePolicy>(['allow', 'read-only', 'block']);
const VALID_SOURCE_KINDS = new Set<WorkspaceModuleSourceKind>(['workspace-package', 'registry', 'legacy-plugin']);

export function parseWorkspaceModulePolicy(content: string): WorkspaceModulePolicy {
  const bytes = new TextEncoder().encode(content).length;
  if (bytes > WORKSPACE_MODULE_POLICY_MAX_BYTES) {
    throw new Error('工作区模块策略不能超过 1 MiB');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error('工作区模块策略不是有效的 JSON');
  }
  const root = assertKeys(parsed, ['version', 'personalCodeModules', 'modules'], '工作区模块策略');
  if (
    root.version !== WORKSPACE_MODULE_POLICY_VERSION ||
    !Array.isArray(root.modules) ||
    root.modules.length > WORKSPACE_MODULE_MAX_RULES
  ) {
    throw new Error('工作区模块策略版本或模块列表无效');
  }
  let personalCodeModules: WorkspacePersonalModulePolicy | undefined;
  if (root.personalCodeModules !== undefined) {
    if (!VALID_PERSONAL_POLICIES.has(root.personalCodeModules as WorkspacePersonalModulePolicy)) {
      throw new Error('个人代码模块访问策略无效');
    }
    personalCodeModules = root.personalCodeModules as WorkspacePersonalModulePolicy;
  }

  const seenIds = new Set<string>();
  const modules = root.modules.map((item: unknown): WorkspaceModuleRule => {
    const row = assertKeys(
      item,
      [
        'id',
        'version',
        'name',
        'description',
        'mode',
        'sourceKind',
        'executable',
        'contentHash',
        'sourceUrl',
        'settings',
        'pathScopes',
        'history',
      ],
      '工作区模块规则',
    );
    if (!isValidWorkspaceModuleId(row.id) || seenIds.has(row.id)) {
      throw new Error('工作区模块规则 ID 无效或重复');
    }
    seenIds.add(row.id);
    if (!pluginText(row.version, 64) || !row.version.trim()) {
      throw new Error(`工作区模块「${row.id}」版本无效`);
    }
    if (row.name !== undefined && !pluginText(row.name, 80)) {
      throw new Error(`工作区模块「${row.id}」名称无效`);
    }
    if (row.description !== undefined && (typeof row.description !== 'string' || row.description.length > 2000)) {
      throw new Error(`工作区模块「${row.id}」描述无效`);
    }
    if (!VALID_MODES.has(row.mode as WorkspaceModuleMode)) {
      throw new Error(`工作区模块「${row.id}」模式无效`);
    }
    if (!VALID_SOURCE_KINDS.has(row.sourceKind as WorkspaceModuleSourceKind)) {
      throw new Error(`工作区模块「${row.id}」来源类型无效`);
    }
    if (typeof row.executable !== 'boolean') {
      throw new Error(`工作区模块「${row.id}」executable 必须为布尔值`);
    }
    let contentHash: string | undefined;
    if (row.contentHash !== undefined) {
      if (!isValidContentHash(row.contentHash)) {
        throw new Error(`工作区模块「${row.id}」内容摘要无效`);
      }
      contentHash = row.contentHash;
    }
    if (row.executable && !contentHash) {
      throw new Error(`可执行工作区模块「${row.id}」必须锁定内容摘要`);
    }
    const sourceUrl = row.sourceUrl !== undefined ? validateHttpsSourceUrl(row.sourceUrl) : undefined;
    const settings = parsePluginSettings(row.settings ?? {});
    const pathScopes = row.pathScopes === undefined ? undefined : parsePluginPathScopes(row.pathScopes);

    let history: WorkspaceModuleVersionRef[] | undefined;
    if (row.history !== undefined) {
      if (!Array.isArray(row.history) || row.history.length > WORKSPACE_MODULE_MAX_HISTORY) {
        throw new Error(`工作区模块「${row.id}」最多保留 ${WORKSPACE_MODULE_MAX_HISTORY} 个历史版本`);
      }
      history = row.history.map((entry: unknown): WorkspaceModuleVersionRef => {
        const h = assertKeys(entry, ['version', 'contentHash', 'sourceUrl', 'recordedAt'], '工作区模块历史记录');
        if (!pluginText(h.version, 64) || !pluginText(h.recordedAt, 40) || !Number.isFinite(Date.parse(h.recordedAt))) {
          throw new Error(`工作区模块「${row.id}」历史版本或日期无效`);
        }
        if (h.contentHash !== undefined && !isValidContentHash(h.contentHash)) {
          throw new Error(`工作区模块「${row.id}」历史内容摘要无效`);
        }
        const historyUrl = h.sourceUrl !== undefined ? validateHttpsSourceUrl(h.sourceUrl) : undefined;
        return {
          version: h.version,
          recordedAt: h.recordedAt,
          ...(h.contentHash ? { contentHash: h.contentHash as string } : {}),
          ...(historyUrl ? { sourceUrl: historyUrl } : {}),
        };
      });
    }

    return {
      id: row.id,
      version: row.version,
      ...(row.name !== undefined ? { name: row.name as string } : {}),
      ...(row.description !== undefined ? { description: row.description as string } : {}),
      mode: row.mode as WorkspaceModuleMode,
      sourceKind: row.sourceKind as WorkspaceModuleSourceKind,
      executable: row.executable,
      ...(contentHash ? { contentHash } : {}),
      ...(sourceUrl ? { sourceUrl } : {}),
      settings,
      ...(pathScopes?.length ? { pathScopes } : {}),
      ...(history?.length ? { history } : {}),
    };
  });

  return {
    version: WORKSPACE_MODULE_POLICY_VERSION,
    ...(personalCodeModules ? { personalCodeModules } : {}),
    modules,
  };
}

export function serializeWorkspaceModulePolicy(policy: WorkspaceModulePolicy): string {
  const validated = parseWorkspaceModulePolicy(JSON.stringify(policy));
  return `${JSON.stringify(validated, null, 2)}\n`;
}

/**
 * Adapts a legacy `.tano/plugins.tano.json` policy into the unified `.tano/modules/policy.tano.json`
 * contract so existing workspaces migrate without losing rules, `pathScopes`, or team policies.
 */
export function adaptLegacyPluginPolicyToModulePolicy(legacy: WorkspacePluginPolicy): WorkspaceModulePolicy {
  const modules: WorkspaceModuleRule[] = legacy.plugins.map((rule) => {
    const executable = rule.manifest.manifestVersion === 2;
    const history: WorkspaceModuleVersionRef[] | undefined = rule.history?.map((entry) => ({
      version: entry.manifest.version,
      recordedAt: entry.recordedAt,
      ...(entry.integrity ? { contentHash: entry.integrity } : {}),
      ...(entry.sourceUrl ? { sourceUrl: entry.sourceUrl } : {}),
    }));
    return {
      id: rule.manifest.id,
      version: rule.manifest.version,
      name: rule.manifest.name,
      description: rule.manifest.description,
      mode: rule.mode,
      sourceKind: 'legacy-plugin',
      executable,
      ...(rule.integrity ? { contentHash: rule.integrity } : {}),
      ...(rule.sourceUrl ? { sourceUrl: rule.sourceUrl } : {}),
      settings: parsePluginSettings(rule.settings ?? {}),
      ...(rule.pathScopes?.length ? { pathScopes: [...rule.pathScopes] } : {}),
      ...(history?.length ? { history } : {}),
    };
  });
  return parseWorkspaceModulePolicy(
    JSON.stringify({
      version: WORKSPACE_MODULE_POLICY_VERSION,
      ...(legacy.personalCodePlugins ? { personalCodeModules: legacy.personalCodePlugins } : {}),
      modules,
    }),
  );
}

/**
 * Resolves coexistence between `.tano/modules/policy.tano.json` (primary) and legacy `.tano/plugins.tano.json`.
 * Primary rules win per module ID and for `personalCodeModules`; remaining legacy rules stay active until migrated.
 */
export function mergeWorkspaceModulePolicies(
  primary: WorkspaceModulePolicy | null,
  legacy: WorkspacePluginPolicy | null,
): WorkspaceModulePolicy {
  const adaptedLegacy = legacy ? adaptLegacyPluginPolicyToModulePolicy(legacy) : null;
  if (!primary && !adaptedLegacy) {
    return { version: WORKSPACE_MODULE_POLICY_VERSION, modules: [] };
  }
  if (!primary) return adaptedLegacy!;
  if (!adaptedLegacy) return primary;

  const primaryIds = new Set(primary.modules.map((rule) => rule.id));
  const mergedModules = [
    ...primary.modules,
    ...adaptedLegacy.modules.filter((rule) => !primaryIds.has(rule.id)),
  ];
  const personalCodeModules = primary.personalCodeModules ?? adaptedLegacy.personalCodeModules;
  return {
    version: WORKSPACE_MODULE_POLICY_VERSION,
    ...(personalCodeModules ? { personalCodeModules } : {}),
    modules: mergedModules,
  };
}

export function workspaceModuleTrustCompositeKey(key: WorkspaceModuleTrustKey): string {
  if (!pluginText(key.workspaceId, 128)) throw new Error('工作区 ID 无效');
  if (!isValidWorkspaceModuleId(key.moduleId)) throw new Error(`模块 ID 无效：${String(key.moduleId)}`);
  if (!isValidContentHash(key.contentHash)) throw new Error('模块内容摘要无效');
  return `${key.workspaceId}::${key.moduleId}::${key.contentHash}`;
}

export function isWorkspaceModuleTrusted(
  records: readonly WorkspaceModuleTrustRecord[],
  key: WorkspaceModuleTrustKey,
): boolean {
  if (!pluginText(key.workspaceId, 128) || !isValidWorkspaceModuleId(key.moduleId) || !isValidContentHash(key.contentHash)) {
    return false;
  }
  let matched: WorkspaceModuleTrustRecord | undefined;
  for (const record of records) {
    if (
      record.workspaceId === key.workspaceId &&
      record.moduleId === key.moduleId &&
      record.contentHash === key.contentHash
    ) {
      matched = record;
    }
  }
  return matched?.decision === 'approved';
}

export function pruneStaleWorkspaceModuleTrust(
  records: readonly WorkspaceModuleTrustRecord[],
  workspaceId: string,
  activeHashes: ReadonlyMap<string, string>,
): WorkspaceModuleTrustRecord[] {
  return records.filter((record) => {
    if (record.workspaceId !== workspaceId) return true;
    const expectedHash = activeHashes.get(record.moduleId);
    return expectedHash !== undefined && record.contentHash === expectedHash;
  });
}

export function evaluateWorkspaceModuleAccess(input: WorkspaceModuleAccessInput): WorkspaceModuleAccessDecision {
  const rule = input.policy?.modules.find((entry) => entry.id === input.moduleId);
  const effectivePathScopes = rule?.pathScopes;

  // Workspace policy disable overrides both workspace and personal modules.
  if (rule?.mode === 'disabled') {
    return {
      allowed: false,
      readOnly: false,
      requiresApproval: false,
      forcedDomain: 'sandboxed',
      reason: 'disabled-by-workspace',
      ...(effectivePathScopes ? { effectivePathScopes } : {}),
    };
  }

  let readOnly = false;
  let reason: WorkspaceModuleAccessReason = 'allowed';

  if (input.scope === 'workspace' && input.executable) {
    if (!isValidContentHash(input.contentHash)) {
      return {
        allowed: false,
        readOnly: false,
        requiresApproval: false,
        forcedDomain: 'sandboxed',
        reason: 'missing-content-hash',
        ...(effectivePathScopes ? { effectivePathScopes } : {}),
      };
    }
    const trusted = isWorkspaceModuleTrusted(input.trustRecords, {
      workspaceId: input.workspaceId,
      moduleId: input.moduleId,
      contentHash: input.contentHash,
    });
    if (!trusted) {
      return {
        allowed: false,
        readOnly: false,
        requiresApproval: true,
        forcedDomain: 'sandboxed',
        reason: 'untrusted-workspace-module',
        ...(effectivePathScopes ? { effectivePathScopes } : {}),
      };
    }
  } else if (input.scope === 'user' && input.executable) {
    const personalPolicy = input.policy?.personalCodeModules ?? 'allow';
    if (personalPolicy === 'block') {
      return {
        allowed: false,
        readOnly: false,
        requiresApproval: false,
        forcedDomain: 'sandboxed',
        reason: 'blocked-by-personal-policy',
        ...(effectivePathScopes ? { effectivePathScopes } : {}),
      };
    }
    if (personalPolicy === 'read-only') {
      readOnly = true;
      reason = 'read-only-personal-policy';
    }
  }

  if (input.requestedPath !== undefined && effectivePathScopes?.length) {
    if (!matchesPluginPathScopes(input.requestedPath, effectivePathScopes)) {
      return {
        allowed: false,
        readOnly,
        requiresApproval: false,
        forcedDomain: 'sandboxed',
        reason: 'path-out-of-scope',
        effectivePathScopes,
      };
    }
  }

  return {
    allowed: true,
    readOnly,
    requiresApproval: false,
    forcedDomain: 'sandboxed',
    reason,
    ...(effectivePathScopes ? { effectivePathScopes } : {}),
  };
}
