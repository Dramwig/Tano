// SPDX-License-Identifier: Apache-2.0
import { headings } from '@tano.page/markdown';
import { UiTreeError, type UiTreeNode } from '@tano.page/protocol/ui-tree';
import type { UiTreeSubtreeProvider } from '@tano.page/workbench/protocol-registry';

export interface DocumentOutlineProviderDeps {
  getDocumentContent(tabId: string): string | undefined;
  isActiveTab(tabId: string): boolean;
  activateTab(tabId: string): void;
  jumpToHeading(index: number): void;
}

const MAX_OUTLINE_NODES = 80;
const OUTLINE_NODE_RE = /^(tab:[^:]+(?::[^:]+)*):h(\d+)$/;

/**
 * Layer 3 built-in provider: mounts Markdown document headings under any
 * `document_tab` node on demand, exposing `scroll_to` navigation actions.
 */
export function createDocumentOutlineProvider(
  deps: DocumentOutlineProviderDeps,
): UiTreeSubtreeProvider {
  return {
    id: 'core:document-outline',
    matchNode: (node) => node.kind === 'document_tab',
    ownsNode: (nodeId) => OUTLINE_NODE_RE.test(nodeId),
    provideChildren(mountNodeId) {
      const rawTabId = mountNodeId.startsWith('tab:') ? mountNodeId.slice('tab:'.length) : mountNodeId;
      const content = deps.getDocumentContent(rawTabId);
      if (!content) return [];
      const list = headings(content);
      return list.slice(0, MAX_OUTLINE_NODES).map((item, index): UiTreeNode => ({
        id: `${mountNodeId}:h${index}`,
        kind: 'heading',
        label: item.text || `(H${item.level})`,
        state: {
          level: item.level,
          index,
        },
        actions: [
          {
            name: 'scroll_to',
            description: `滚动并定位到标题「${item.text || `H${item.level}`}」`,
            risk: 'reversible',
          },
        ],
      }));
    },
    executeAction(nodeId, action) {
      const match = OUTLINE_NODE_RE.exec(nodeId);
      if (!match || action !== 'scroll_to') {
        throw new UiTreeError('action_not_supported', `大纲节点 ${nodeId} 不支持动作 ${action}`);
      }
      const mountNodeId = match[1]!;
      const index = Number(match[2]);
      const rawTabId = mountNodeId.startsWith('tab:') ? mountNodeId.slice('tab:'.length) : mountNodeId;
      if (!deps.isActiveTab(rawTabId)) {
        deps.activateTab(rawTabId);
      }
      deps.jumpToHeading(index);
      return { message: `已跳转到第 ${index + 1} 个标题` };
    },
  };
}
