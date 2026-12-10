// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { createWorkbenchContributionRegistry } from '../../shell/contributions';
import {
  applySettingsProposal,
  bindKernelModuleSettings,
  createSettingsRegistry,
  createSettingsService,
  executeSettingsAssistantTool,
  SETTINGS_EXTENSION_NAMESPACE,
  SETTINGS_SET_ACTION,
} from './index';

describe('P4 Extensions: kernel-module binding & assistant settings tools', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  it('binds sandbox kernel module settings into WorkbenchContributionRegistry with get/set/onDidChange', async () => {
    const contributions = createWorkbenchContributionRegistry();
    const handle = bindKernelModuleSettings(
      contributions,
      'sandbox.kpi',
      {
        fields: [
          {
            key: 'refresh-sec',
            label: '刷新间隔',
            type: 'number',
            min: 5,
            max: 300,
            default: 30,
            scope: 'device',
          },
          {
            key: 'shared-tag',
            label: '团队标签',
            type: 'string',
            default: 'kpi',
            scope: 'workspace',
          },
        ],
      },
      {
        moduleName: 'KPI 看板',
        isWorkspaceWritable: () => false,
      },
    );

    expect(handle).toBeDefined();
    expect(contributions.entries('settingSections')).toHaveLength(1);
    expect(contributions.entries('settingSections')[0]).toMatchObject({
      id: 'module.sandbox.kpi',
      group: 'modules',
      owner: { kind: 'kernel-module', id: 'sandbox.kpi', name: 'KPI 看板' },
    });
    expect(contributions.entries('settings').map((s) => s.key)).toEqual([
      'module.sandbox.kpi.refresh-sec',
      'module.sandbox.kpi.shared-tag',
    ]);

    const changed: string[][] = [];
    handle!.onDidChange((ev) => changed.push(ev.keys));

    expect(handle!.get('refresh-sec')).toBe(30);
    await handle!.set('refresh-sec', 60);
    expect(handle!.get('refresh-sec')).toBe(60);
    expect(changed).toEqual([['refresh-sec']]);

    // Workspace-scoped write rejected with settings_forbidden when not writable
    await expect(handle!.set('shared-tag', 'blocked')).rejects.toMatchObject({
      code: 'settings_forbidden',
    });

    // Undeclared key rejected
    await expect(handle!.set('unknown', true)).rejects.toThrow(/未声明/);

    handle!.dispose();
    expect(contributions.entries('settingSections')).toHaveLength(0);
    expect(contributions.entries('settings')).toHaveLength(0);
  });

  it('supports settings_search (redacting custom values) and settings_set (direct vs proposal approval)', async () => {
    let workspaceName = 'Demo';
    const registry = createSettingsRegistry();
    registry.registerBatch({
      sections: [
        { id: 'general.dev', group: 'general', label: '开发者' },
        { id: 'editor.save', group: 'editor', label: '保存' },
        { id: 'appearance.theme', group: 'appearance', label: '主题与材质' },
        { id: 'workspace.general', group: 'workspace', label: '基本设置' },
      ],
      settings: [
        {
          key: 'general.developerMode',
          type: 'boolean',
          scope: 'device',
          section: 'general.dev',
          label: '开发者模式',
          default: false,
        },
        {
          key: 'editor.autoSave',
          type: 'boolean',
          scope: 'user',
          section: 'editor.save',
          label: '自动保存',
          default: true,
        },
        {
          key: 'appearance.color',
          type: 'select',
          scope: 'user',
          workspaceOverridable: true,
          section: 'appearance.theme',
          label: '配色主题',
          default: 'builtin:tano',
          options: [
            { value: 'builtin:tano', label: '默认' },
            { value: 'builtin:slate', label: '石板灰' },
          ],
        },
        {
          key: 'appearance.presets',
          type: 'custom',
          scope: 'user',
          section: 'appearance.theme',
          label: '主题预设',
          default: { secretInternal: 123 },
        },
        {
          key: 'workspace.name',
          type: 'string',
          scope: 'workspace',
          section: 'workspace.general',
          label: '工作区名称',
          default: 'Demo',
          backing: {
            get: () => workspaceName,
            set: (val) => {
              workspaceName = String(val);
            },
          },
        },
      ],
    });

    const service = createSettingsService({
      registry,
      workspaceAccess: {
        getWorkspace: () => ({
          id: 'ws-1',
          name: 'Demo',
          path: '/demo',
          readOnly: false,
          canDelete: true,
          canManageSettings: true,
        }),
      },
    });

    // 1. settings_search returns matches and omits `value` for custom items
    const searchRes = await executeSettingsAssistantTool(
      service,
      'settings_search',
      { query: '主题' },
      { workspaceId: 'ws-1', runId: 'run-1' },
    );
    expect(searchRes.kind).toBe('result');
    const matches = (searchRes as { kind: 'result'; data: { matches: Record<string, unknown>[] } })
      .data.matches;
    const presetMatch = matches.find((m) => m.key === 'appearance.presets');
    const colorMatch = matches.find((m) => m.key === 'appearance.color');
    expect(presetMatch).toBeDefined();
    expect('value' in presetMatch!).toBe(false);
    expect(colorMatch?.value).toBe('builtin:tano');

    // 2. settings_set rejects general.developerMode and undeclared keys
    await expect(
      executeSettingsAssistantTool(
        service,
        'settings_set',
        { key: 'general.developerMode', value: true },
        { workspaceId: 'ws-1', runId: 'run-1' },
      ),
    ).rejects.toThrow(/general\.developerMode/);
    await expect(
      executeSettingsAssistantTool(
        service,
        'settings_set',
        { key: 'plugin.unknown.foo', value: 'bar' },
        { workspaceId: 'ws-1', runId: 'run-1' },
      ),
    ).rejects.toThrow(/未找到/);

    // 3. user scope executes directly
    const directRes = await executeSettingsAssistantTool(
      service,
      'settings_set',
      { key: 'editor.autoSave', value: false },
      { workspaceId: 'ws-1', runId: 'run-1' },
    );
    expect(directRes.kind).toBe('result');
    expect(service.get('editor.autoSave')).toBe(false);

    // 4. workspace and workspaceOverride return approval proposals and apply via applySettingsProposal
    const wsProposalRes = await executeSettingsAssistantTool(
      service,
      'settings_set',
      { key: 'workspace.name', value: 'Renamed' },
      { workspaceId: 'ws-1', runId: 'run-1' },
    );
    expect(wsProposalRes.kind).toBe('proposal');
    if (wsProposalRes.kind === 'proposal') {
      expect(wsProposalRes.proposal.extensionAction).toMatchObject({
        namespace: SETTINGS_EXTENSION_NAMESPACE,
        action: SETTINGS_SET_ACTION,
      });
      expect(service.get('workspace.name')).toBe('Demo'); // Not mutated before approval
      await applySettingsProposal(service, wsProposalRes.proposal.extensionAction!.payload);
      expect(service.get('workspace.name')).toBe('Renamed');
    }

    const overrideProposalRes = await executeSettingsAssistantTool(
      service,
      'settings_set',
      { key: 'appearance.color', value: 'builtin:slate', target: 'workspaceOverride' },
      { workspaceId: 'ws-1', runId: 'run-1' },
    );
    expect(overrideProposalRes.kind).toBe('proposal');
    if (overrideProposalRes.kind === 'proposal') {
      await applySettingsProposal(service, overrideProposalRes.proposal.extensionAction!.payload);
      expect(service.inspect('appearance.color').effectiveFrom).toBe('workspaceOverride');
      expect(service.get('appearance.color')).toBe('builtin:slate');
    }

    service.dispose();
  });
});
