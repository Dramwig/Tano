// SPDX-License-Identifier: Apache-2.0
import type { EditorPreferences } from '@tano.page/protocol/editor-runtime';
import {
  glassMaterials,
  type AppearanceSelection,
  type AppearanceSnapshot,
} from '../../../appearance/appearance';
import {
  defaultSplitFontSettings,
  type SplitFontSettings,
  type VisualFontChoice,
} from '../../../appearance/editor-font';
import { glassWallpaper } from '../../../appearance/glass-wallpaper';
import { fixedColorMode, type ThemePreference } from '../../../appearance/theme';
import { useInterfaceFont } from '../../../appearance/use-interface-font';
import { useHelpPreferences } from '../../../help/help-guidance';
import { setUiLocale, uiLocale } from '../../../i18n/i18n';
import type { ToolbarMode } from '../../../shells/workbench/layout/toolbar-preference';
import type { ShortcutBindings } from '../../../shells/workbench/navigation/shortcuts';
import type { WorkspaceSettings, WorkspaceSettingsPatch } from '../../../shell/contracts/workspace-settings';
import { UNIFIED_PERSONAL_SPACE_ID } from '../navigation';
import type { BuiltinSettingsBindings } from './index';

export interface WorkbenchBuiltinSettingsSource {
  readonly native: boolean;
  readonly mobile: boolean;
  readonly isWebMode: boolean;
  readonly workspaceId: string | undefined;
  readonly workspaceSettings: WorkspaceSettings | undefined;
  readonly workspacePages: readonly { id: string; label: string }[];
  minimizeToTray: boolean;
  developerMode: boolean;
  theme: ThemePreference;
  readonly appearance: AppearanceSnapshot | undefined;
  selectAppearance(selection: AppearanceSelection): void;
  visualFontChoice: VisualFontChoice;
  customFontName: string;
  splitFontSettings: SplitFontSettings | undefined;
  visualFontSize: number;
  sourceFontSize: number;
  editorPreferences: EditorPreferences;
  defaultSource: boolean;
  revealMarkdown: boolean;
  autoSave: boolean;
  showPageTitle: boolean;
  showDocumentProperties: boolean;
  showDocumentDiscussion: boolean;
  showOutline: boolean;
  outlineOnLeft: boolean;
  toolbarMode: ToolbarMode;
  shortcuts: ShortcutBindings;
  patchWorkspaceSetting(workspaceId: string, patch: WorkspaceSettingsPatch): void;
}

/**
 * Single source of truth mapping reactive workbench preferences (or standalone panel props/emits)
 * to `BuiltinSettingsBindings`. Shared by `useWorkbenchSettings` and `SettingsPanel`'s isolated fallback.
 */
