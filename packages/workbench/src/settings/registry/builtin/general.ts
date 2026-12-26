// SPDX-License-Identifier: Apache-2.0
import { SlidersHorizontal } from 'lucide-vue-next';
import { uiLocaleOptions } from '../../../i18n/locale';
import { helpPreferenceKey } from '../../../help/help-guidance';
import { localePreferenceKey } from '../../../i18n/locale';
import {
  defaultWorkspaceSettings,
  type WorkspaceSettingKey,
  type WorkspaceSettings,
  type WorkspaceSettingsPatch,
} from '../../../shell/contracts/workspace-settings';
import type { SettingsSectionDefinition, TrustedSettingDefinition } from '../types';

export interface GeneralSettingsBindings {
  getLocale(): string;
  setLocale(locale: string): void;
  getUsageHints(): boolean;
  setUsageHints(enabled: boolean): void;
  getMinimizeToTray(): boolean;
  setMinimizeToTray(enabled: boolean): void;
  getDeveloperMode(): boolean;
  setDeveloperMode(enabled: boolean): void;
  isNativeDesktop(): boolean;
  showDeveloperMode(): boolean;
  developerModeDescription(): string;
  isUnifiedSpace?(): boolean;
  getWorkspaceId?(): string | undefined;
  getWorkspaceSettings?(): WorkspaceSettings | undefined;
  patchWorkspaceSetting?(workspaceId: string, patch: WorkspaceSettingsPatch): void;
  getWorkspacePages?(): readonly { id: string; label: string }[];
}

export function createGeneralSections(
  bindings?: Pick<GeneralSettingsBindings, 'isUnifiedSpace'>,
): SettingsSectionDefinition[] {
  const isUnified = () => Boolean(bindings?.isUnifiedSpace?.());
  return [
    {
      id: 'general.locale',
      group: 'general',
      page: 'general',
      label: '语言与地区',
      icon: SlidersHorizontal,
      order: 10,
      legacyPage: 'appearance',
    },
    {
      id: 'general.storage',
      group: 'general',
      page: 'general',
      label: '目录与存储',
      keywords: 'folder mount directory storage export git reveal 文件夹 目录 挂载 存储 导出',
      order: 15,
      legacyPage: 'workspace',
      isVisible: isUnified,
    },
    {
      id: 'general.window',
      group: 'general',
      page: 'general',
      label: '启动与窗口',
      order: 20,
      legacyPage: 'appearance',
    },
    {
      id: 'general.files',
      group: 'general',
      page: 'general',
      label: '文件与目录',
      order: 25,
      legacyPage: 'workspace',
      isVisible: isUnified,
    },
    {
      id: 'general.sidebar',
      group: 'general',
      page: 'general',
      label: '侧栏导航',
      order: 28,
      legacyPage: 'workspace',
      isVisible: isUnified,
    },
    {
      id: 'general.hints',
      group: 'general',
      page: 'general',
      label: '使用提示',
      order: 30,
      legacyPage: 'appearance',
    },
    {
      id: 'general.developer',
      group: 'general',
      page: 'general',
      label: '开发者',
      order: 40,
      legacyPage: 'about',
    },
  ];
}

