// SPDX-License-Identifier: Apache-2.0
export { default as MountedSpaceTree } from './MountedSpaceTree.vue';
export {
  MOUNT_ENTRY_ID_PREFIX,
  PERSONAL_SPACE_ID,
  UnifiedSpaceAdapter,
  getActiveUnifiedSpace,
  isMountRootEntryId,
  mountIdFromEntryId,
  resolveUnifiedMountPath,
  type MountedFolderState,
} from './unified-space-adapter';
export {
  MOUNTED_ROOTS_STORAGE_KEY,
  defaultMountedSpacePreferences,
  ensureRootMounted,
  expandRoot,
  loadMountedSpacePreferences,
  resolveMountedRoots,
  saveMountedSpacePreferences,
  toggleRootExpanded,
  unmountRootFromSpace,
  type MountedRootItem,
  type MountedRootMode,
  type MountedSpacePreferences,
} from './mounted-roots';
export {
  UNIFIED_SPACE_CAPABILITIES_KEY,
  UNIFIED_SPACE_SETTINGS_KEY,
  hasStoredUnifiedSpaceCapabilities,
  hasStoredUnifiedSpaceSettings,
  inheritLegacyUnifiedSpaceCapabilities,
  inheritLegacyUnifiedSpaceSettings,
  loadUnifiedSpaceCapabilities,
  loadUnifiedSpaceSettings,
  patchUnifiedSpaceCapabilities,
  patchUnifiedSpaceSettings,
  saveUnifiedSpaceCapabilities,
  saveUnifiedSpaceSettings,
  subscribeUnifiedSpacePreferences,
} from './space-preferences';