export function createWorkbenchBuiltinBindings(
  source: WorkbenchBuiltinSettingsSource,
): BuiltinSettingsBindings {
  const { preferences: helpPreferences, setEnabled: setHelpEnabled } = useHelpPreferences();
  const { preference: interfaceFontPref, update: updateInterfaceFont } = useInterfaceFont();

  const resolvedSplitFonts = () =>
    source.splitFontSettings ??
    defaultSplitFontSettings(source.visualFontChoice, source.customFontName);

  return {
    getLocale: () => uiLocale.value,
    setLocale: (locale) => {
      void setUiLocale(locale);
    },
    getUsageHints: () => helpPreferences.value.enabled,
    setUsageHints: (enabled) => setHelpEnabled(enabled),
    getMinimizeToTray: () => source.minimizeToTray,
    setMinimizeToTray: (enabled) => {
      source.minimizeToTray = enabled;
    },
    getDeveloperMode: () => source.developerMode,
    setDeveloperMode: (enabled) => {
      source.developerMode = enabled;
    },
    isNativeDesktop: () => source.native && !source.mobile,
    showDeveloperMode: () => !source.mobile,
    developerModeDescription: () =>
      source.native
        ? '开启后，可在插件中心访问开发者区（导入、工坊、调试与投稿），也可右键顶部标签栏空白处打开调试窗口。'
        : '开启后，可在插件中心访问开发者区（导入插件、工坊、开发监听、运行日志与投稿）。',
    getTheme: () => source.theme,
    setTheme: (value) => {
      source.theme = value;
    },
    getDisplayModeDescription: () => {
      const fixed = fixedColorMode(source.appearance?.color);
      return fixed === 'light'
        ? '当前配色主题仅支持浅色。'
        : fixed === 'dark'
          ? '当前配色主题仅支持深色。'
          : source.workspaceId === UNIFIED_PERSONAL_SPACE_ID
            ? '选择浅色、深色或跟随系统。'
            : '选择浅色、深色或跟随系统，偏好在工作区间共用。';
    },
    isFixedDisplayMode: () => !!fixedColorMode(source.appearance?.color),
    getAppearance: () => source.appearance,
    selectAppearance: (selection) => source.selectAppearance(selection),
    isFrostActive: () =>
      !!glassWallpaper() && glassMaterials.includes(source.appearance?.active.material ?? ''),
    getInterfaceFontChoice: () => interfaceFontPref.value.choice,
    setInterfaceFontChoice: (choice) => updateInterfaceFont({ choice }),
    getInterfaceFontCustomName: () => interfaceFontPref.value.customName,
    setInterfaceFontCustomName: (customName) => updateInterfaceFont({ customName }),
    getVisualFontChoice: () => source.visualFontChoice,
    setVisualFontChoice: (value) => {
      source.visualFontChoice = value;
    },
    getCustomFontName: () => source.customFontName,
    setCustomFontName: (value) => {
      source.customFontName = value;
    },
    getSplitFontSettings: () => resolvedSplitFonts(),
    setSplitFontSettings: (value) => {
      source.splitFontSettings = value;
    },
    isSplitFontsEnabled: () => resolvedSplitFonts().enabled,
    getVisualFontSize: () => source.visualFontSize,
    setVisualFontSize: (value) => {
      source.visualFontSize = value;
    },
    getSourceFontSize: () => source.sourceFontSize,
    setSourceFontSize: (value) => {
      source.sourceFontSize = value;
    },
    getEditorPreferences: () => source.editorPreferences,
    setEditorPreferences: (value) => {
      source.editorPreferences = value;
    },
    updateEditorPreferences: (patch) => {
      source.editorPreferences = { ...source.editorPreferences, ...patch };
    },
    getDefaultSource: () => source.defaultSource,
    setDefaultSource: (value) => {
      source.defaultSource = value;
    },
    getRevealMarkdown: () => source.revealMarkdown,
    setRevealMarkdown: (value) => {
      source.revealMarkdown = value;
    },
    getAutoSave: () => source.autoSave,
    setAutoSave: (value) => {
      source.autoSave = value;
    },
    getShowPageTitle: () => source.showPageTitle,
    setShowPageTitle: (value) => {
      source.showPageTitle = value;
    },
    getShowDocumentProperties: () => source.showDocumentProperties,
    setShowDocumentProperties: (value) => {
      source.showDocumentProperties = value;
    },
    getShowDocumentDiscussion: () => source.showDocumentDiscussion,
    setShowDocumentDiscussion: (value) => {
      source.showDocumentDiscussion = value;
    },
    getShowOutline: () => source.showOutline,
    setShowOutline: (value) => {
      source.showOutline = value;
    },
    getOutlineOnLeft: () => source.outlineOnLeft,
    setOutlineOnLeft: (value) => {
      source.outlineOnLeft = value;
    },
    getToolbarMode: () => source.toolbarMode,
    setToolbarMode: (value) => {
      source.toolbarMode = value;
    },
    getShortcuts: () => source.shortcuts,
    setShortcuts: (value) => {
      source.shortcuts = value;
    },
    isSshVisible: () => source.native && !source.mobile,
    hasWorkspace: () => !!source.workspaceId,
    isUnifiedSpace: () => source.workspaceId === UNIFIED_PERSONAL_SPACE_ID,
    getWorkspaceId: () => source.workspaceId,
    isWebMode: () => source.isWebMode,
    getWorkspaceSettings: () => source.workspaceSettings,
    patchWorkspaceSetting: (workspaceId, patch) => source.patchWorkspaceSetting(workspaceId, patch),
    getWorkspacePages: () => source.workspacePages,
  };
}
