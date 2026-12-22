// SPDX-License-Identifier: Apache-2.0
export { default as MountedSpaceTree } from './MountedSpaceTree.vue';
export {
  MOUNTED_ROOTS_STORAGE_KEY,
  defaultMountedSpacePreferences,
  ensureRootMounted,
  loadMountedSpacePreferences,
  resolveMountedRoots,
  saveMountedSpacePreferences,
  unmountRootFromSpace,
  type MountedRootItem,
  type MountedRootMode,
  type MountedSpacePreferences,
} from './mounted-roots';
