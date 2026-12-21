// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import { WorkbenchUiTreeHost } from '@tano.page/workbench/protocol-registry';
import { createDocumentOutlineProvider } from './document-provider';

describe('Document Outline AUTP Provider', () => {
  it('drills down into Markdown document headings and executes scroll_to', async () => {
    const jumpSpy = vi.fn();
    let activeTab = 'doc-2';

    const host = new WorkbenchUiTreeHost({
      buildRoot: () => ({
        focusedNodeId: `tab:${activeTab}`,
        root: {
          id: 'workbench',
          kind: 'app',
          children: [
            { id: 'tab:doc-1', kind: 'document_tab', label: '设计.md' },
            { id: 'tab:doc-2', kind: 'document_tab', label: '记录.md' },
          ],
        },
      }),
      executeAction: () => {},
    });

    host.registerProvider(
      createDocumentOutlineProvider({
        getDocumentContent: (id) =>
          id === 'doc-1' ? '# 背景\n\n正文\n\n## 核心架构\n\n### 安全模型\n' : '',
        isActiveTab: (id) => activeTab === id,
        activateTab: (id) => { activeTab = id; },
        jumpToHeading: jumpSpy,
      }),
    );

    // Top-level inspect marks document_tab as lazy *hasMore without dumping headings
    const overview = await host.inspect({ format: 'compact', depth: 4 });
    expect(overview.compact).toContain('document_tab#tab:doc-1 "设计.md" *hasMore');
    expect(overview.compact).not.toContain('核心架构');

    // Drill down into tab:doc-1
    const drilled = await host.inspect({ nodeId: 'tab:doc-1', format: 'compact', depth: 2 });
    expect(drilled.compact).toContain('heading#tab:doc-1:h0 "背景" (level=1, index=0) [scroll_to]');
    expect(drilled.compact).toContain('heading#tab:doc-1:h1 "核心架构" (level=2, index=1) [scroll_to]');

    // Execute scroll_to activates tab and jumps to heading index 1
    const actRes = await host.act(
      { nodeId: 'tab:doc-1:h1', action: 'scroll_to' },
      { access: 'review' },
    );
    expect(actRes.ok).toBe(true);
    expect(activeTab).toBe('doc-1');
    expect(jumpSpy).toHaveBeenCalledWith(1);
  });
});
