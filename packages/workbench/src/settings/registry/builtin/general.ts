// SPDX-License-Identifier: Apache-2.0
import { SlidersHorizontal } from 'lucide-vue-next';
import { uiLocaleOptions } from '../../../i18n/locale';
import { helpPreferenceKey } from '../../../help/help-guidance';
import { localePreferenceKey } from '../../../i18n/locale';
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
}

export function createGeneralSections(): SettingsSectionDefinition[] {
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
      id: 'general.window',
      group: 'general',
      page: 'general',
      label: '启动与窗口',
      order: 20,
      legacyPage: 'appearance',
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
