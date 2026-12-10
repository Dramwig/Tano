// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { WorkspacePluginPolicy } from '../plugins/extensions';
import {
  WORKSPACE_MODULES_DIR,
  WORKSPACE_MODULE_POLICY_PATH,
  adaptLegacyPluginPolicyToModulePolicy,
  evaluateWorkspaceModuleAccess,
  isWorkspaceModuleTrusted,
  mergeWorkspaceModulePolicies,
  parseWorkspaceModulePath,
  parseWorkspaceModulePolicy,
  pruneStaleWorkspaceModuleTrust,
  serializeWorkspaceModulePolicy,
  workspaceModuleAssetPath,
  workspaceModuleDir,
  workspaceModulePackagePath,
  workspaceModuleTrustCompositeKey,
  type WorkspaceModulePolicy,
  type WorkspaceModuleTrustRecord,
} from './workspace-module-policy';

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

describe('workspace module directory and policy contracts', () => {
  it('builds and parses safe .tano/modules paths and rejects traversal', () => {
    expect(WORKSPACE_MODULES_DIR).toBe('.tano/modules');
    expect(WORKSPACE_MODULE_POLICY_PATH).toBe('.tano/modules/policy.tano.json');
    expect(workspaceModuleDir('team.kpi')).toBe('.tano/modules/team.kpi');
    expect(workspaceModulePackagePath('team.kpi')).toBe('.tano/modules/team.kpi/package.json');
    expect(workspaceModuleAssetPath('team.kpi', HASH_A)).toBe(`.tano/modules/team.kpi/assets/${HASH_A}`);

    expect(parseWorkspaceModulePath('.tano/modules/team.kpi/package.json')).toEqual({
      moduleId: 'team.kpi',
      kind: 'package',
    });
    expect(parseWorkspaceModulePath(`.tano/modules/team.kpi/assets/${HASH_A}`)).toEqual({
      moduleId: 'team.kpi',
      kind: 'asset',
      digest: HASH_A,
    });
    expect(parseWorkspaceModulePath('.tano/modules/../evil/package.json')).toBeNull();
    expect(parseWorkspaceModulePath('.tano/modules/team.kpi/assets/not-a-hash')).toBeNull();
    expect(() => workspaceModuleDir('../escape')).toThrow();
    expect(() => workspaceModuleAssetPath('team.kpi', 'bad-digest')).toThrow();
  });

  it('parses, validates, and serializes unified WorkspaceModulePolicy', () => {
    const policy: WorkspaceModulePolicy = {
      version: 1,
      personalCodeModules: 'read-only',
      modules: [
        {
          id: 'team.kpi',
          version: '1.2.0',
          name: 'KPI 看板',
          mode: 'recommended',
          sourceKind: 'workspace-package',
          executable: true,
          contentHash: HASH_A,
          settings: { interval: 60 },
          pathScopes: ['reports/'],
        },
      ],
    };
    const serialized = serializeWorkspaceModulePolicy(policy);
    expect(parseWorkspaceModulePolicy(serialized)).toEqual(policy);

    expect(() =>
      parseWorkspaceModulePolicy(
        JSON.stringify({
          version: 1,
          modules: [
            {
              id: 'team.kpi',
              version: '1.0.0',
              mode: 'optional',
              sourceKind: 'workspace-package',
              executable: true,
              settings: {},
            },
          ],
        }),
      ),
    ).toThrow(/内容摘要/);
  });

  it('adapts legacy .tano/plugins.tano.json and merges with primary policy without loss', () => {
    const legacy: WorkspacePluginPolicy = {
      version: 1,
      personalCodePlugins: 'block',
      plugins: [
        {
          manifest: {
            manifestVersion: 2,
            apiVersion: 1,
            id: 'excalidraw',
            name: 'Excalidraw',
            version: '1.0.0',
            description: 'Whiteboard',
            objectTypes: [],
            relationTypes: [],
            permissions: ['documents.read', 'ui'],
            networkOrigins: [],
            nativeCommands: [],
            commands: [],
            views: [{ id: 'board', label: 'Board', location: 'tab' }],
          },
          mode: 'recommended',
          integrity: HASH_A,
          settings: { grid: true },
          pathScopes: ['boards/'],
        },
        {
          manifest: {
            manifestVersion: 1,
            id: 'research',
            name: 'Research',
            version: '1.0.0',
            description: 'Papers',
            objectTypes: [],
            relationTypes: [],
          },
          mode: 'optional',
          settings: {},
        },
      ],
    };

    const adapted = adaptLegacyPluginPolicyToModulePolicy(legacy);
    expect(adapted.personalCodeModules).toBe('block');
    expect(adapted.modules).toHaveLength(2);
    expect(adapted.modules[0]).toMatchObject({
      id: 'excalidraw',
      sourceKind: 'legacy-plugin',
      executable: true,
      contentHash: HASH_A,
      pathScopes: ['boards/'],
    });
    expect(adapted.modules[1]).toMatchObject({
      id: 'research',
      sourceKind: 'legacy-plugin',
      executable: false,
    });

    const primary: WorkspaceModulePolicy = {
      version: 1,
      personalCodeModules: 'read-only',
      modules: [
        {
          id: 'excalidraw',
          version: '2.0.0',
          mode: 'required',
          sourceKind: 'workspace-package',
          executable: true,
          contentHash: HASH_B,
          settings: { grid: false },
        },
      ],
    };
    const merged = mergeWorkspaceModulePolicies(primary, legacy);
    expect(merged.personalCodeModules).toBe('read-only');
    expect(merged.modules.map((m) => `${m.id}@${m.version}`)).toEqual(['excalidraw@2.0.0', 'research@1.0.0']);
  });

  it('enforces (workspaceId, moduleId, contentHash) trust and invalidates on hash change', () => {
    const trustKey = { workspaceId: 'ws-1', moduleId: 'team.kpi', contentHash: HASH_A };
    expect(workspaceModuleTrustCompositeKey(trustKey)).toBe(`ws-1::team.kpi::${HASH_A}`);

    const records: WorkspaceModuleTrustRecord[] = [
      { ...trustKey, decision: 'approved', decidedAt: '2026-12-10T00:00:00Z' },
    ];
    expect(isWorkspaceModuleTrusted(records, trustKey)).toBe(true);
    // Collaborator sync updates contentHash -> trust immediately invalidated
    expect(isWorkspaceModuleTrusted(records, { ...trustKey, contentHash: HASH_B })).toBe(false);
    // Different workspace -> not trusted
    expect(isWorkspaceModuleTrusted(records, { ...trustKey, workspaceId: 'ws-2' })).toBe(false);

    const pruned = pruneStaleWorkspaceModuleTrust(records, 'ws-1', new Map([['team.kpi', HASH_B]]));
    expect(pruned).toEqual([]);
  });

  it('evaluates workspace trust, personal policy, disabled overrides, and pathScopes', () => {
    const policy: WorkspaceModulePolicy = {
      version: 1,
      personalCodeModules: 'read-only',
      modules: [
        {
          id: 'team.kpi',
          version: '1.0.0',
          mode: 'recommended',
          sourceKind: 'workspace-package',
          executable: true,
          contentHash: HASH_A,
          settings: {},
          pathScopes: ['reports/'],
        },
        {
          id: 'banned.mod',
          version: '1.0.0',
          mode: 'disabled',
          sourceKind: 'registry',
          executable: true,
          contentHash: HASH_A,
          settings: {},
        },
      ],
    };

    // Untrusted workspace module defaults to not executing and asks for approval
    const untrusted = evaluateWorkspaceModuleAccess({
      scope: 'workspace',
      moduleId: 'team.kpi',
      executable: true,
      contentHash: HASH_A,
      workspaceId: 'ws-1',
      policy,
      trustRecords: [],
    });
    expect(untrusted).toMatchObject({
      allowed: false,
      requiresApproval: true,
      forcedDomain: 'sandboxed',
      reason: 'untrusted-workspace-module',
    });

    const records: WorkspaceModuleTrustRecord[] = [
      { workspaceId: 'ws-1', moduleId: 'team.kpi', contentHash: HASH_A, decision: 'approved', decidedAt: '2026-12-10T00:00:00Z' },
    ];

    // Trusted workspace module within pathScope
    expect(
      evaluateWorkspaceModuleAccess({
        scope: 'workspace',
        moduleId: 'team.kpi',
        executable: true,
        contentHash: HASH_A,
        workspaceId: 'ws-1',
        policy,
        trustRecords: records,
        requestedPath: 'reports/q4.md',
      }),
    ).toMatchObject({ allowed: true, readOnly: false, reason: 'allowed' });

    // Trusted workspace module outside pathScope is blocked
    expect(
      evaluateWorkspaceModuleAccess({
        scope: 'workspace',
        moduleId: 'team.kpi',
        executable: true,
        contentHash: HASH_A,
        workspaceId: 'ws-1',
        policy,
        trustRecords: records,
        requestedPath: 'secrets/payroll.md',
      }),
    ).toMatchObject({ allowed: false, reason: 'path-out-of-scope' });

    // Personal code module inherits workspace personalCodeModules = 'read-only'
    expect(
      evaluateWorkspaceModuleAccess({
        scope: 'user',
        moduleId: 'personal.helper',
        executable: true,
        contentHash: HASH_A,
        workspaceId: 'ws-1',
        policy,
        trustRecords: [],
      }),
    ).toMatchObject({ allowed: true, readOnly: true, reason: 'read-only-personal-policy' });

    // Disabled rule overrides personal module
    expect(
      evaluateWorkspaceModuleAccess({
        scope: 'user',
        moduleId: 'banned.mod',
        executable: true,
        contentHash: HASH_A,
        workspaceId: 'ws-1',
        policy,
        trustRecords: [],
      }),
    ).toMatchObject({ allowed: false, reason: 'disabled-by-workspace' });
  });
});
