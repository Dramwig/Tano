// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { effectScope } from 'vue';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { createSettingsRegistry } from './registry';
import { createSettingsService } from './service';
import { canManageWorkspaceSettings } from './storage-workspace';
import type { SettingsPageContext } from '../../runtime';

describe('SettingsService', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  it('resolves layered precedence: default < user < workspaceOverride', async () => {
    let workspace: SettingsPageContext['workspace'] = {
      id: 'ws-1',
      name: 'Demo',
      path: '/demo',
      readOnly: false,
      canDelete: true,
      canManageSettings: true,
    };

    const registry = createSettingsRegistry();
    registry.registerBatch({
      sections: [{ id: 'appearance.theme', group: 'appearance', label: '主题与材质' }],
      settings: [
        {
          key: 'appearance.color',
          type: 'select',
          scope: 'user',
          section: 'appearance.theme',
          label: '配色主题',
          default: 'builtin:tano',
          workspaceOverridable: true,
          options: [
            { value: 'builtin:tano', label: '默认' },
            { value: 'builtin:slate', label: '石板灰' },
            { value: 'builtin:paper', label: '纸感' },
          ],
        },
      ],
    });

    const service = createSettingsService({
      registry,
      workspaceAccess: { getWorkspace: () => workspace },
    });

    expect(service.get('appearance.color')).toBe('builtin:tano');
    expect(service.inspect('appearance.color').effectiveFrom).toBe('default');

    await service.set('appearance.color', 'builtin:slate');
    expect(service.get('appearance.color')).toBe('builtin:slate');
    expect(service.inspect('appearance.color')).toMatchObject({
      default: 'builtin:tano',
      user: 'builtin:slate',
      effectiveFrom: 'user',
    });

    await service.set('appearance.color', 'builtin:paper', 'workspaceOverride');
    expect(service.get('appearance.color')).toBe('builtin:paper');
    expect(service.inspect('appearance.color')).toMatchObject({
      user: 'builtin:slate',
      workspaceOverride: 'builtin:paper',
      effectiveFrom: 'workspaceOverride',
    });

    // Switch to another workspace: falls back to user value
    workspace = { ...workspace, id: 'ws-2' };
    expect(service.get('appearance.color')).toBe('builtin:slate');
    expect(service.inspect('appearance.color').effectiveFrom).toBe('user');

    // Switch back and reset workspace override
    workspace = { ...workspace, id: 'ws-1' };
    await service.reset('appearance.color', 'workspaceOverride');
    expect(service.get('appearance.color')).toBe('builtin:slate');
    expect(service.inspect('appearance.color').workspaceOverride).toBeUndefined();

    service.dispose();
  });

  it('reads and writes legacyKey without altering existing storage format', async () => {
    window.localStorage.setItem('tano.preference.autoSave', 'false');
    window.localStorage.setItem('tano.preference.visualFontSize', '18');
    window.localStorage.setItem('tano.preference.toolbarMode', 'fixed');

    const registry = createSettingsRegistry();
    registry.registerBatch({
      sections: [{ id: 'editor.save', group: 'editor', label: '保存' }],
      settings: [
        {
          key: 'editor.autoSave',
          type: 'boolean',
          scope: 'user',
          section: 'editor.save',
          label: '自动保存',
          default: true,
          storage: { legacyKey: 'tano.preference.autoSave' },
        },
        {
          key: 'appearance.visualFontSize',
          type: 'number',
          scope: 'user',
          section: 'editor.save',
          label: '字号',
          default: 16,
          min: 12,
          max: 24,
          storage: { legacyKey: 'tano.preference.visualFontSize' },
        },
        {
          key: 'editor.toolbarMode',
          type: 'select',
          scope: 'user',
          section: 'editor.save',
          label: '工具栏',
          default: 'selection',
          options: [
            { value: 'selection', label: '选中显示' },
            { value: 'fixed', label: '固定顶部' },
          ],
          storage: { legacyKey: 'tano.preference.toolbarMode' },
        },
      ],
    });

    const service = createSettingsService({ registry });
    expect(service.get('editor.autoSave')).toBe(false);
    expect(service.get('appearance.visualFontSize')).toBe(18);
    expect(service.get('editor.toolbarMode')).toBe('fixed');

    await service.set('editor.autoSave', true);
    await service.set('appearance.visualFontSize', 20);
    expect(window.localStorage.getItem('tano.preference.autoSave')).toBe('true');
    expect(window.localStorage.getItem('tano.preference.visualFontSize')).toBe('20');

    service.dispose();
  });

  it('propagates cross-window storage events with remote-window source and updates refs', () => {
    const registry = createSettingsRegistry();
    registry.registerBatch({
      sections: [{ id: 'general.locale', group: 'general', label: '语言' }],
      settings: [
        {
          key: 'general.locale',
          type: 'select',
          scope: 'device',
          section: 'general.locale',
          label: '界面语言',
          default: 'zh-CN',
          options: [
            { value: 'zh-CN', label: '中文' },
            { value: 'en-US', label: 'English' },
          ],
          storage: { legacyKey: 'tano.preference.locale' },
        },
      ],
    });

    const service = createSettingsService({ registry });
    const localeRef = service.ref<string>('general.locale');
    const listener = vi.fn();
    service.onDidChange(listener);

    expect(localeRef.value).toBe('zh-CN');

    window.localStorage.setItem('tano.preference.locale', 'en-US');
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: 'tano.preference.locale',
        newValue: 'en-US',
        storageArea: window.localStorage,
      }),
    );

    expect(listener).toHaveBeenCalledWith({
      keys: ['general.locale'],
      source: 'remote-window',
    });
    expect(localeRef.value).toBe('en-US');

    service.dispose();
  });

  it('rejects workspace writes consistently across local and web modes via unified permission helper (S5)', async () => {
    let mode: SettingsPageContext['mode'] = 'local';
    let workspace: SettingsPageContext['workspace'] = {
      id: 'ws-ro',
      name: 'ReadOnly',
      path: '/ro',
      readOnly: true,
      canDelete: false,
      canManageSettings: true,
    };
    let storedName = 'Untitled';

    const registry = createSettingsRegistry();
    registry.registerBatch({
      sections: [{ id: 'workspace.general', group: 'workspace', label: '基本设置' }],
      settings: [
        {
          key: 'workspace.name',
          type: 'string',
          scope: 'workspace',
          section: 'workspace.general',
          label: '工作区名称',
          default: 'Untitled',
          backing: {
            get: () => storedName,
            set: (val) => {
              storedName = String(val);
            },
          },
        },
      ],
    });

    const service = createSettingsService({
      registry,
      workspaceAccess: {
        getWorkspace: () => workspace,
        getMode: () => mode,
      },
    });

    await expect(service.set('workspace.name', 'New')).rejects.toThrow(/read-only/i);

    workspace = { ...workspace, readOnly: false, canManageSettings: false };
    await expect(service.set('workspace.name', 'New')).rejects.toThrow(/insufficient permissions/i);

    // Web mode with undefined canManageSettings must reject consistently across helper and service
    mode = 'web';
    workspace = { ...workspace, readOnly: false, canManageSettings: undefined };
    expect(canManageWorkspaceSettings({ mode, workspace })).toBe(false);
    await expect(service.set('workspace.name', 'BlockedWeb')).rejects.toThrow(/insufficient permissions/i);

    // Local mode with undefined canManageSettings is writable
    mode = 'local';
    expect(canManageWorkspaceSettings({ mode, workspace })).toBe(true);
    await service.set('workspace.name', 'Allowed');
    expect(service.get('workspace.name')).toBe('Allowed');

    service.dispose();
  });

  it('unsubscribes service.ref() listener when its Vue effectScope is disposed (S6)', async () => {
    const registry = createSettingsRegistry();
    registry.registerBatch({
      sections: [{ id: 'editor.save', group: 'editor', label: '保存' }],
      settings: [
        {
          key: 'editor.autoSave',
          type: 'boolean',
          scope: 'user',
          section: 'editor.save',
          label: '自动保存',
          default: true,
        },
      ],
    });

    const service = createSettingsService({ registry });
    const scope = effectScope();
    const autoSaveRef = scope.run(() => service.ref<boolean>('editor.autoSave'))!;
    expect(autoSaveRef.value).toBe(true);

    await service.set('editor.autoSave', false);
    expect(autoSaveRef.value).toBe(false);

    // Disposing scope unsubscribes the ref listener cleanly
    scope.stop();
    await service.set('editor.autoSave', true);
    expect(autoSaveRef.value).toBe(false);

    service.dispose();
  });

  it('falls back to default when stored value is invalid and throws with key on invalid write', async () => {
    window.localStorage.setItem('tano.setting.appearance.visualFontSize', '999');
    window.localStorage.setItem('tano.setting.plugin.demo.color', 'not-hex');

    const registry = createSettingsRegistry();
    registry.registerBatch({
      sections: [{ id: 's', group: 'appearance', label: 'S' }],
      settings: [
        {
          key: 'appearance.visualFontSize',
          type: 'number',
          scope: 'user',
          section: 's',
          label: '字号',
          min: 12,
          max: 24,
          default: 16,
        },
        {
          key: 'plugin.demo.color',
          type: 'color',
          scope: 'user',
          section: 's',
          label: '颜色',
          default: '#333333',
        },
      ],
    });

    const service = createSettingsService({ registry });
    // Invalid stored values fall back silently to defaults
    expect(service.get('appearance.visualFontSize')).toBe(16);
    expect(service.inspect('appearance.visualFontSize').effectiveFrom).toBe('default');
    expect(service.get('plugin.demo.color')).toBe('#333333');

    // Invalid writes throw errors containing the setting key
    await expect(service.set('appearance.visualFontSize', 100)).rejects.toThrow(
      /appearance\.visualFontSize/,
    );
    await expect(service.set('plugin.demo.color', 'blue')).rejects.toThrow(
      /plugin\.demo\.color/,
    );

    service.dispose();
  });
});
