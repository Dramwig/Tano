// SPDX-License-Identifier: Apache-2.0
export { default as MountedSpaceTree } from './MountedSpaceTree.vue';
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
