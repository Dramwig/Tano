// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  computeUiTreeDiff,
  evaluateUiActionPolicy,
  indexAndPruneUiTree,
  renderUiTreeCompact,
  UiTreeError,
  validateActionArgs,
  type UiTreeNode,
} from './index';

describe('AUTP protocol (ui-tree)', () => {
  it('preserves the lazy expansion marker alongside already visible children', () => {
    const root: UiTreeNode = {
      id: 'sidebar:footer', kind: 'section', hasMore: true,
      children: [{ id: 'sidebar:settings', kind: 'button' }],
    };
    const indexed = indexAndPruneUiTree(root, { maxDepth: 3 });
    expect(indexed.root.hasMore).toBe(true);
    expect(indexed.root.children?.map(child => child.id)).toEqual(['sidebar:settings']);
    expect(indexed.truncated).toBe(false);
  });

  const sampleTree = (): UiTreeNode => ({
    id: 'workbench',
    kind: 'app',
    state: { context: 'workspace', sidebar: 'open' },
    actions: [
      { name: 'toggle_sidebar', description: '切换侧边栏', risk: 'reversible' },
      { name: 'switch_context', description: '切换上下文', risk: 'confirm' },
    ],
    children: [
      {
        id: 'pane:main',
        kind: 'pane',
        state: { activeTab: 'tab:doc:f01abc' },
        actions: [{ name: 'focus', description: '聚焦面板', risk: 'reversible' }],
        children: [
          {
            id: 'tab:doc:f01abc',
            kind: 'document_tab',
            label: '架构设计.md',
            state: { active: true, dirty: true },
            visualFallback: true,
            actions: [
              { name: 'activate', description: '激活标签', risk: 'reversible' },
              { name: 'close', description: '关闭标签', risk: 'confirm' },
            ],
          },
        ],
      },
    ],
  });

  it('indexes nodes, assigns sequential refs, and prunes by depth', () => {
    const indexed = indexAndPruneUiTree(sampleTree(), { maxDepth: 1 });
    expect(indexed.root.ref).toBe('n1');
    expect(indexed.byId.get('pane:main')?.ref).toBe('n2');
    expect(indexed.byId.get('pane:main')?.hasMore).toBe(true);
    expect(indexed.byId.has('tab:doc:f01abc')).toBe(false);
    expect(indexed.byRef.get('n2')?.id).toBe('pane:main');
  });

  it('rejects duplicate IDs and cyclic trees', () => {
    const dup: UiTreeNode = {
      id: 'root',
      kind: 'app',
      children: [
        { id: 'dup', kind: 'item' },
        { id: 'dup', kind: 'item' },
      ],
    };
    expect(() => indexAndPruneUiTree(dup)).toThrowError(UiTreeError);

    const cyclic: UiTreeNode = { id: 'a', kind: 'app', children: [] };
    cyclic.children!.push(cyclic);
    expect(() => indexAndPruneUiTree(cyclic)).toThrowError(expect.objectContaining({ code: 'provider_error' }));
  });

  it('renders deterministic compact DSL with refs, risk suffixes, and visual markers', () => {
    const indexed = indexAndPruneUiTree(sampleTree(), { maxDepth: 4 });
    const rendered = renderUiTreeCompact(indexed.root, {
      revision: 7,
      focusedNodeId: 'tab:doc:f01abc',
    });
    expect(rendered.truncated).toBe(false);
    expect(rendered.text).toContain('# AUTP/0.1 rev=7 focus=tab:doc:f01abc');
    expect(rendered.text).toContain('[n1] app#workbench (context=workspace, sidebar=open) [toggle_sidebar, switch_context!confirm]');
    expect(rendered.text).toContain('[n3] document_tab#tab:doc:f01abc "架构设计.md" (active=true, dirty=true) [activate, close!confirm] *visual');
  });

  it('enforces risk policy by access level', () => {
    expect(evaluateUiActionPolicy('read', 'read')).toBe('allow');
    expect(evaluateUiActionPolicy('reversible', 'read')).toBe('deny');
    expect(evaluateUiActionPolicy('reversible', 'review')).toBe('allow');
    expect(evaluateUiActionPolicy('confirm', 'review')).toBe('confirm');
    expect(evaluateUiActionPolicy('confirm', 'write')).toBe('confirm');
    expect(evaluateUiActionPolicy('destructive', 'write')).toBe('confirm');
  });

  it('validates action args against JSON schema subset', () => {
    const descriptor = {
      name: 'resize',
      description: '调整分屏比例',
      risk: 'reversible' as const,
      paramsSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['ratio'],
        properties: {
          ratio: { type: 'number' },
          axis: { type: 'string', enum: ['horizontal', 'vertical'] },
        },
      },
    };
    expect(() => validateActionArgs(descriptor, { ratio: 0.4, axis: 'horizontal' })).not.toThrow();
    expect(() => validateActionArgs(descriptor, {})).toThrowError(expect.objectContaining({ code: 'invalid_args' }));
    expect(() => validateActionArgs(descriptor, { ratio: 'bad' })).toThrowError(expect.objectContaining({ code: 'invalid_args' }));
    expect(() => validateActionArgs(descriptor, { ratio: 0.5, extra: true })).toThrowError(expect.objectContaining({ code: 'invalid_args' }));
  });

  it('computes structural diff between revisions', () => {
    const before = indexAndPruneUiTree(sampleTree(), { maxDepth: 4 });
    const afterRaw = sampleTree();
    afterRaw.children![0]!.children!.push({ id: 'tab:doc:new', kind: 'document_tab', label: '新文档.md' });
    afterRaw.children![0]!.state = { activeTab: 'tab:doc:new' };
    const after = indexAndPruneUiTree(afterRaw, { maxDepth: 4 });

    const diff = computeUiTreeDiff(
      { revision: 1, focusedNodeId: 'tab:doc:f01abc', byId: before.byId },
      { revision: 2, focusedNodeId: 'tab:doc:new', byId: after.byId },
    );
    expect(diff.addedIds).toEqual(['tab:doc:new']);
    expect(diff.removedIds).toEqual([]);
    expect(diff.updatedIds).toContain('pane:main');
    expect(diff.focusChanged).toEqual({ from: 'tab:doc:f01abc', to: 'tab:doc:new' });
  });
});
