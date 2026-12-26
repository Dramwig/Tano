// SPDX-License-Identifier: Apache-2.0
import type { WorkspaceCapabilities } from '@tano.page/protocol/editor-runtime';
import { basename, isWorkspaceInternalPath, parentPath, type FileEntry } from '@tano.page/protocol';
import type { PageTitleSource } from '../../shells/workbench/navigation/page-title-source';

export const folderHomeFileNames = ['README.md', '_index.md', 'index.md'] as const;
export type FolderHomeFileName = (typeof folderHomeFileNames)[number] | '';

/** Only actual, direct children qualify. Root documents have no folder row to replace. */
export function indexFolderHomes(entries: readonly FileEntry[], filename: FolderHomeFileName = 'README.md') {
  const homes = new Map<string, FileEntry>();
  if (!filename) return homes;
  const directories = new Set(
    entries.filter(entry => entry.kind === 'directory' && !isWorkspaceInternalPath(entry.path)).map(entry => entry.path),
  );
  for (const entry of entries) {
    if (entry.kind === 'file' && basename(entry.path) === filename && directories.has(parentPath(entry.path))) {
      homes.set(parentPath(entry.path), entry);
    }
  }
  return homes;
}

export interface WorkspaceSettings {
  version: 1;
  name: string;
  icon: string;
  homePageId: string;
  pageTitleSource: PageTitleSource;
  folderHomeFileName: FolderHomeFileName;
  showPlan: boolean;
  showGraph: boolean;
  showPlugins: boolean;
  showCollaborationViews: boolean;
  showPeopleDirectory: boolean;
}

export const defaultWorkspaceSettings: WorkspaceSettings = {
  version: 1,
  name: '',
  icon: '',
  homePageId: '',
  pageTitleSource: 'frontmatter-first',
  folderHomeFileName: 'README.md',
  showPlan: true,
  showGraph: true,
  showPlugins: true,
  showCollaborationViews: true,
  showPeopleDirectory: true,
};

export type WorkspaceSettingKey = Exclude<keyof WorkspaceSettings, 'version'>;

export type WorkspaceSettingsPatch = {
  [K in WorkspaceSettingKey]: { key: K; value: WorkspaceSettings[K]; previous: WorkspaceSettings[K] };
}[WorkspaceSettingKey];

export type CapabilityPatch =
  | { feature: keyof WorkspaceCapabilities['features']; enabled: boolean }
  | { markdownDialect: WorkspaceCapabilities['markdownDialect'] }
  | { mathRecognition: WorkspaceCapabilities['mathRecognition'] }
  | { mathSyntax: WorkspaceCapabilities['mathSyntax'] }
  | { bulletListMarker: WorkspaceCapabilities['bulletListMarker'] };
