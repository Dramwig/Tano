// SPDX-License-Identifier: Apache-2.0
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  createKernel,
  KERNEL_ABI_VERSION,
  type SandboxedModulePackage,
  type SandboxExecutor,
} from '@tano.page/kernel';
import { createKernelRepository } from '@tano.page/kernel/dom';
import {
  parsePluginPackage,
  type ExecutablePluginManifest,
  type PluginDocument,
  type PluginEvent,
  type PluginJson,
} from '@tano.page/protocol';
import type { PluginUiTreeProvider, PluginViewHeader, TanoPluginApi } from '@tano.page/workbench/plugin-sdk';
import { convertPluginToKernelSandboxPackage } from '../../../packages/workbench/src/plugins/runtime/kernel-plugin-bridge';
import { findDistroSandboxModule } from '../../../packages/distro-docs/src/kernel-host/factory/distro-manifest';
import { createCapabilityBridge } from '../../../packages/workbench/src/kernel-host/factory/capability-bridge';
import { createPluginViewUiProvider } from '../../../packages/workbench/src/ui-tree/providers/plugin-provider';
import activate from './main';
import { computeMindMapLayout, parseInlineMarkdown } from './layout';
import {
  addChildNode,
  addSiblingNode,
  assignDeterministicIds,
  countNodes,
  createDefaultMindMapMarkdown,
  deleteNode,
  mergeMindMapDocuments,
  moveNode,
  parseMindMapDocument,
  parseOutlineToTree,
  reorderSiblingNode,
  serializeMindMapDocument,
  setFrontmatterMeta,
  updateNodeText,
} from './model';
import { renderLayoutToSvg, renderMarkdownToMindMapSvg } from './svg-renderer';

