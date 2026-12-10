// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  adaptLegacySettingsPage,
  createSettingsRegistry,
  mapLegacySettingsGroup,
  resetLegacyGroupWarningsForTests,
} from './registry';

describe('SettingsRegistry', () => {
  beforeEach(() => {
    resetLegacyGroupWarningsForTests();
  });

  it('registers sections and settings, validates uniqueness, and disposes cleanly', () => {
    const registry = createSettingsRegistry();
    const disposeSection = registry.registerSection({
      id: 'general.locale',
      group: 'general',
      label: '语言与地区',
      order: 10,
    });
    const disposeSetting = registry.registerSetting({
      key: 'general.locale',
      type: 'select',
      scope: 'device',
      section: 'general.locale',
      label: '界面语言',
      default: 'zh-CN',
      options: [
        { value: 'zh-CN', label: '简体中文' },
        { value: 'en-US', label: 'English' },
      ],
    });

    expect(registry.listSections()).toHaveLength(1);
    expect(registry.definitionsForSection('general.locale')).toHaveLength(1);
    expect(registry.getDefinition('general.locale')?.default).toBe('zh-CN');

    // Duplicate section / key rejected
    expect(() =>
      registry.registerSection({
        id: 'general.locale',
        group: 'general',
        label: '重复',
      }),
    ).toThrow(/Duplicate settings section/);

    expect(() =>
      registry.registerSetting({
        key: 'general.locale',
        type: 'boolean',
        scope: 'device',
        section: 'general.locale',
        label: '重复',
      }),
    ).toThrow(/Duplicate setting key/);

    // Missing section rejected
    expect(() =>
      registry.registerSetting({
        key: 'orphan.flag',
        type: 'boolean',
        scope: 'user',
        section: 'missing.section',
        label: '孤立项',
      }),
    ).toThrow(/unregistered section/);

    disposeSetting();
    expect(registry.getDefinition('general.locale')).toBeUndefined();
    disposeSection();
    expect(registry.getSection('general.locale')).toBeUndefined();
  });

  it('rolls back registerBatch atomically on failure', () => {
    const registry = createSettingsRegistry();
    expect(() =>
      registry.registerBatch({
        sections: [{ id: 's1', group: 'general', label: 'S1' }],
        settings: [
          {
            key: 's1.ok',
            type: 'boolean',
            scope: 'device',
            section: 's1',
            label: 'OK',
          },
          {
            key: 's1.bad',
            type: 'boolean',
            scope: 'device',
            section: 'nonexistent',
            label: 'Bad',
          },
        ],
      }),
    ).toThrow(/unregistered section/);

    expect(registry.listSections()).toHaveLength(0);
    expect(registry.listDefinitions()).toHaveLength(0);
  });

  it('maps legacy SettingsPage groups and warns once for unknown groups', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(mapLegacySettingsGroup('账号')).toBe('account');
      expect(mapLegacySettingsGroup('个人偏好')).toBe('general');
      expect(mapLegacySettingsGroup('工作区设置')).toBe('workspace');
      expect(mapLegacySettingsGroup('插件设置')).toBe('modules');
      expect(mapLegacySettingsGroup('帮助')).toBe('about');
      expect(mapLegacySettingsGroup('任意旧文案', 'account')).toBe('account');

      const adapted = adaptLegacySettingsPage({
        id: 'custom-legacy',
        label: '自定义',
        group: '未知分组',
        terms: 'custom',
        component: {},
      });
      expect(adapted.group).toBe('modules');
      expect(warn).toHaveBeenCalledTimes(1);

      // Same unknown group + pageId should not warn a second time
      adaptLegacySettingsPage({
        id: 'custom-legacy',
        label: '自定义',
        group: '未知分组',
        terms: 'custom',
        component: {},
      });
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('rejects non-custom workspace settings that do not declare a persistent backing adapter (S3)', () => {
    const registry = createSettingsRegistry();
    registry.registerSection({ id: 'workspace.general', group: 'workspace', label: '基本设置' });

    expect(() =>
      registry.registerSetting({
        key: 'workspace.ephemeral',
        type: 'string',
        scope: 'workspace',
        section: 'workspace.general',
        label: '临时设置',
      }),
    ).toThrow(/backing adapter/);

    expect(() =>
      registry.registerBatch({
        sections: [{ id: 'workspace.extra', group: 'workspace', label: '扩展' }],
        settings: [
          {
            key: 'workspace.extra.flag',
            type: 'boolean',
            scope: 'workspace',
            section: 'workspace.extra',
            label: '开关',
          },
        ],
      }),
    ).toThrow(/backing adapter/);

    // Custom workspace rows (e.g. export/delete buttons) and backed workspace settings are allowed
    expect(() =>
      registry.registerSetting({
        key: 'workspace.export',
        type: 'custom',
        scope: 'workspace',
        section: 'workspace.general',
        label: '导出',
      }),
    ).not.toThrow();
  });

  it('maps legacy plugin:<pluginId>:<viewId> settings page keys to plugin.<pluginId> in registry mode', async () => {
    const { mapSettingsPageId, resolveAvailableSettingsPageId } = await import('./navigation');
    expect(mapSettingsPageId('plugin:workbench-sample:preferences', true)).toBe('plugin.workbench-sample');
    expect(mapSettingsPageId('workbench-sample:preferences', true)).toBe('plugin.workbench-sample');
    expect(
      resolveAvailableSettingsPageId(
        'plugin:workbench-sample:preferences',
        ['general', 'appearance', 'plugin.workbench-sample'],
        true,
      ),
    ).toBe('plugin.workbench-sample');
  });
});
