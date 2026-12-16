import { describe, expect, it } from 'vitest';
import { lintMarkdown, parsePluginManifest, type MemoryProvider } from '@tano.page/protocol';
import { LayeredMemoryProvider, MemoryProviderRegistry } from './memory';

describe('Markdown linter (VS Code markdownlint-style)', () => {
  it('detects heading skips, duplicate headings, empty links, hard tabs, blank lines, and unclosed fences', () => {
    const sample = [
      '# Title',
      '### Skipped H2',
      '',
      '',
      '\tindented with tab',
      '### Skipped H2',
      'Bad link [docs]()',
      '##NoSpaceHeading',
      '```',
      'unclosed code block',
    ].join('\n');

    const diags = lintMarkdown(sample);
    const codes = diags.map(d => d.code);
    expect(codes).toContain('MD001');
    expect(codes).toContain('MD012');
    expect(codes).toContain('MD010');
    expect(codes).toContain('MD024');
    expect(codes).toContain('MD042');
    expect(codes).toContain('MD018');
    expect(codes).toContain('MD040');
    expect(codes).toContain('MD-FENCE');
  });

  it('returns zero diagnostics for clean well-structured Markdown', () => {
    const clean = '---\ntitle: Clean\n---\n\n# Heading 1\n\n## Heading 2\n\n```ts\nconst x = 1;\n```\n';
    expect(lintMarkdown(clean)).toEqual([]);
  });
});

describe('Pluggable 4-Layer Long-Term Memory (L0-L3)', () => {
  it('stores L1/L2/L3 memories, recalls relevant items + L3 profile, and traces evidence chain back to L0', async () => {
    const provider = new LayeredMemoryProvider();
    const ws = `ws-test-${crypto.randomUUID()}`;

    const l1 = await provider.store({
      workspaceId: ws,
      tier: 'L1',
      content: '项目前端使用 Vue 3 + TypeScript，测试框架为 Vitest',
      scene: 'frontend',
      tags: ['vue', 'vitest'],
      evidenceRefs: [{ sessionId: 'sess-1', messageId: 'msg-10', excerpt: '我们用 Vue 3 和 Vitest' }],
    });

    const l2 = await provider.store({
      workspaceId: ws,
      tier: 'L2',
      scene: 'frontend',
      content: '前端构建与测试场景：修改代码后运行 npx vitest 与 vue-tsc',
      evidenceRefs: [{ memoryId: l1.id }],
    });

    const l3 = await provider.store({
      workspaceId: ws,
      tier: 'L3',
      content: '用户偏好极简工具面与中文简洁回复',
      evidenceRefs: [{ memoryId: l2.id }],
    });

    const recalled = await provider.recall({
      workspaceId: ws,
      query: 'vitest 前端测试怎么跑',
      scene: 'frontend',
    });
    expect(recalled.profileSummary).toContain('极简工具面');
    expect(recalled.items.some(i => i.id === l1.id || i.id === l2.id)).toBe(true);

    // Trace reversible evidence chain L3 -> L2 -> L1 -> L0 (sess-1 / msg-10)
    const chain = await provider.trace(ws, l3.id);
    expect(chain.nodes.map(n => n.record.id)).toEqual([l3.id, l2.id, l1.id]);
    expect(chain.rawEvidence).toEqual([
      { sessionId: 'sess-1', messageId: 'msg-10', excerpt: '我们用 Vue 3 和 Vitest' },
    ]);

    expect((await provider.forget(ws, l1.id)).removed).toBe(true);
  });

  it('supports hot-swapping to a custom pluggable MemoryProvider and manifest memoryProvider schema', () => {
    const registry = new MemoryProviderRegistry(new LayeredMemoryProvider());
    const customProvider: MemoryProvider = {
      id: 'tencent.4layer.memory',
      name: '腾讯 4 层记忆引擎',
      description: 'TencentDB Agent Memory L0-L3',
      supportedTiers: ['L0', 'L1', 'L2', 'L3'],
      pluginId: 'tencent-memory',
      recall: async () => ({ providerId: 'tencent.4layer.memory', items: [] }),
      store: async input => ({
        id: 'tc_1',
        workspaceId: input.workspaceId,
        tier: input.tier,
        content: input.content,
        createdAt: 1,
        updatedAt: 1,
      }),
      trace: async (_ws, id) => ({ rootId: id, nodes: [], rawEvidence: [] }),
      forget: async () => ({ removed: true }),
    };

    registry.register(customProvider);
    registry.setActive('tencent.4layer.memory');
    expect(registry.active().id).toBe('tencent.4layer.memory');
    expect(registry.listDescriptors().map(d => d.id)).toContain('tencent.4layer.memory');

    // Also supports flat / vector providers with NO tiers and NO trace() method
    const flatVectorProvider: MemoryProvider = {
      id: 'mem0.flat.vector',
      name: 'Flat Vector Memory',
      description: 'Paradigm-agnostic flat vector store',
      architecture: 'vector',
      recall: async () => ({ providerId: 'mem0.flat.vector', items: [] }),
      store: async input => ({
        id: 'v_1',
        workspaceId: input.workspaceId,
        content: input.content,
        createdAt: 1,
        updatedAt: 1,
      }),
      forget: async () => ({ removed: true }),
    };
    registry.register(flatVectorProvider);
    registry.setActive('mem0.flat.vector');
    expect(registry.active().trace).toBeUndefined();
    expect(registry.active().architecture).toBe('vector');

    const manifest = parsePluginManifest({
      manifestVersion: 2,
      apiVersion: 1,
      id: 'tencent-memory',
      name: 'Tencent 4-Layer Memory',
      version: '1.0.0',
      description: '4-layer memory plugin',
      permissions: [],
      memoryProvider: {
        id: 'tencent-4layer',
        label: '腾讯 4 层记忆引擎',
        description: '支持 L0-L3 渐进式可回溯长期记忆',
        tiers: ['L0', 'L1', 'L2', 'L3'],
      },
    });
    expect(manifest.manifestVersion).toBe(2);
    if (manifest.manifestVersion === 2) {
      expect(manifest.memoryProvider?.tiers).toEqual(['L0', 'L1', 'L2', 'L3']);
    }
  });
});
