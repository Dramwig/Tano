import {
  WORKSPACE_MODULE_POLICY_PATH,
  parseWorkspaceModulePath,
} from '../modules/workspace-module-policy';
import { validatePath } from '../paths';
import { workspacePluginPath } from '../plugins/extensions';

export const workspaceDataDirectory = '.tano';
export const objectDirectory = '.tano/objects';
export const workspaceCapabilityPath = '.tano/capabilities.json';
export const workspaceFolderRegistryPath = '.tano/folders.tano.json';
export const workspaceSettingsPath = '.tano/settings.tano.json';
export const workspaceRelationPath = '.tano/relations.tano-relations.json';
export const annotationDirectory = '.tano/annotations';
export const discussionDirectory = '.tano/discussions';
export const assistantRulesPath = '.tano/rules/assistant.md';
export const recommendedModulesPath = '.tano/rules/recommended-modules.json';
export const templateDirectory = '.tano/templates';
export const workspaceViewDirectory = '.tano/views';
export const isWorkspaceViewPath = (path: string) =>
  /^\.tano\/views\/[a-zA-Z0-9_-]{1,64}\.tano\.json$/.test(path);
export const isTemplatePath = (path: string) => /^\.tano\/templates\/[0-9a-f]{6}\.md$/.test(path);
export const isWorkspaceModuleDataPath = (path: string) =>
  path === WORKSPACE_MODULE_POLICY_PATH || parseWorkspaceModulePath(path) !== null;

export function commentDataPath(kind: 'annotation' | 'discussion', fileId: string) {
  if (!/^[0-9a-f]{6}$/.test(fileId)) throw new Error('文档身份无效');
  return `${kind === 'annotation' ? annotationDirectory : discussionDirectory}/${fileId}.tano.json`;
}

export function isWorkspaceInternalPath(path: string) {
  return path === workspaceDataDirectory || path.startsWith(`${workspaceDataDirectory}/`);
}

/** Only portable Tano data is exposed to storage and sync; identity stays private. */
export function isWorkspaceDataPath(path: string) {
  return (
    path === workspaceCapabilityPath ||
    path === workspaceFolderRegistryPath ||
    path === workspaceSettingsPath ||
    path === workspacePluginPath ||
    path === workspaceRelationPath ||
    path === assistantRulesPath ||
    path === recommendedModulesPath ||
    isTemplatePath(path) ||
    isWorkspaceViewPath(path) ||
    isWorkspaceModuleDataPath(path) ||
    (path.startsWith('.tano/conflicts/') && path.endsWith('.json')) ||
    (path.startsWith(`${objectDirectory}/`) && path.endsWith('.tano.json')) ||
    /^\.tano\/(?:annotations|discussions|document-layout|suggestions|tables|files)\/[0-9a-f]{6}\.tano\.json$/.test(path)
  );
}

export function validateStoragePath(path: string): string | null {
  if (!isWorkspaceDataPath(path)) return validatePath(path);
  if (path.length > 220) return '路径过长，请使用更短的名称';
  return validatePath(path.slice(path.indexOf('/') + 1));
}