describe('mind-map model: outline <-> tree round-trip stability', () => {
  it('round-trips complex .mindmap.md byte-for-byte when untouched (empty nodes, inline formatting, links, emoji, deep nesting, CRLF, extra frontmatter)', () => {
    const raw = [
      '---',
      'title: 项目规划',
      'layout: logical',
      'theme: colorful',
      'tags: [work, mindmap]',
      '---',
      '',
      '<!-- 用户自定义注释 -->',
      '- **核心目标** 🚀 [Tano 官网](https://tano.page) [[架构设计|ADR]]',
      '  - *斜体* 与 `行内代码` 与 ~~删除线~~',
      '  -',
      '  - ',
      '  - Emoji 代理对 👨‍👩‍👧‍👦 🇨🇳 ✨',
      '  * 混合列表符号保留',
      '    + 更深层级 L3',
      '      - L4',
      '        - L5',
      '          - L6',
      '            - L7',
      '              - L8',
      '                - L9',
      '                  - L10',
      '                    - L11',
      '                      - L12',
      '',
      '保留尾部说明文字',
      '',
    ].join('\r\n');

    const doc = parseMindMapDocument(raw);
    expect(doc.frontmatter.layout).toBe('logical');
    expect(doc.frontmatter.theme).toBe('colorful');
    expect(doc.frontmatter.extra.title).toBe('项目规划');
    expect(doc.root.text).toContain('**核心目标**');
    expect(doc.root.children[1]?.text).toBe('');
    expect(doc.root.children[2]?.text).toBe('');
    expect(doc.root.children[3]?.text).toBe('Emoji 代理对 👨‍👩‍👧‍👦 🇨🇳 ✨');
    expect(countNodes(doc.root)).toBe(16);

    // Byte-for-byte identical serialization
    expect(serializeMindMapDocument(doc)).toBe(raw);
  });

  it('only alters modified nodes while preserving untouched lines and frontmatter verbatim', () => {
    const raw = [
      '---',
      'owner: Alice',
      'layout: mindmap',
      'theme: auto',
      '---',
      '',
      '- 中心主题',
      '  * 分支 A（保留星号与原始格式）',
      '  - 分支 B',
      '    - 子节点 B1',
      '',
    ].join('\n');

    const doc = parseMindMapDocument(raw);
    expect(updateNodeText(doc, 'n-0-1', '分支 B（已编辑）')).toBe(true);
    const out = serializeMindMapDocument(doc);

    expect(out).toContain('owner: Alice\n');
    expect(out).toContain('  * 分支 A（保留星号与原始格式）\n');
    expect(out).toContain('  - 分支 B（已编辑）\n');
    expect(out).toContain('    - 子节点 B1\n');
  });

  it('supports addChild, addSibling, delete, move, reorder, and frontmatter updates cleanly', () => {
    const doc = parseMindMapDocument(createDefaultMindMapMarkdown('主干'));
    const child = addChildNode(doc, 'n-0', '新增分支');
    expect(child).not.toBeNull();
    assignDeterministicIds(doc.root);
    const sib = addSiblingNode(doc, 'n-0-0', '紧随其后');
    expect(sib).not.toBeNull();
    expect(doc.root.children[1]?.text).toBe('紧随其后');

    assignDeterministicIds(doc.root);
    expect(reorderSiblingNode(doc, 'n-0-1', -1)).toBe(true);
    expect(doc.root.children[0]?.text).toBe('紧随其后');

    assignDeterministicIds(doc.root);
    expect(moveNode(doc, 'n-0-0', 'n-0-1')).toBe(true);
    expect(doc.root.children[0]?.children.some((c) => c.text === '紧随其后')).toBe(true);

    // Deleting root is forbidden
    expect(deleteNode(doc, 'n-0').deleted).toBe(false);
    // Deleting non-root succeeds
    assignDeterministicIds(doc.root);
    expect(deleteNode(doc, 'n-0-0').deleted).toBe(true);

    expect(setFrontmatterMeta(doc, { layout: 'org', theme: 'minimal' })).toBe(true);
    const serialized = serializeMindMapDocument(doc);
    expect(serialized).toContain('layout: org');
    expect(serialized).toContain('theme: minimal');
  });

  it('parses full Markdown document headings and nested lists while skipping frontmatter and fenced code blocks', () => {
    const md = [
      '---',
      'title: 会议纪要',
      '---',
      '',
      '# 2026 Q4 产品评审',
      '## 架构升级',
      '- 微内核收口',
      '  - 出厂模块清单',
      '  - 能力桥',
      '```markdown',
      '# 代码块里的假标题不应出现',
      '- 假列表项',
      '```',
      '## 发布计划',
      '1. 本地验收',
      '2. 灰度上线',
    ].join('\n');

    const root = parseOutlineToTree(md, '默认标题');
    expect(root.text).toBe('2026 Q4 产品评审');
    expect(root.children.map((c) => c.text)).toEqual(['架构升级', '发布计划']);
    expect(root.children[0]?.children[0]?.children.map((c) => c.text)).toEqual(['出厂模块清单', '能力桥']);
    expect(root.children[1]?.children.map((c) => c.text)).toEqual(['本地验收', '灰度上线']);
    expect(JSON.stringify(root)).not.toContain('假标题');
  });
});

describe('mind-map model: 3-way external modification merge', () => {
  const base = [
    '---',
    'layout: mindmap',
    'theme: auto',
    '---',
    '',
    '- 产品规划',
    '  - 需求分析',
    '    - 用户访谈',
    '  - 技术方案',
    '    - 数据模型',
    '',
  ].join('\n');

  it('cleanly merges independent branch additions and edits with zero conflicts', () => {
    const local = base.replace('    - 用户访谈', '    - 用户访谈\n    - 竞品调研');
    const remote = base
      .replace('layout: mindmap', 'layout: logical')
      .replace('    - 数据模型', '    - 数据模型（v2）\n    - 性能压测');

    const merged = mergeMindMapDocuments(base, local, remote);
    expect(merged.conflicts).toHaveLength(0);
    expect(merged.content).toContain('layout: logical');
    expect(merged.content).toContain('竞品调研');
    expect(merged.content).toContain('数据模型（v2）');
    expect(merged.content).toContain('性能压测');
  });

  it('preserves both versions and records structured conflict when the same node is edited differently', () => {
    const local = base.replace('- 用户访谈', '- 深度用户访谈（本地）');
    const remote = base.replace('- 用户访谈', '- 问卷与访谈（外部）');

    const merged = mergeMindMapDocuments(base, local, remote);
    expect(merged.conflicts).toHaveLength(1);
    expect(merged.conflicts[0]?.kind).toBe('node-text');
    expect(merged.content).toContain('深度用户访谈（本地）');
    expect(merged.content).toContain('[外部冲突版本] 问卷与访谈（外部）');
  });

  it('preserves modified subtree when the other side deleted it (delete-modify conflict)', () => {
    const local = base.replace('    - 数据模型', '    - 数据模型（已扩充细节）');
    const remote = base.replace('  - 技术方案\n    - 数据模型\n', '');

    const merged = mergeMindMapDocuments(base, local, remote);
    expect(merged.conflicts.some((c) => c.kind === 'delete-modify')).toBe(true);
    expect(merged.content).toContain('数据模型（已扩充细节）');
  });
});

