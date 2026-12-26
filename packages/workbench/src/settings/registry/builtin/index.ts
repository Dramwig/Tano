// SPDX-License-Identifier: Apache-2.0
import type { SettingsSectionDefinition, TrustedSettingDefinition } from '../types';
import {
  createGeneralSections,
  createGeneralSettings,
  type GeneralSettingsBindings,
} from './general';
import {
  createAppearanceSections,
  createAppearanceSettings,
  type AppearanceSettingsBindings,
} from './appearance';
import {
  createEditorSections,
  createEditorSettings,
  type EditorSettingsBindings,
} from './editor';
import {
  createModulesAndWorkspaceSections,
  createModulesAndWorkspaceSettings,
  type ModulesAndWorkspaceBindings,
} from './modules-and-workspace';

export {
  createWorkbenchBuiltinBindings,
  type WorkbenchBuiltinSettingsSource,
} from './workbench-bindings';

export type BuiltinSettingsBindings = GeneralSettingsBindings &
  AppearanceSettingsBindings &
  EditorSettingsBindings &
  ModulesAndWorkspaceBindings;

export function createBuiltinSettingsBundle(
  bindings: BuiltinSettingsBindings,
): {
  sections: SettingsSectionDefinition[];
  settings: TrustedSettingDefinition[];
} {
  return {
    sections: [
      ...createGeneralSections(bindings),
      ...createAppearanceSections(),
      ...createEditorSections(),
      ...createModulesAndWorkspaceSections(bindings),
    ],
    settings: [
      ...createGeneralSettings(bindings),
      ...createAppearanceSettings(bindings),
      ...createEditorSettings(bindings),
      ...createModulesAndWorkspaceSettings(bindings),
    ],
  };
}
