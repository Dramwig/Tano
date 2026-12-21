// SPDX-License-Identifier: Apache-2.0
import type { FileEntry } from '@tano.page/protocol';
import { UiTreeError, type UiTreeNode } from '@tano.page/protocol/ui-tree';
import type { UiTreeSubtreeProvider } from '@tano.page/workbench/protocol-registry';

export interface SidebarFilesProviderDeps {
  getFiles(): readonly FileEntry[];
  openFile(file: FileEntry): Promise<void> | void;
}

const FILE_NODE_PREFIX = 'sidebar:files:entry:';
const MAX_VISIBLE_FILES = 80;

function stableNodeSegment(raw: string): string {
  const sanitized = raw.replace(/[^a-zA-Z0-9._:/-]/g, '_');
  if (sanitized === raw) return raw;
  // Append a deterministic FNV-1a hex hash so non-ASCII names (e.g. Chinese folders) never collide.
  let hash = 0x811c9dc5;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const hex = (hash >>> 0).toString(16).padStart(8, '0');
  const asciiPrefix = raw.replace(/[^a-zA-Z0-9._:-]/g, '').slice(0, 24);
  return asciiPrefix ? `${asciiPrefix}-${hex}` : hex;
}

/**
 * Lazy subtree provider mounted on `sidebar:files`: expands visible workspace
 * files & directories on demand and exposes `open` on file entries.
 */
export function createSidebarFilesProvider(
  deps: SidebarFilesProviderDeps,
): UiTreeSubtreeProvider {
  const fileByNodeId = new Map<string, FileEntry>();

  return {
    id: 'core:sidebar-files',
    mountNodeId: 'sidebar:files',
    ownsNode: (nodeId) => nodeId.startsWith(FILE_NODE_PREFIX),
    provideChildren() {
      fileByNodeId.clear();
      const entries = deps
        .getFiles()
        .filter(item => !item.path.startsWith('.tano/'))
        .slice(0, MAX_VISIBLE_FILES);

      return entries.map((entry): UiTreeNode => {
        const safeId = stableNodeSegment(entry.id);
        const nodeId = `${FILE_NODE_PREFIX}${safeId}`;
        if (entry.kind === 'file') {
          fileByNodeId.set(nodeId, entry);
        }
        return {
          id: nodeId,
          kind: 'item',
          label: entry.name || entry.path,
          state: {
            entryKind: entry.kind,
            path: entry.path,
            ...(entry.readOnly ? { readOnly: true } : {}),
          },
          ...(entry.kind === 'file'
            ? {
                actions: [
                  {
                    name: 'open',
                    description: `在工作台打开文件「${entry.path}」`,
                    risk: 'reversible',
                  },
                ],
              }
            : {}),
        };
      });
    },
    async executeAction(nodeId, action) {
      if (action !== 'open') {
        throw new UiTreeError('action_not_supported', `文件节点 ${nodeId} 不支持动作 ${action}`);
      }
      const target = fileByNodeId.get(nodeId);
      if (!target) {
        throw new UiTreeError('node_not_found', `未找到工作区文件节点：${nodeId}，请先重新展开 sidebar:files`);
      }
      await deps.openFile(target);
      return { message: `已打开文件 ${target.path}` };
    },
  };
}