export function createGeneralSettings(
  bindings: GeneralSettingsBindings,
): TrustedSettingDefinition[] {
  const isUnified = () => Boolean(bindings.isUnifiedSpace?.());

  function emitSpacePatch<K extends WorkspaceSettingKey>(
    key: K,
    value: WorkspaceSettings[K],
  ) {
    const id = bindings.getWorkspaceId?.();
    if (!id) return;
    const previous = (bindings.getWorkspaceSettings?.() ?? defaultWorkspaceSettings)[key];
    bindings.patchWorkspaceSetting?.(id, { key, value, previous } as WorkspaceSettingsPatch);
  }

  return [
    {
      key: 'general.locale',
      type: 'select',
      scope: 'device',
      section: 'general.locale',
      order: 10,
      label: '界面语言',
      description: '立即切换界面语言。',
      keywords: 'language English 中文 仅保存在当前设备',
      default: 'zh-CN',
      options: uiLocaleOptions.map((option) => ({ value: option.value, label: option.label })),
      storage: { legacyKey: localePreferenceKey },
      legacySearchId: 'appearance-language',
      legacyPage: 'appearance',
      backing: {
        get: () => bindings.getLocale(),
        set: (value) => bindings.setLocale(String(value)),
      },
    },
    {
      key: 'space.mountedFolders',
      type: 'custom',
      scope: 'device',
      section: 'general.storage',
      order: 10,
      label: '已挂载文件夹',
      description: '管理添加到空间的本地与远程目录，可单独在资源管理器打开、导出 ZIP、查看 Git 同步或移除挂载。',
      keywords: 'folder mount directory storage export ZIP reveal git unmount 文件夹 目录 挂载 存储 导出 移除',
      isVisible: isUnified,
    },
    {
      key: 'general.minimizeToTray',
      type: 'boolean',
      scope: 'device',
      section: 'general.window',
      order: 10,
      label: '关闭窗口时最小化到系统托盘',
      description: '点击主窗口关闭按钮时隐藏到系统托盘而非退出，可点击托盘图标恢复或右键退出。',
      keywords: 'tray minimize close window background 托盘 最小化 关闭 隐藏 后台',
      default: false,
      platforms: ['desktop'],
      storage: { legacyKey: 'tano.preference.minimizeToTray' },
      legacySearchId: 'appearance-minimize-to-tray',
      legacyPage: 'appearance',
      isVisible: () => bindings.isNativeDesktop(),
      backing: {
        get: () => bindings.getMinimizeToTray(),
        set: (value) => bindings.setMinimizeToTray(Boolean(value)),
      },
    },
    {
      key: 'space.homePageId',
      type: 'select',
      scope: 'user',
      section: 'general.window',
      order: 20,
      label: '默认打开页面',
      description: '首次打开或没有上次会话时进入此页面；已有会话会恢复上次打开的标签页。',
      keywords: 'home page default startup 默认打开页面 首页 启动',
      default: '',
      options: [{ value: '', label: '自动选择' }],
      getOptions: () => [
        { value: '', label: '自动选择' },
        ...(bindings.getWorkspacePages?.() ?? []).map((page) => ({
          value: page.id,
          label: page.label,
        })),
      ],
      isVisible: isUnified,
      backing: {
        get: () => bindings.getWorkspaceSettings?.()?.homePageId ?? '',
        set: (value) => emitSpacePatch('homePageId', String(value)),
      },
    },
    {
      key: 'space.folderHomeFileName',
      type: 'select',
      scope: 'user',
      section: 'general.files',
      order: 10,
      label: '文件夹首页',
      description: '点击文件夹名称打开直属首页，点击图标展开。首页文件在文件树中隐藏，不移动或修改文件。',
      keywords: 'README _index index folder home 文件夹首页',
      default: 'README.md',
      options: [
        { value: 'README.md', label: 'README.md' },
        { value: '_index.md', label: '_index.md' },
        { value: 'index.md', label: 'index.md' },
        { value: '', label: '关闭' },
      ],
      isVisible: isUnified,
      backing: {
        get: () => bindings.getWorkspaceSettings?.()?.folderHomeFileName ?? 'README.md',
        set: (value) =>
          emitSpacePatch(
            'folderHomeFileName',
            value as WorkspaceSettings['folderHomeFileName'],
          ),
      },
    },
    {
      key: 'space.showPlan',
      type: 'boolean',
      scope: 'user',
      section: 'general.sidebar',
      order: 10,
      label: '显示计划',
      description: '在侧栏显示计划与日历入口。',
      keywords: 'sidebar plan calendar 侧栏 计划 日历',
      default: true,
      isVisible: isUnified,
      backing: {
        get: () => bindings.getWorkspaceSettings?.()?.showPlan !== false,
        set: (value) => emitSpacePatch('showPlan', Boolean(value)),
      },
    },
    {
      key: 'space.showGraph',
      type: 'boolean',
      scope: 'user',
      section: 'general.sidebar',
      order: 20,
      label: '显示关系图谱',
      description: '在侧栏顶部显示关系图谱入口。',
      keywords: 'sidebar graph 侧栏 关系图谱',
      default: true,
      isVisible: isUnified,
      backing: {
        get: () => bindings.getWorkspaceSettings?.()?.showGraph !== false,
        set: (value) => emitSpacePatch('showGraph', Boolean(value)),
      },
    },
    {
      key: 'space.showPlugins',
      type: 'boolean',
      scope: 'user',
      section: 'general.sidebar',
      order: 30,
      label: '显示插件',
      description: '在侧栏显示已安装插件与插件管理入口。',
      keywords: 'sidebar plugins 侧栏 插件',
      default: true,
      isVisible: isUnified,
      backing: {
        get: () => bindings.getWorkspaceSettings?.()?.showPlugins !== false,
        set: (value) => emitSpacePatch('showPlugins', Boolean(value)),
      },
    },
    {
      key: 'general.usageHints',
      type: 'boolean',
      scope: 'device',
      section: 'general.hints',
      order: 10,
      label: '偶尔显示使用提示',
      description: '在你停下来时，在帮助按钮上方显示简短的用法提示。关闭后仍可手动查看帮助。',
      keywords: 'help tips hints',
      default: true,
      storage: { legacyKey: helpPreferenceKey },
      legacySearchId: 'appearance-help',
      legacyPage: 'appearance',
      backing: {
        get: () => bindings.getUsageHints(),
        set: (value) => bindings.setUsageHints(Boolean(value)),
      },
    },
    {
      key: 'general.developerMode',
      type: 'boolean',
      scope: 'device',
      section: 'general.developer',
      order: 10,
      label: '开发者模式',
      get description() {
        return bindings.developerModeDescription();
      },
      keywords: 'devtools debug inspect 调试',
      default: false,
      platforms: ['desktop', 'web'],
      storage: { legacyKey: 'tano.preference.developerMode' },
      legacySearchId: 'about-developer-mode',
      legacyPage: 'about',
      isVisible: () => bindings.showDeveloperMode(),
      backing: {
        get: () => bindings.getDeveloperMode(),
        set: (value) => bindings.setDeveloperMode(Boolean(value)),
      },
    },
  ];
}