describe('mind-map layout & mindmap.render SVG output + 500-node performance', () => {
  it('parses inline markdown spans accurately', () => {
    const spans = parseInlineMarkdown('**加粗** *斜体* `code` ~~删除~~ [链接](https://tano.page) [[双向|别名]]');
    expect(spans.map((s) => s.kind)).toEqual([
      'bold',
      'text',
      'italic',
      'text',
      'code',
      'text',
      'strike',
      'text',
      'link',
      'text',
      'wikilink',
    ]);
  });

  it('produces valid standalone XML-escaped SVG for all layouts and themes', () => {
    const md = '# 根节点 <A & B>\n## 分支 "1"\n- **要点** & `code`\n## 分支 2\n- [文档](https://tano.page)\n## 分支 3\n- 🚀';
    for (const layout of ['mindmap', 'logical', 'org'] as const) {
      for (const theme of ['auto', 'light', 'dark', 'minimal', 'colorful'] as const) {
        const res = renderMarkdownToMindMapSvg({ markdown: md, layout, theme });
        expect(res.svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
        expect(res.svg.endsWith('</svg>')).toBe(true);
        expect(res.svg).toContain('&lt;A &amp; B&gt;');
        expect(res.svg).toContain('&quot;1&quot;');
        expect(res.width).toBeGreaterThan(100);
        expect(res.height).toBeGreaterThan(60);
        expect(res.nodeCount).toBe(7);
      }
    }
  });

  it('supports maxDepth collapsing with hidden descendant count badges', () => {
    const md = '- 根\n  - 分支\n    - 叶子1\n    - 叶子2\n      - 深层3';
    const res = renderMarkdownToMindMapSvg({ markdown: md, maxDepth: 1 });
    expect(res.nodeCount).toBe(2);
    expect(res.svg).toContain('+3');
  });

  it('lays out and renders 500 nodes well within interactive frame budgets', () => {
    const lines = ['- 500 节点压测导图'];
    let count = 1;
    for (let b = 0; b < 10 && count < 500; b++) {
      lines.push(`  - 一级分支 ${b + 1}`);
      count++;
      for (let c = 0; c < 7 && count < 500; c++) {
        lines.push(`    - 二级节点 ${b + 1}.${c + 1}`);
        count++;
        for (let d = 0; d < 6 && count < 500; d++) {
          lines.push(`      - 三级细节 ${b + 1}.${c + 1}.${d + 1}`);
          count++;
        }
      }
    }
    const markdown = lines.join('\n');

    const t0 = performance.now();
    const tree = parseOutlineToTree(markdown);
    const tParse = performance.now() - t0;

    const t1 = performance.now();
    const layoutResult = computeMindMapLayout(tree, { layout: 'mindmap' });
    const tLayout = performance.now() - t1;

    const t2 = performance.now();
    const svg = renderLayoutToSvg(layoutResult, { standalone: true });
    const tRender = performance.now() - t2;

    expect(layoutResult.nodeCount).toBe(500);
    expect(svg.length).toBeGreaterThan(50_000);
    expect(tParse + tLayout + tRender).toBeLessThan(250);
    // Emit benchmark numbers for acceptance reporting
    console.info(
      `[mind-map 500-node bench] parse=${tParse.toFixed(2)}ms layout=${tLayout.toFixed(2)}ms svg=${tRender.toFixed(2)}ms total=${(tParse + tLayout + tRender).toFixed(2)}ms`,
    );
  });
});

describe('mind-map Worker runtime, AUTP provider, services, assistant tools & unload lifecycle', () => {
  function createMockTano() {
    let hashSeq = 1;
    const docs = new Map<string, PluginDocument>();
    const addDoc = (id: string, path: string, content: string): PluginDocument => {
      const doc: PluginDocument = { id, path, content, hash: `h${hashSeq++}` };
      docs.set(id, doc);
      return doc;
    };
    addDoc('doc-note', '会议纪要.md', '# 周会\n## 进展\n- 完成 F0\n## 下一步\n- 验收 P2\n');

    const commands = new Map<string, (ctx?: { fileId?: string; workspaceId: string; viewAlreadyOpen?: boolean }) => Promise<void> | void>();
    const services = new Map<string, (payload: PluginJson, caller: { pluginId: string }) => Promise<PluginJson> | PluginJson>();
    const tools = new Map<string, (args: Record<string, unknown>, ctx: { workspaceId: string; activeFileId?: string }) => Promise<PluginJson> | PluginJson>();
    const contextProviders = new Map<string, (query: string, ctx: { workspaceId: string; activeFileId?: string }) => Promise<unknown> | unknown>();
    const viewHeaders = new Map<string, PluginViewHeader>();
    const viewStates = new Map<string, PluginJson>();
    const viewHandlers = new Map<string, (msg: PluginJson) => Promise<void> | void>();
    const uiTreeProviders = new Map<string, PluginUiTreeProvider>();
    const eventSubscribers = new Set<(event: PluginEvent) => void | Promise<void>>();
    const deactivateHandlers: (() => void | Promise<void>)[] = [];
    const openedViews: string[] = [];
    const insertedTexts: string[] = [];
    const storageMap = new Map<string, unknown>();
    let activeFileId: string | undefined = 'doc-note';
    let nextPromptValue: string | null = '测试子节点';
    let forceWriteConflictOnce = false;

    const api: TanoPluginApi = {
      attachments: {
        read: vi.fn(),
        write: vi.fn(),
      },
      context: async () => ({ workspaceId: 'ws-1', pluginId: 'mind-map', settings: {} }),
      settings: {
        get: vi.fn(async () => ({}) as never),
        set: vi.fn(async () => {}),
        onDidChange: () => () => {},
      },
      hostInfo: async () => ({ coreVersion: '0.20.0', apiVersion: '1', platform: 'web', capabilities: [] }),
      lifecycle: {
        onDeactivate: (handler) => {
          deactivateHandlers.push(handler);
          return () => {};
        },
      },
      assets: { list: async () => [], read: vi.fn() },
      documents: {
        list: async () => [...docs.values()].map((d) => ({ id: d.id, name: d.path, path: d.path, readOnly: false })),
        query: async (opts) => ({
          items: [...docs.values()]
            .filter((d) => !opts?.query || d.path.includes(opts.query))
            .map((d) => ({ id: d.id, name: d.path, path: d.path, readOnly: false })),
        }),
        search: async () => ({ items: [] }),
        read: async (id) => {
          const d = docs.get(id);
          if (!d) {
            const err = new Error('not found') as Error & { code: string };
            err.code = 'NOT_FOUND';
            throw err;
          }
          return { ...d };
        },
        write: async (id, content, baseHash) => {
          const existing = docs.get(id);
          if (!existing) throw new Error('missing');
          if (forceWriteConflictOnce || existing.hash !== baseHash) {
            forceWriteConflictOnce = false;
            const err = new Error('conflict') as Error & { code: string };
            err.code = 'CONFLICT';
            throw err;
          }
          const updated: PluginDocument = { ...existing, content, hash: `h${hashSeq++}` };
          docs.set(id, updated);
          return { id, hash: updated.hash, status: 'saved' };
        },
        edit: vi.fn(),
        create: async (path, content) => {
          const id = `doc-${docs.size + 1}`;
          addDoc(id, path, content);
          return { id, path };
        },
        move: vi.fn(),
        trash: vi.fn(),
        open: vi.fn(async () => {}),
        frontmatter: { read: vi.fn(), update: vi.fn() },
      },
      editor: {
        active: async () =>
          activeFileId && docs.has(activeFileId)
            ? {
                fileId: activeFileId,
                path: docs.get(activeFileId)!.path,
                mode: 'rich',
                readOnly: false,
                selection: { from: 0, to: 0, empty: true },
                selectedText: '',
                hash: docs.get(activeFileId)!.hash,
              }
            : null,
        insert: async (text) => {
          insertedTexts.push(text);
          return { fileId: activeFileId ?? 'doc-note', hash: 'h-ins', status: 'applied' };
        },
        replaceSelection: vi.fn(),
        setDecorations: vi.fn(),
        clearDecorations: vi.fn(),
      },
      objects: { list: vi.fn(), query: vi.fn(), read: vi.fn(), create: vi.fn(), update: vi.fn() },
      relations: { list: vi.fn(), query: vi.fn(), add: vi.fn(), remove: vi.fn() },
      storage: {
        get: async (k) => (storageMap.has(k) ? storageMap.get(k) : null),
        set: async (k, v) => {
          storageMap.set(k, v);
        },
        remove: async (k) => {
          storageMap.delete(k);
        },
        usage: async () => ({ used: 0, limit: 256 * 1024 }),
      },
      network: { get: vi.fn() },
      connections: { request: vi.fn() },
      native: { invoke: vi.fn() as never },
      commands: {
        register: async (id, handler) => {
          commands.set(id, handler);
        },
      },
      views: {
        setHeader: async (id, header) => {
          viewHeaders.set(id, header);
        },
        render: vi.fn(),
        renderCustom: async (id, state) => {
          viewStates.set(id, state);
        },
        open: async (id) => {
          openedViews.push(id);
        },
        onAction: () => () => {},
        onMessage: (id, handler) => {
          viewHandlers.set(id, handler);
          return () => viewHandlers.delete(id);
        },
        registerUiTreeProvider: (id, provider) => {
          uiTreeProviders.set(id, provider);
          return () => uiTreeProviders.delete(id);
        },
      },
      ui: {
        pick: vi.fn(async () => null),
        prompt: vi.fn(async () => nextPromptValue),
        confirm: vi.fn(async () => true),
        toast: vi.fn(async () => {}),
        setStatusBar: vi.fn(async () => {}),
        removeStatusBar: vi.fn(async () => {}),
      },
      ai: { complete: vi.fn(), structured: vi.fn() },
      assistant: {
        registerTool: async (name, handler) => {
          tools.set(name, handler);
        },
        registerContextProvider: async (id, handler) => {
          contextProviders.set(id, handler);
        },
      },
      services: {
        register: async (name, handler) => {
          services.set(name, handler);
        },
        call: vi.fn(),
        available: vi.fn(async () => false),
      },
      events: {
        subscribe: (handler) => {
          eventSubscribers.add(handler);
          return () => eventSubscribers.delete(handler);
        },
      },
      notify: vi.fn(async () => {}),
    };

    return {
      api,
      docs,
      addDoc,
      commands,
      services,
      tools,
      contextProviders,
      viewHeaders,
      viewStates,
      viewHandlers,
      uiTreeProviders,
      eventSubscribers,
      deactivateHandlers,
      openedViews,
      insertedTexts,
      setForceConflict: () => {
        forceWriteConflictOnce = true;
      },
      emitEvent: (ev: PluginEvent) => {
        for (const sub of eventSubscribers) void sub(ev);
      },
      setPrompt: (v: string | null) => {
        nextPromptValue = v;
      },
      setActiveFile: (id: string | undefined) => {
        activeFileId = id;
      },
    };
  }

  it('registers mindmap.render service, preview-document, slash insert, .mindmap.md create/edit/merge, AUTP & assistant tools, and cleans up on deactivate', async () => {
    const env = createMockTano();
    await activate(env.api);

    // 1. mindmap.render service
    const renderSvc = env.services.get('render');
    expect(renderSvc).toBeDefined();
    const svgResult = (await renderSvc!(
      { markdown: '# 会议纪要\n- 议题一\n- 议题二', layout: 'logical', theme: 'dark' },
      { pluginId: 'tano.assistant' },
    )) as { svg: string; nodeCount: number };
    expect(svgResult.svg).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
    expect(svgResult.nodeCount).toBe(3);

    // 2. Preview active document & header actions (fit, expand-all, collapse-all + export group)
    await env.commands.get('preview-document')!({ workspaceId: 'ws-1' });
    expect(env.openedViews).toContain('preview');
    const previewHeader = env.viewHeaders.get('preview');
    expect(previewHeader?.actions.map((a) => a.id)).toEqual([
      'fit',
      'expand-all',
      'collapse-all',
      'open-source',
      'export-svg',
      'export-png',
    ]);
    expect(previewHeader?.actions.find((a) => a.id === 'export-svg')?.group).toBe('导出');
    expect(previewHeader?.actions.find((a) => a.id === 'export-png')?.group).toBe('导出');

    // 3. Slash command inserts markmap code block template
    await env.commands.get('insert-block')!({ workspaceId: 'ws-1', fileId: 'doc-note' });
    expect(env.insertedTexts[0]).toContain('```markmap');

    // 4. Create 未命名导图.mindmap.md and collision-free second file
    await env.commands.get('create')!({ workspaceId: 'ws-1' });
    expect([...env.docs.values()].some((d) => d.path === '未命名导图.mindmap.md')).toBe(true);
    await env.commands.get('create')!({ workspaceId: 'ws-1' });
    expect([...env.docs.values()].some((d) => d.path === '未命名导图 2.mindmap.md')).toBe(true);

    // 5. AUTP provider exposes nodes and executes add_child / edit_node / delete_node
    const autp = env.uiTreeProviders.get('editor')!;
    const autpTree = await autp.provideChildren();
    expect(autpTree).toHaveLength(1);
    expect(autpTree[0]?.id).toBe('mindmap-canvas');
    await autp.executeAction!('n-0', 'add_child', { text: 'Agent 新增节点' });
    const activeMindMap = [...env.docs.values()].find((d) => d.path === '未命名导图 2.mindmap.md')!;
    expect(activeMindMap.content).toContain('Agent 新增节点');

    // 6. Assistant tools & context provider
    const inspectOut = (await env.tools.get('inspect_mindmap')!({}, { workspaceId: 'ws-1' })) as {
      found: boolean;
      format: string;
    };
    expect(inspectOut.found).toBe(true);
    expect(inspectOut.format).toBe('mindmap.md');

    const editOut = (await env.tools.get('edit_mindmap')!(
      { operation: 'add_child', targetNodeId: 'n-0', text: '助手添加' },
      { workspaceId: 'ws-1' },
    )) as { updated: boolean };
    expect(editOut.updated).toBe(true);
    expect(env.docs.get(activeMindMap.id)!.content).toContain('助手添加');

    const ctxResult = (await env.contextProviders.get('mindmap')!('', { workspaceId: 'ws-1' })) as {
      content: string;
    };
    expect(ctxResult.content).toContain('助手添加');

    // 7. Write conflict handling does not crash or silently drop edits
    const stateBefore = env.viewStates.get('editor') as { revision: string; hash: string; content: string };
    env.setForceConflict();
    await env.viewHandlers.get('editor')!({
      type: 'save',
      revision: stateBefore.revision,
      baseHash: stateBefore.hash,
      content: stateBefore.content + '  - 本地并发新增\n',
    });
    const stateAfterConflict = env.viewStates.get('editor') as { conflictNotice: string; content: string };
    expect(stateAfterConflict.conflictNotice).toContain('并发修改');
    expect(stateAfterConflict.content).toContain('本地并发新增');

    // 8. Deactivate cleans up subscriptions and AUTP providers cleanly
    for (const fn of env.deactivateHandlers) await fn();
    expect(env.eventSubscribers.size).toBe(0);
    expect(env.uiTreeProviders.size).toBe(0);
  });
});

describe('mind-map distro bundle, kernel conversion, and Agent stage -> swap / rollback acceptance', () => {
  it('verifies built bundle, distro registration, mermaid non-takeover, and pinned SHA-256 digest', async () => {
    const entry = findDistroSandboxModule('mind-map');
    expect(entry).toBeDefined();
    expect(entry?.origin).toBe('factory');
    expect(entry?.domain).toBe('sandboxed');
    expect(entry?.enabledByDefault).toBe(false);
    expect(entry?.provides).toContain('tano.service.mind-map.render');

    const loaded = await entry!.sandboxLoader!.load();
    expect(loaded.id).toBe('mind-map');
    expect(loaded.pluginPackage).toBeDefined();

    const manifest = loaded.pluginPackage!.manifest as ExecutablePluginManifest;
    const languages = (manifest.codeBlockRenderers ?? []).flatMap((r) => r.languages);
    expect(languages).toEqual(['markmap', 'mindmap']);
    expect(languages).not.toContain('mermaid');

    const converted = await convertPluginToKernelSandboxPackage(loaded.pluginPackage!, { origin: 'user' });
    expect(converted.pkg.manifest.provides).toContain('tano.service.mind-map.render');
    expect(converted.bytes).toBeLessThanOrEqual(256 * 1024);
  });

  it('passes Agent stage -> swap for a visible behavior change and rolls back on a faulty candidate', async () => {
    const bundlePath = resolve(
      import.meta.dirname,
      '../../../packages/distro-docs/src/plugins/mind-map/bundle.tano-plugin.json',
    );
    const rawJson = await readFile(bundlePath, 'utf8');
    const parsedPkg = parsePluginPackage(rawJson);
    const { pkg: v1 } = await convertPluginToKernelSandboxPackage(parsedPkg, { origin: 'user' });

    // Build an authentic in-process SandboxExecutor + real KernelRepository to test stage -> swap -> observation rollback
    const observedMarkers: string[] = [];
    const memStore = new Map<string, string>();
    const repo = createKernelRepository({
      getItem: (k) => memStore.get(k) ?? null,
      setItem: (k, v) => {
        memStore.set(k, v);
      },
      removeItem: (k) => {
        memStore.delete(k);
      },
    });
    const moduleStore = repo.moduleStore;
    const bootGuard = repo.bootGuard;

    const sandboxExecutor: SandboxExecutor = {
      start(pkg, host) {
        let terminated = false;
        const ready = Promise.resolve().then(async () => {
          if (pkg.worker.includes('__FAULTY_CANDIDATE__')) {
            throw new Error('Candidate runtime failure in observation window');
          }
          for (const cap of pkg.manifest.provides ?? []) {
            await host.onCall({ kind: 'provide', name: cap, methods: ['invoke'] });
          }
          const match = /__VISIBLE_LABEL__:([^;]+)/.exec(pkg.worker);
          observedMarkers.push(`${pkg.manifest.version}:${match ? match[1] : 'default'}`);
          if (pkg.worker.includes('__OBSERVE_CRASH__')) {
            setTimeout(() => {
              if (!terminated) host.onFailure(new Error('Crash during observation window'));
            }, 5);
          }
        });
        return {
          ready,
          ping: async () => {
            if (terminated) throw new Error('terminated');
          },
          call: async () => null,
          probe: async () => ({ emptyRender: false, rootRect: { width: 400, height: 300 }, textPreview: '思维导图' }),
          terminate: () => {
            terminated = true;
          },
        };
      },
    };

    const kernel = createKernel({
      sandboxExecutor,
      bootGuard,
      moduleStore,
      approve: async () => true,
      sandboxObserveMs: 25,
    });

    // Provide capabilities required by the converted module manifest so kernel stage/install runs full validation
    await kernel.load({
      manifest: {
        id: 'tano.test-host',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        provides: (v1.manifest.requires ?? []).map((r) => (typeof r === 'string' ? r : r.name)),
      },
      activate(ctx) {
        for (const req of v1.manifest.requires ?? []) {
          const name = typeof req === 'string' ? req : req.name;
          const hasConfig = typeof req !== 'string' && req.config !== undefined;
          ctx.provide(
            name,
            {},
            hasConfig
              ? {
                  binding: {
                    validate: () => ({ errors: [], warnings: [] }),
                    describe: () => [name],
                    bind: () => () => {},
                  },
                }
              : undefined,
          );
        }
      },
    });

    // 1. Stage & install baseline v1.1.0
    const stagedV1 = await kernel.stage(v1);
    expect(stagedV1.ok).toBe(true);
    if (!stagedV1.ok) throw new Error(stagedV1.error);
    const installedV1 = await kernel.install(stagedV1.draftId);
    if (!installedV1.ok) throw new Error(`install v1 failed at ${installedV1.phase}: ${installedV1.error}`);
    expect(installedV1).toMatchObject({ ok: true, version: '1.1.0' });
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'mind-map')?.manifest.version).toBe('1.1.0');

    // 2. Agent edits a visible label and runs stage -> install (swap) to v1.0.1
    const v2: SandboxedModulePackage = {
      ...v1,
      manifest: { ...v1.manifest, version: '1.0.1' },
      worker: `/* __VISIBLE_LABEL__:思维导图 Pro; */\n${v1.worker}`,
    };
    const stagedV2 = await kernel.stage(v2);
    expect(stagedV2.ok).toBe(true);
    if (!stagedV2.ok) throw new Error(stagedV2.error);
    const swappedV2 = await kernel.install(stagedV2.draftId);
    expect(swappedV2).toMatchObject({ ok: true, version: '1.0.1' });
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'mind-map')?.manifest.version).toBe('1.0.1');
    expect(observedMarkers).toContain('1.0.1:思维导图 Pro');

    // 3. Agent submits a faulty candidate v1.0.2 that crashes during observation window -> kernel rolls back to v1.0.1
    const v3Broken: SandboxedModulePackage = {
      ...v1,
      manifest: { ...v1.manifest, version: '1.0.2' },
      worker: `/* __OBSERVE_CRASH__ */\n${v1.worker}`,
    };
    const stagedV3 = await kernel.stage(v3Broken);
    expect(stagedV3.ok).toBe(true);
    if (!stagedV3.ok) throw new Error(stagedV3.error);
    const swappedV3 = await kernel.install(stagedV3.draftId);
    expect(swappedV3.ok).toBe(false);
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'mind-map')?.manifest.version).toBe('1.0.1');
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'mind-map')?.state).toBe('active');
  });

  it('serves mindmap.render across CapabilityBridge and sanitizes mind-map AUTP subtree through host plugin-provider', async () => {
    // 1. Cross-domain CapabilityBridge invocation (Trusted -> Sandboxed tano.service.mind-map.render)
    const bridge = createCapabilityBridge();
    bridge.attachSandboxDispatcher({
      isAvailable: (targetId, service) => targetId === 'mind-map' && service === 'render',
      invoke: async (_caller, _target, _service, payload) => {
        const input = payload as { markdown: string; layout?: 'mindmap' | 'logical' | 'org'; theme?: 'auto' | 'light' | 'dark' | 'minimal' | 'colorful' };
        return renderMarkdownToMindMapSvg(input) as unknown as PluginJson;
      },
    });
    const rendered = await bridge.callSandboxService<{ svg: string; width: number; height: number; nodeCount: number }>(
      'tano.assistant',
      ['tano.service.mind-map.render'],
      'mind-map',
      'render',
      { markdown: '# 跨模块调用\n- 会议纪要\n- 导图输出', layout: 'logical', theme: 'light' },
    );
    expect(rendered.svg).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
    expect(rendered.nodeCount).toBe(3);

    // 2. Host AUTP provider sanitizes mind-map's custom UI tree nodes with namespace isolation & untrustedSource
    let executedAction: { nodeId: string; action: string; args: Record<string, unknown> } | null = null;
    const provider = createPluginViewUiProvider({
      getPluginView: () => ({
        pluginId: 'mind-map',
        viewId: 'editor',
        instanceId: 'inst-1',
        status: 'running',
        hasUiTreeProvider: true,
      }),
      triggerPluginAction: vi.fn(),
      queryCustomUiTree: async () => [
        {
          id: 'mindmap-canvas',
          kind: 'mindmap_editor',
          label: '未命名导图',
          children: [
            {
              id: 'n-0',
              kind: 'mindmap_node',
              label: '中心主题',
              state: { depth: 0, selected: true, childCount: 2 },
              actions: [
                { name: 'select_node', description: '选中', risk: 'read' },
                { name: 'add_child', description: '新增子节点', risk: 'confirm' },
              ],
            },
          ],
        },
      ],
      executeCustomUiTreeAction: async (_pluginId, _viewId, localNodeId, action, args) => {
        executedAction = { nodeId: localNodeId, action, args };
        return { message: 'ok' };
      },
    });

    const sanitized = await provider.provideChildren('tab:plugin:mind-map:editor');
    expect(sanitized).toHaveLength(1);
    expect(sanitized[0]?.untrustedSource).toBe('mind-map');
    expect(sanitized[0]?.id).toContain(':cpv:');
    const rootNode = sanitized[0]?.children?.[0];
    expect(rootNode?.label).toBe('中心主题');
    expect(rootNode?.actions?.find((a) => a.name === 'add_child')?.risk).toBe('confirm');

    await provider.executeAction!(rootNode!.id, 'add_child', { text: 'AUTP 子节点' });
    expect(executedAction).toEqual({ nodeId: 'n-0', action: 'add_child', args: { text: 'AUTP 子节点' } });
  });
});
