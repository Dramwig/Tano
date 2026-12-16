// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createKernel,
  KERNEL_ABI_VERSION,
  type SandboxExecutor,
  type SandboxInstance,
} from '@tano.page/kernel';
import { createKernelRepository } from '@tano.page/kernel/dom';
import {
  parsePluginManifest,
  parsePluginPackage,
  type ExecutablePluginManifest,
  type PluginJson,
  type Workspace,
} from '@tano.page/protocol';
import type { PluginEditorDecoration, TanoPluginApi } from '@tano.page/workbench/plugin-sdk';
import { PluginExecutionHost } from '../../../packages/workbench/src/plugins/host';
import { PluginPackageCache } from '../../../packages/workbench/src/plugins/catalog/packages';
import { convertPluginToKernelSandboxPackage } from '../../../packages/workbench/src/plugins/runtime/kernel-plugin-bridge';
import type { InstalledObjectPlugin } from '../../../packages/workbench/src/plugins/workspace-plugins';
import {
  buildMissingCitationDecorations,
  extractCitations,
  formatPandocCitation,
  upsertBibliographySection,
} from './citations';
import { formatBibliography } from './formatter';
import {
  compactLibraryForStorage,
  lookupCitations,
  parseBibTeX,
  parseCslJson,
  utf8ByteLength,
  type CslItem,
} from './model';
import { fetchZoteroLibrary, ZoteroApiError } from './zotero-api';
import activate from './main';

const SAMPLE_BIBTEX = `
@string{acl = "Proceedings of ACL"}
@comment{This comment block should be ignored}
@preamble{"ignored preamble"}

@article{zhang2024rag,
  author = {张三 and 欧阳修 and 李四 and 王小明},
  title = {面向中文科研写作的检索增强生成综述},
  journal = {计算机学报},
  year = {2024},
  volume = {47},
  number = {3},
  pages = {512--530},
  doi = {https://doi.org/10.11897/SP.J.1016.2024.00512}
}

@inproceedings{vaswani2017attention,
  author = {Vaswani, Ashish and Shazeer, Noam and Parmar, Niki and Uszkoreit, Jakob},
  title = {Attention Is All You Need},
  booktitle = {Advances in {Neural} Information Processing Systems},
  year = {2017},
  publisher = {Curran Associates},
  address = {Long Beach, CA},
  pages = {5998--6008},
  doi = {10.48550/arXiv.1706.03762}
}

@book{knuth1997art,
  author = {Donald E. Knuth},
  title = {The Art of Computer Programming, Vol. 1},
  publisher = {Addison-Wesley},
  address = {Reading, MA},
  year = {1997}
}

@phdthesis{li2023thesis,
  author = {李, 明},
  title = {多智能体文档协作系统关键技术研究},
  school = {清华大学},
  address = {北京},
  year = {2023}
}

@online{zotero2026api,
  author = {{Zotero Project}},
  title = {Zotero Web API v3 Documentation},
  organization = {Zotero},
  date = {2026-01-15},
  urldate = {2026-12-11},
  url = {https://www.zotero.org/support/dev/web_api/v3/start}
}

@article{missingFieldsEntry,
  title = {An Entry Without Author or Year or Venue},
  journaltitle = acl # " Findings"
}
`;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('BibTeX & CSL-JSON parsing', () => {
  it('parses Chinese authors, multi-authors, braced corporate authors, macros, and missing fields', () => {
    const res = parseBibTeX(SAMPLE_BIBTEX);
    expect(res.format).toBe('bibtex');
    expect(res.items).toHaveLength(6);

    const zh = res.items.find((item) => item.id === 'zhang2024rag')!;
    expect(zh.type).toBe('article-journal');
    expect(zh.author).toEqual([
      { literal: '张三' },
      { literal: '欧阳修' },
      { literal: '李四' },
      { literal: '王小明' },
    ]);
    expect(zh.DOI).toBe('10.11897/sp.j.1016.2024.00512');
    expect(zh.page).toBe('512-530');

    const conf = res.items.find((item) => item.id === 'vaswani2017attention')!;
    expect(conf.type).toBe('paper-conference');
    expect(conf.title).toBe('Attention Is All You Need');
    expect(conf['container-title']).toBe('Advances in Neural Information Processing Systems');
    expect(conf.author).toHaveLength(4);
    expect(conf.author![0]).toEqual({ family: 'Vaswani', given: 'Ashish' });

    const thesis = res.items.find((item) => item.id === 'li2023thesis')!;
    expect(thesis.type).toBe('thesis');
    expect(thesis.author).toEqual([{ family: '李', given: '明' }]);
    expect(thesis.genre).toBe('博士学位论文');

    const web = res.items.find((item) => item.id === 'zotero2026api')!;
    expect(web.type).toBe('webpage');
    expect(web.author).toEqual([{ literal: 'Zotero Project' }]);
    expect(web.accessed).toEqual({ 'date-parts': [[2026, 12, 11]] });

    const sparse = res.items.find((item) => item.id === 'missingFieldsEntry')!;
    expect(sparse.author).toBeUndefined();
    expect(sparse.issued).toBeUndefined();
    expect(sparse['container-title']).toBe('Proceedings of ACL Findings');
  });

  it('decodes LaTeX diacritics and parses CSL-JSON arrays and wrapped objects', () => {
    const latexBib = `@article{muller2022, author = {M{\\"u}ller, Ren{\\'e} and others}, title = {Caf{\\'e} \\& Na{\\"i}ve Systems}, year = {2022}}`;
    const bibRes = parseBibTeX(latexBib);
    expect(bibRes.items[0]!.title).toBe('Café & Naïve Systems');
    expect(bibRes.items[0]!.author).toEqual([
      { family: 'Müller', given: 'René' },
      { literal: 'others' },
    ]);

    const cslInput = JSON.stringify({
      items: [
        {
          'citation-key': 'chen2025llm',
          type: 'article-journal',
          title: '大语言模型评测方法',
          author: [{ literal: '陈敏' }, { family: '周', given: '浩' }],
          issued: { 'date-parts': [[2025, 4]] },
          'container-title': '软件学报',
          DOI: '10.13328/j.cnki.jos.007001',
        },
        {
          type: 'webpage',
          title: 'Minimal CSL Record Without Id',
        },
      ],
    });
    const cslRes = parseCslJson(cslInput);
    expect(cslRes.items).toHaveLength(2);
    expect(cslRes.items[0]!.id).toBe('chen2025llm');
    expect(cslRes.items[1]!.id).toBeTruthy();
    expect(cslRes.items[1]!.author).toBeUndefined();
  });

  it('compacts oversized libraries safely below the 256 KiB storage ceiling', () => {
    const bigItems: CslItem[] = Array.from({ length: 400 }, (_, i) => ({
      id: `paper${i}`,
      type: 'article-journal',
      title: `Long Research Paper Title Number ${i} Covering Distributed Knowledge Systems`,
      author: [{ family: 'Author', given: `Given${i}` }],
      issued: { 'date-parts': [[2020 + (i % 6)]] },
      'container-title': 'Journal of Systems Research',
      abstract: 'A'.repeat(1200),
      note: 'B'.repeat(400),
    }));

    const budget = 180 * 1024;
    const compacted = compactLibraryForStorage(
      bigItems,
      { source: 'workspace-file', updatedAt: '2026-12-11T00:00:00Z' },
      budget,
    );
    expect(compacted.compaction).not.toBe('full');
    expect(utf8ByteLength(JSON.stringify(compacted))).toBeLessThanOrEqual(budget);

    const tinyBudget = 4096;
    const truncated = compactLibraryForStorage(
      bigItems,
      { source: 'workspace-file', updatedAt: '2026-12-11T00:00:00Z' },
      tinyBudget,
    );
    expect(truncated.compaction).toBe('truncated');
    expect(truncated.items.length).toBeLessThan(bigItems.length);
    expect(utf8ByteLength(JSON.stringify(truncated))).toBeLessThanOrEqual(tinyBudget);
  });
});

describe('Pandoc citekey extraction & UTF-16 offsets', () => {
  it('extracts single, multi, and locator citations while ignoring emails, code blocks, inline code, math, links, and frontmatter', () => {
    const md = [
      '---',
      'title: 测试 [@frontmatterIgnored]',
      'author: alice@example.com',
      '---',
      '',
      '联系作者 alice@example.com 或 [bob@example.org] 不应被识别。',
      '行内代码 `[@inlineCodeKey]` 与双反引号 ``[@doubleTick]`` 应跳过。',
      '数学公式 $a[@inlineMath]$ 与 $$\\sum [@displayMath]$$ 应跳过。',
      'Markdown 链接 [@linkText](https://example.com/@user) 和 [[@wikiLink]] 应跳过。',
      '',
      '```markdown',
      '代码块里的 [@fencedKey] 和 [@secondFence; @thirdFence] 必须跳过。',
      '```',
      '',
      '~~~text',
      '波浪线围栏 [@tildeKey] 也必须跳过。',
      '~~~',
      '',
      '正文首次引用 🔬 [@zhang2024rag]，随后多条引用 [参见 @vaswani2017attention, p. 3; -@knuth1997art]，再次引用 [@zhang2024rag]。',
      '缺失引用 [@unknown_2026] 需要精确 UTF-16 偏移。',
      '',
      '<!-- tano:bibliography -->',
      '[1] 旧参考文献区里的 [@bibInternal] 应跳过。',
      '<!-- /tano:bibliography -->',
    ].join('\n');

    const res = extractCitations(md);
    expect(res.orderedCitekeys).toEqual([
      'zhang2024rag',
      'vaswani2017attention',
      'knuth1997art',
      'unknown_2026',
    ]);
    expect(res.occurrences).toHaveLength(5);

    // Verify exact UTF-16 slices even after emoji surrogate pairs (🔬 is 2 UTF-16 code units)
    for (const occ of res.occurrences) {
      expect(md.slice(occ.from, occ.to)).toBe(occ.raw);
      expect(occ.raw.endsWith(`@${occ.citekey}`)).toBe(true);
    }

    const byKey = new Map(parseBibTeX(SAMPLE_BIBTEX).items.map((item) => [item.id, item]));
    const decorations = buildMissingCitationDecorations(res.occurrences, byKey, 'open-library');
    expect(decorations).toHaveLength(1);
    expect(md.slice(decorations[0]!.from, decorations[0]!.to)).toBe('@unknown_2026');
    expect(decorations[0]!.tone).toBe('warning');
  });

  it('formats Pandoc single and multi citations cleanly', () => {
    expect(formatPandocCitation(['zhang2024rag'])).toBe('[@zhang2024rag]');
    expect(formatPandocCitation(['a', '@b', 'a'])).toBe('[@a; @b]');
  });
});

describe('Bibliography formatting snapshots (GB/T 7714-2015 & APA 7)', () => {
  const parsed = parseBibTeX(SAMPLE_BIBTEX).items;

  it('formats all 5 publication types in GB/T 7714-2015 sequential numeric style', () => {
    const result = formatBibliography(parsed, 'gb-t-7714-2015');
    expect(result.style).toBe('gb-t-7714-2015');
    expect(result.entries.map((e) => e.text)).toEqual([
      '[1] 张三, 欧阳修, 李四, 等. 面向中文科研写作的检索增强生成综述[J]. 计算机学报, 2024, 47(3): 512-530. DOI:10.11897/sp.j.1016.2024.00512.',
      '[2] VASWANI A, SHAZEER N, PARMAR N, et al. Attention Is All You Need[C]//Advances in Neural Information Processing Systems. Long Beach, CA: Curran Associates, 2017: 5998-6008. DOI:10.48550/arxiv.1706.03762.',
      '[3] KNUTH D E. The Art of Computer Programming, Vol. 1[M]. Reading, MA: Addison-Wesley, 1997.',
      '[4] 李明. 多智能体文档协作系统关键技术研究[D]. 北京: 清华大学, 2023.',
      '[5] Zotero Project. Zotero Web API v3 Documentation[EB/OL]. Zotero. (2026-01-15)[2026-12-11]. https://www.zotero.org/support/dev/web_api/v3/start.',
      '[6] An Entry Without Author or Year or Venue[J]. Proceedings of ACL Findings.',
    ]);
  });

  it('formats all 5 publication types in APA 7 style', () => {
    const result = formatBibliography(parsed, 'apa-7', { sort: 'appearance' });
    expect(result.style).toBe('apa-7');
    expect(result.entries.map((e) => e.text)).toEqual([
      '张三、欧阳修、李四、王小明. (2024). 面向中文科研写作的检索增强生成综述. *计算机学报*, *47*(3), 512-530. https://doi.org/10.11897/sp.j.1016.2024.00512',
      'Vaswani, A., Shazeer, N., Parmar, N., & Uszkoreit, J. (2017). Attention Is All You Need. In *Advances in Neural Information Processing Systems* (pp. 5998-6008). Curran Associates. https://doi.org/10.48550/arxiv.1706.03762',
      'Knuth, D. E. (1997). *The Art of Computer Programming, Vol. 1*. Addison-Wesley.',
      '李明. (2023). *多智能体文档协作系统关键技术研究* [博士学位论文, 清华大学].',
      'Zotero Project. (2026-01-15). *Zotero Web API v3 Documentation*. Zotero. Retrieved 2026-12-11, from https://www.zotero.org/support/dev/web_api/v3/start',
      'An Entry Without Author or Year or Venue. (n.d.). *Proceedings of ACL Findings*.',
    ]);
  });
});

describe('Bibliography section idempotence', () => {
  it('inserts bibliography once, is idempotent on repeat, and only replaces between markers', () => {
    const original = '# 引言\n\n参见 [@zhang2024rag]。\n';
    const first = upsertBibliographySection(original, '[1] 第一版参考文献');
    expect(first.changed).toBe(true);
    expect(first.replacedExisting).toBe(false);
    expect(first.content).toContain('<!-- tano:bibliography -->\n[1] 第一版参考文献\n<!-- /tano:bibliography -->');

    // Second run with identical body is a no-op
    const second = upsertBibliographySection(first.content, '[1] 第一版参考文献');
    expect(second.changed).toBe(false);
    expect(second.content).toBe(first.content);

    // Surroundings after marker are preserved when updating bibliography body
    const withAfterword = `${first.content}\n## 附录\n\n此处内容不得被修改。\n`;
    const third = upsertBibliographySection(withAfterword, '[1] 第二版参考文献\n\n[2] 新增文献');
    expect(third.changed).toBe(true);
    expect(third.replacedExisting).toBe(true);
    expect(third.content).toContain('# 引言\n\n参见 [@zhang2024rag]。');
    expect(third.content).toContain('<!-- tano:bibliography -->\n[1] 第二版参考文献\n\n[2] 新增文献\n<!-- /tano:bibliography -->');
    expect(third.content).toContain('## 附录\n\n此处内容不得被修改。');

    // Markers inside fenced code blocks must not be treated as real bibliography section
    const withFencedMarkers = '```html\n<!-- tano:bibliography -->\n示例\n<!-- /tano:bibliography -->\n```\n';
    const fencedResult = upsertBibliographySection(withFencedMarkers, '[1] 真实文献');
    expect(fencedResult.replacedExisting).toBe(false);
    expect(fencedResult.content).toContain('```html\n<!-- tano:bibliography -->\n示例\n<!-- /tano:bibliography -->\n```');

    // Milkdown rich-editor escaped brackets (`\[1]`, `\[J]`) stay idempotent
    const milkdownEscaped = [
      '# 引言',
      '',
      '参见 \\[@zhang2024rag]。',
      '',
      '<!-- tano:bibliography -->',
      '',
      '\\[1] 张三. 标题\\[J]. 期刊, 2024.',
      '',
      '<!-- /tano:bibliography -->',
      '',
    ].join('\n');
    expect(extractCitations(milkdownEscaped).orderedCitekeys).toEqual(['zhang2024rag']);
    expect(upsertBibliographySection(milkdownEscaped, '[1] 张三. 标题[J]. 期刊, 2024.').changed).toBe(false);
  });
});

describe('Zotero Web API v3 client (mocked connections.request)', () => {
  it('paginates across pages, skips attachments/notes, and extracts Better BibTeX citation keys', async () => {
    const requestedPaths: string[] = [];
    const request = vi.fn(async (_origin: string, req: { path: string }) => {
      requestedPaths.push(req.path);
      if (req.path.includes('start=0')) {
        return {
          status: 200,
          contentType: 'application/json' as const,
          body: JSON.stringify([
            {
              key: 'ITEM001',
              data: {
                key: 'ITEM001',
                itemType: 'journalArticle',
                title: 'Paged Paper One',
                creators: [{ creatorType: 'author', firstName: 'Ada', lastName: 'Lovelace' }],
                date: '2024-05-01',
                publicationTitle: 'Computing Journal',
                DOI: '10.1000/one',
                extra: 'Citation Key: lovelace2024paged\nOther: value',
              },
            },
            {
              key: 'ATT001',
              data: { key: 'ATT001', itemType: 'attachment', title: 'Full Text PDF' },
            },
          ]),
        };
      }
      return {
        status: 200,
        contentType: 'application/json' as const,
        body: JSON.stringify([
          {
            key: 'ITEM002',
            data: {
              key: 'ITEM002',
              itemType: 'conferencePaper',
              title: 'Paged Paper Two',
              creators: [{ creatorType: 'author', name: '王芳' }],
              date: '2025',
              proceedingsTitle: 'ICML 2025',
              citationKey: 'wang2025icml',
            },
          },
        ]),
      };
    });

    const result = await fetchZoteroLibrary(
      { request },
      { libraryType: 'groups', libraryId: '424242', collectionKey: 'COLL2026', pageSize: 2 },
    );

    expect(requestedPaths).toEqual([
      '/groups/424242/collections/COLL2026/items/top?v=3&format=json&limit=2&start=0',
      '/groups/424242/collections/COLL2026/items/top?v=3&format=json&limit=2&start=2',
    ]);
    expect(result.pagesFetched).toBe(2);
    expect(result.skippedCount).toBe(1);
    expect(result.truncated).toBe(false);
    expect(result.items.map((item) => item.id)).toEqual(['lovelace2024paged', 'wang2025icml']);
    expect(result.items[0]!.DOI).toBe('10.1000/one');
    expect(result.items[1]!.author).toEqual([{ literal: '王芳' }]);
  });

  it.each([
    [401, 'AUTH_ERROR', false],
    [403, 'AUTH_ERROR', false],
    [404, 'NOT_FOUND', false],
    [429, 'RATE_LIMITED', true],
    [503, 'UPSTREAM_ERROR', true],
  ] as const)('maps HTTP %d to structured ZoteroApiError(%s)', async (status, expectedCode, retryable) => {
    const request = vi.fn(async () => ({
      status,
      contentType: 'text/plain' as const,
      body: 'error body',
    }));
    await expect(
      fetchZoteroLibrary({ request }, { libraryType: 'users', libraryId: '12345' }),
    ).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof ZoteroApiError &&
        error.code === expectedCode &&
        error.status === status &&
        error.retryable === retryable
      );
    });
  });

  it('rejects invalid libraryId before issuing network requests', async () => {
    const request = vi.fn();
    await expect(
      fetchZoteroLibrary({ request }, { libraryType: 'users', libraryId: 'not-a-number' }),
    ).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
    expect(request).not.toHaveBeenCalled();
  });
});

describe('Worker runtime integration (import, citations, paper object, Agent tools, unload)', () => {
  function createMockTano(options?: {
    docContent?: string;
    researchEnabled?: boolean;
  }) {
    let docContent = options?.docContent ?? '# 论文草稿\n\n参考 [@zhang2024rag] 与 [@missingKey]。\n';
    let docHash = 'hash-v1';
    const researchEnabled = options?.researchEnabled ?? true;
    const storageMap = new Map<string, unknown>();
    const createdObjects: { id: string; type: string; name: string; description: string; archived: boolean; properties: Record<string, unknown> }[] = [];
    const attachmentsWritten: { name: string; contentBase64: string; mimeType?: string }[] = [];
    const decorationsByFile = new Map<string, PluginEditorDecoration[]>();
    const commands = new Map<string, (ctx?: { fileId?: string; workspaceId: string }) => unknown>();
    const viewHandlers = new Map<string, (msg: PluginJson) => unknown>();
    const services = new Map<string, (payload: PluginJson, caller: { pluginId: string }) => unknown>();
    const tools = new Map<string, (args: Record<string, unknown>, ctx: { workspaceId: string; activeFileId?: string }) => unknown>();
    const contexts = new Map<string, (query: string, ctx: { workspaceId: string; activeFileId?: string }) => unknown>();
    const viewStates = new Map<string, PluginJson>();
    let deactivateCb: (() => void | Promise<void>) | undefined;
    const toasts: { message: string; tone?: string }[] = [];
    const pickQueue: (string | null)[] = [];
    const settingsState: Record<string, unknown> = {
      'format.default-style': 'gb-t-7714-2015',
      'format.enable-decorations': true,
    };

    const bibBytes = new TextEncoder().encode(SAMPLE_BIBTEX);

    const api = {
      context: vi.fn(async () => ({
        workspaceId: 'ws-test',
        pluginId: 'zotero-citations',
        settings: { ...settingsState },
      })),
      settings: {
        get: vi.fn(async (key?: string) => (key ? settingsState[key] : { ...settingsState })),
        set: vi.fn(async (key: string, value: unknown) => {
          settingsState[key] = value;
        }),
        onDidChange: vi.fn(() => () => {}),
      },
      hostInfo: vi.fn(async () => ({
        coreVersion: '0.20.0',
        apiVersion: '1',
        platform: 'web' as const,
        capabilities: ['settings.sdk'],
      })),
      lifecycle: {
        onDeactivate: vi.fn((cb: () => void | Promise<void>) => {
          deactivateCb = cb;
          return () => {};
        }),
      },
      assets: { list: vi.fn(async () => []), read: vi.fn() },
      attachments: {
        read: vi.fn(async (_fileId: string, offset = 0) => {
          const slice = bibBytes.subarray(offset, offset + 18000);
          const chunk = btoa(String.fromCharCode(...slice));
          return {
            path: 'references/library.bib',
            revision: 'rev-1',
            offset,
            total: bibBytes.length,
            chunk,
          };
        }),
        write: vi.fn(async (req: { name: string; contentBase64: string; mimeType?: string }) => {
          attachmentsWritten.push(req);
          return { path: `assets/${req.name}`, name: req.name, image: false, url: `assets/${req.name}` };
        }),
      },
      documents: {
        list: vi.fn(async () => [{ id: 'doc001', name: 'paper.md', path: 'paper.md', readOnly: false }]),
        query: vi.fn(),
        search: vi.fn(),
        read: vi.fn(async () => ({ id: 'doc001', path: 'paper.md', content: docContent, hash: docHash })),
        write: vi.fn(async (_id: string, content: string) => {
          docContent = content;
          docHash = `hash-${Date.now()}`;
          return { id: 'doc001', hash: docHash, status: 'saved' as const };
        }),
        edit: vi.fn(async (_id: string, edits: { from: number; to: number; insert: string }[]) => {
          let next = docContent;
          for (const edit of [...edits].reverse()) {
            next = next.slice(0, edit.from) + edit.insert + next.slice(edit.to);
          }
          docContent = next;
          docHash = `hash-${Date.now()}`;
          return { id: 'doc001', hash: docHash, status: 'applied' as const };
        }),
        create: vi.fn(),
        move: vi.fn(),
        trash: vi.fn(),
        open: vi.fn(),
        frontmatter: { read: vi.fn(), update: vi.fn() },
      },
      editor: {
        active: vi.fn(async () => ({
          fileId: 'doc001',
          path: 'paper.md',
          mode: 'rich' as const,
          readOnly: false,
          selection: { from: docContent.length, to: docContent.length, empty: true },
          selectedText: '',
          hash: docHash,
        })),
        insert: vi.fn(async (text: string) => {
          docContent += text;
          docHash = `hash-${Date.now()}`;
          return { fileId: 'doc001', hash: docHash, status: 'applied' as const };
        }),
        replaceSelection: vi.fn(),
        setDecorations: vi.fn(async (fileId: string, decorations: PluginEditorDecoration[]) => {
          decorationsByFile.set(fileId, decorations);
        }),
        clearDecorations: vi.fn(async (fileId?: string) => {
          if (fileId) decorationsByFile.delete(fileId);
          else decorationsByFile.clear();
        }),
      },
      objects: {
        list: vi.fn(async () => []),
        query: vi.fn(async (opts?: { type?: string; properties?: Record<string, unknown> }) => {
          const matched = createdObjects
            .filter((obj) => (!opts?.type || obj.type === opts.type))
            .filter((obj) =>
              Object.entries(opts?.properties ?? {}).every(([k, v]) => obj.properties[k] === v),
            )
            .map((obj) => ({ id: obj.id, object: { version: 1 as const, ...obj }, hash: 'obj-hash' }));
          return { items: matched, total: matched.length };
        }),
        read: vi.fn(),
        create: vi.fn(async (input: { type: string; name: string; description: string; archived: boolean; properties: Record<string, unknown> }) => {
          if (!researchEnabled && input.type === 'research.paper') {
            throw new Error('类型 research.paper 未启用，请先注册对应领域插件；原文件已保留');
          }
          const created = { id: `obj${createdObjects.length + 1}`, version: 1 as const, ...input };
          createdObjects.push(created);
          return created;
        }),
        update: vi.fn(),
      },
      relations: { list: vi.fn(async () => []), query: vi.fn(), add: vi.fn(), remove: vi.fn() },
      storage: {
        get: vi.fn(async (key: string) => storageMap.get(key) ?? null),
        set: vi.fn(async (key: string, value: unknown) => {
          storageMap.set(key, value);
        }),
        remove: vi.fn(async (key: string) => {
          storageMap.delete(key);
        }),
        usage: vi.fn(async () => ({ used: 0, limit: 256 * 1024 })),
      },
      network: { get: vi.fn() },
      connections: { request: vi.fn() },
      native: { invoke: vi.fn() },
      commands: {
        register: vi.fn(async (id: string, handler: (ctx?: { fileId?: string; workspaceId: string }) => unknown) => {
          commands.set(id, handler);
        }),
      },
      views: {
        setHeader: vi.fn(async () => {}),
        render: vi.fn(async () => {}),
        renderCustom: vi.fn(async (id: string, state: PluginJson) => {
          viewStates.set(id, state);
        }),
        open: vi.fn(async () => {}),
        onAction: vi.fn(() => () => {}),
        onMessage: vi.fn((id: string, handler: (msg: PluginJson) => unknown) => {
          viewHandlers.set(id, handler);
          return () => {};
        }),
      },
      ui: {
        pick: vi.fn(async () => pickQueue.shift() ?? null),
        prompt: vi.fn(async () => ''),
        confirm: vi.fn(async () => true),
        toast: vi.fn(async (message: string, tone?: string) => {
          toasts.push({ message, tone });
        }),
        setStatusBar: vi.fn(async () => {}),
        removeStatusBar: vi.fn(async () => {}),
      },
      ai: { complete: vi.fn(), structured: vi.fn() },
      assistant: {
        registerTool: vi.fn(async (name: string, handler: (args: Record<string, unknown>, ctx: { workspaceId: string; activeFileId?: string }) => unknown) => {
          tools.set(name, handler);
        }),
        registerContextProvider: vi.fn(async (id: string, handler: (query: string, ctx: { workspaceId: string; activeFileId?: string }) => unknown) => {
          contexts.set(id, handler);
        }),
      },
      services: {
        register: vi.fn(async (name: string, handler: (payload: PluginJson, caller: { pluginId: string }) => unknown) => {
          services.set(name, handler);
        }),
        call: vi.fn(),
        available: vi.fn(async () => false),
      },
      events: { subscribe: vi.fn(() => () => {}) },
      notify: vi.fn(async () => {}),
    } as unknown as TanoPluginApi;

    return {
      api,
      getDocContent: () => docContent,
      decorationsByFile,
      commands,
      viewHandlers,
      services,
      tools,
      contexts,
      viewStates,
      createdObjects,
      attachmentsWritten,
      toasts,
      pickQueue,
      storageMap,
      deactivate: async () => {
        await deactivateCb?.();
      },
    };
  }

  it('imports .bib via header-file, inserts multi-citations, generates bibliography, sets decorations, creates deduplicated research.paper, exposes Agent tools/context, and cleans up on deactivate', async () => {
    const env = createMockTano();
    await activate(env.api);

    // 1. Header file import (<= 400 KiB saves via attachments.write)
    const libHandler = env.viewHandlers.get('library')!;
    const encoded = btoa(String.fromCharCode(...new TextEncoder().encode(SAMPLE_BIBTEX)));
    await libHandler({ type: 'header-file-start', action: 'import', name: 'refs.bib', transferId: 't1' });
    await libHandler({
      type: 'header-file',
      action: 'import',
      name: 'refs.bib',
      total: atob(encoded).length,
      offset: 0,
      chunk: encoded,
      transferId: 't1',
    });
    expect(env.attachmentsWritten).toHaveLength(1);
    expect(env.attachmentsWritten[0]!.name).toBe('refs.bib');

    // Missing citekey decoration should highlight @missingKey
    const decos = env.decorationsByFile.get('doc001') ?? [];
    expect(decos).toHaveLength(1);
    expect(env.getDocContent().slice(decos[0]!.from, decos[0]!.to)).toBe('@missingKey');

    // 2. Multi-select insert via ui.pick -> [@vaswani2017attention; @knuth1997art]
    env.pickQueue.push('__multi__', 'vaswani2017attention', 'knuth1997art', '__done__');
    await env.commands.get('insert-citation')!({ workspaceId: 'ws-test' });
    expect(env.getDocContent()).toContain('[@vaswani2017attention; @knuth1997art]');

    // 3. Generate bibliography (idempotent)
    await env.commands.get('generate-bibliography')!({ workspaceId: 'ws-test', fileId: 'doc001' });
    const afterFirstBib = env.getDocContent();
    expect(afterFirstBib).toContain('<!-- tano:bibliography -->');
    expect(afterFirstBib).toContain('[1] 张三, 欧阳修, 李四, 等.');
    expect(afterFirstBib).toContain('[2] VASWANI A, SHAZEER N, PARMAR N, et al.');
    expect(afterFirstBib).toContain('[3] KNUTH D E.');

    await env.commands.get('generate-bibliography')!({ workspaceId: 'ws-test', fileId: 'doc001' });
    expect(env.getDocContent()).toBe(afterFirstBib);

    // 4. Create research.paper object and deduplicate by DOI
    const citationsHandler = env.viewHandlers.get('citations')!;
    await citationsHandler({ type: 'create-paper', citekey: 'zhang2024rag' });
    expect(env.createdObjects).toHaveLength(1);
    expect(env.createdObjects[0]).toMatchObject({
      type: 'research.paper',
      name: '面向中文科研写作的检索增强生成综述',
      properties: { year: 2024, doi: '10.11897/sp.j.1016.2024.00512' },
    });
    // Repeat -> deduplicated, still 1 object
    await citationsHandler({ type: 'create-paper', citekey: 'zhang2024rag' });
    expect(env.createdObjects).toHaveLength(1);

    // 5. Agent @文献 context provider & assistant tools
    const ctxResult = (await env.contexts.get('literature')!('', {
      workspaceId: 'ws-test',
      activeFileId: 'doc001',
    })) as { content: string };
    expect(ctxResult.content).toContain('@zhang2024rag');
    expect(ctxResult.content).toContain('@missingKey');

    const searchRes = (await env.tools.get('search_citations')!(
      { query: 'Attention' },
      { workspaceId: 'ws-test' },
    )) as { items: CslItem[]; total: number };
    expect(searchRes.total).toBe(1);
    expect(searchRes.items[0]!.id).toBe('vaswani2017attention');

    const insertRes = (await env.tools.get('insert_citation')!(
      { citekeys: ['li2023thesis'] },
      { workspaceId: 'ws-test' },
    )) as { inserted: string };
    expect(insertRes.inserted).toBe('[@li2023thesis]');
    expect(env.getDocContent()).toContain('[@li2023thesis]');

    // 6. Deactivate clears decorations while leaving Markdown content intact
    const snapshotBeforeDeactivate = env.getDocContent();
    await env.deactivate();
    expect(env.decorationsByFile.size).toBe(0);
    expect(env.getDocContent()).toBe(snapshotBeforeDeactivate);
  });

  it('hides create-paper button gracefully when research.paper object type is absent', async () => {
    const env = createMockTano({ researchEnabled: false });
    await activate(env.api);
    await env.commands.get('open-library')!({ workspaceId: 'ws-test', fileId: 'bib001' });

    await env.viewHandlers.get('citations')!({ type: 'create-paper', citekey: 'zhang2024rag' });
    expect(env.createdObjects).toHaveLength(0);
    const sidebarState = env.viewStates.get('citations') as Record<string, unknown>;
    expect(sidebarState.canCreatePaperObject).toBe(false);
    expect(env.toasts.some((t) => t.message.includes('研究工作台'))).toBe(true);
  });

  it('skips attachments.write with warning when local import exceeds 400 KiB', async () => {
    const env = createMockTano();
    await activate(env.api);
    const oversizedBib = `${SAMPLE_BIBTEX}\n% ${'x'.repeat(420 * 1024)}`;
    const rawBytes = new TextEncoder().encode(oversizedBib);
    const chunkBase64 = btoa(
      Array.from(rawBytes, (b) => String.fromCharCode(b)).join(''),
    );
    await env.viewHandlers.get('library')!({
      type: 'header-file',
      action: 'import',
      name: 'huge.bib',
      total: rawBytes.length,
      offset: 0,
      chunk: chunkBase64,
      transferId: 'big-1',
    });
    expect(env.attachmentsWritten).toHaveLength(0);
    expect(env.toasts.some((t) => t.tone === 'warning' && t.message.includes('400 KiB'))).toBe(true);
    // Items were still parsed & indexed!
    const lookupRes = (await env.services.get('citations.lookup')!(
      { citekey: 'zhang2024rag' },
      { pluginId: 'caller' },
    )) as { items: CslItem[]; total: number };
    expect(lookupRes.total).toBe(1);
  });
});

describe('Cross-module capability test (another module calls citations.format via PluginExecutionHost)', () => {
  function createMemoryStorage(): Storage {
    const map = new Map<string, string>();
    return {
      get length() {
        return map.size;
      },
      clear: () => map.clear(),
      getItem: (key) => map.get(key) ?? null,
      key: (index) => [...map.keys()][index] ?? null,
      removeItem: (key) => {
        map.delete(key);
      },
      setItem: (key, value) => {
        map.set(key, value);
      },
    };
  }

  it('lazily invokes zotero-citations citations.format from a consumer plugin and validates schemas', async () => {
    const storage = createMemoryStorage();
    const cache = new PluginPackageCache(storage);

    const bundleRaw = readFileSync(
      resolve(__dirname, '../../../packages/distro-docs/src/plugins/zotero-citations/bundle.tano-plugin.json'),
      'utf8',
    );
    const providerPkg = parsePluginPackage(bundleRaw);
    const providerManifest = providerPkg.manifest as ExecutablePluginManifest;
    const providerIntegrity = await cache.put(providerPkg);

    const consumerManifest = parsePluginManifest({
      manifestVersion: 2,
      apiVersion: 1,
      id: 'writing-assistant',
      name: '写作辅助消费者',
      version: '1.0.0',
      description: '通过可选依赖调用 zotero-citations 的 citations.format 能力',
      objectTypes: [],
      relationTypes: [],
      permissions: [],
      networkOrigins: [],
      nativeCommands: [],
      commands: [],
      views: [],
      usesServices: [
        { pluginId: 'zotero-citations', service: 'citations.format', optional: true },
      ],
    }) as ExecutablePluginManifest;
    const consumerPkg = parsePluginPackage(
      JSON.stringify({ packageVersion: 1, manifest: consumerManifest, source: '// consumer' }),
    );
    const consumerIntegrity = await cache.put(consumerPkg);

    let consumerReceive: ((msg: unknown) => void) | undefined;
    const consumerSent: Record<string, unknown>[] = [];
    let providerActivations = 0;

    const host = new PluginExecutionHost(
      { call: vi.fn(async () => null) },
      () => {},
      {},
      storage,
      (source, receive) => {
        if (source === '// consumer') {
          consumerReceive = receive;
          queueMicrotask(() => receive({ type: 'ready' }));
          return {
            send: (msg) => consumerSent.push(msg as Record<string, unknown>),
            dispose: () => {},
          };
        }
        providerActivations++;
        queueMicrotask(() => receive({ type: 'ready' }));
        return {
          send: (msg) => {
            const m = msg as {
              type?: string;
              id?: number;
              kind?: string;
              name?: string;
              payload?: { args: { items: CslItem[]; style?: string } };
            };
            if (m.type === 'invoke' && m.kind === 'service' && m.name === 'citations.format') {
              const formatted = formatBibliography(m.payload!.args.items, m.payload!.args.style);
              receive({ type: 'invoked', id: m.id, result: formatted });
            }
          },
          dispose: () => {},
        };
      },
    );

    const workspace: Workspace = {
      id: 'ws-cap',
      name: 'Capability Lab',
      path: 'cap-lab',
      readOnly: false,
      canManageSettings: true,
      files: [],
    };
    const installed: InstalledObjectPlugin[] = [
      {
        manifest: providerManifest,
        enabled: true,
        authorized: true,
        scope: 'workspace',
        rule: { manifest: providerManifest, mode: 'recommended', integrity: providerIntegrity, settings: {} },
      },
      {
        manifest: consumerManifest,
        enabled: true,
        authorized: true,
        scope: 'workspace',
        rule: { manifest: consumerManifest, mode: 'recommended', integrity: consumerIntegrity, settings: {} },
      },
    ];

    host.sync(workspace, installed);
    await vi.waitFor(() => expect(consumerReceive).toBeDefined());
    // Provider stays lazy before first call
    expect(providerActivations).toBe(0);

    // Consumer calls citations.format
    consumerReceive!({
      type: 'call',
      id: 1,
      method: 'services.call',
      params: {
        pluginId: 'zotero-citations',
        service: 'citations.format',
        payload: {
          style: 'apa-7',
          items: [
            {
              id: 'knuth1997art',
              type: 'book',
              title: 'The Art of Computer Programming',
              author: [{ family: 'Knuth', given: 'Donald E.' }],
              issued: { 'date-parts': [[1997]] },
              publisher: 'Addison-Wesley',
            },
          ],
        },
      },
    });

    await vi.waitFor(() =>
      expect(consumerSent.some((msg) => msg.type === 'result' && msg.id === 1)).toBe(true),
    );
    expect(providerActivations).toBe(1);
    const reply = consumerSent.find((msg) => msg.type === 'result' && msg.id === 1)!;
    expect(reply.error).toBeUndefined();
    expect(reply.result).toEqual({
      style: 'apa-7',
      text: 'Knuth, D. E. (1997). *The Art of Computer Programming*. Addison-Wesley.',
      entries: [
        {
          id: 'knuth1997art',
          text: 'Knuth, D. E. (1997). *The Art of Computer Programming*. Addison-Wesley.',
        },
      ],
    });
    host.dispose();
  });
});

describe('Kernel stage -> swap -> faulty rollback verification', () => {
  it('stages and swaps a modified zotero-citations package, then rolls back a broken candidate to the previous version', async () => {
    const bundleRaw = readFileSync(
      resolve(__dirname, '../../../packages/distro-docs/src/plugins/zotero-citations/bundle.tano-plugin.json'),
      'utf8',
    );
    const v1PluginPkg = parsePluginPackage(bundleRaw);
    const convertedV1 = await convertPluginToKernelSandboxPackage(v1PluginPkg, { origin: 'user' });
    const viewsReq = convertedV1.pkg.manifest.requires?.find((req) => req.name === 'tano.workbench.views');
    const v1KernelPkg = {
      ...convertedV1.pkg,
      manifest: {
        ...convertedV1.pkg.manifest,
        abi: KERNEL_ABI_VERSION,
        requires: viewsReq ? [viewsReq] : [],
        provides: ['tano.service.zotero-citations.citations.lookup', 'tano.service.zotero-citations.citations.format'],
      },
    };

    const executor: SandboxExecutor = {
      start(pkg): SandboxInstance {
        const faulty = pkg.worker.includes('__FAULTY_CANDIDATE__');
        return {
          ready: faulty
            ? Promise.reject(new Error('Injected runtime crash during candidate activation'))
            : Promise.resolve(),
          call: async () => null,
          ping: async () => {},
          probe: async () => undefined,
          terminate() {},
        };
      },
    };

    const kernel = createKernel({
      sandboxExecutor: executor,
      ...createKernelRepository(),
      approve: async () => true,
      observationWindowMs: 10,
    });
    await kernel.load({
      manifest: {
        id: 'tano.workbench',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        provides: ['tano.workbench.views'],
      },
      activate(ctx) {
        ctx.provide(
          'tano.workbench.views',
          {},
          {
            binding: {
              validate: () => ({ errors: [], warnings: [] }),
              describe: () => ['声明视图'],
              bind: () => () => {},
            },
          },
        );
      },
    });

    // 1. Stage and install v1
    const stage1 = await kernel.stage(v1KernelPkg);
    expect(stage1, JSON.stringify(stage1)).toMatchObject({ ok: true });
    if (!stage1.ok) throw new Error(stage1.error);
    const install1 = await kernel.install(stage1.draftId);
    expect(install1, JSON.stringify(install1)).toMatchObject({ ok: true });
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'zotero-citations')?.manifest.version).toBe('1.0.0');

    // 2. Agent modifies visible behavior -> v1.0.1 -> stage & swap succeeds
    const v2KernelPkg = {
      ...v1KernelPkg,
      manifest: { ...v1KernelPkg.manifest, version: '1.0.1' },
      worker: `// agent-modified visible label\n${v1KernelPkg.worker}`,
    };
    const stage2 = await kernel.stage(v2KernelPkg);
    expect(stage2, JSON.stringify(stage2)).toMatchObject({ ok: true });
    if (!stage2.ok) throw new Error(stage2.error);
    const swap2 = await kernel.install(stage2.draftId);
    expect(swap2, JSON.stringify(swap2)).toMatchObject({ ok: true });
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'zotero-citations')?.manifest.version).toBe('1.0.1');

    // 3. Submit broken v1.0.2 -> candidate throws -> kernel rolls back to v1.0.1
    const v3BrokenPkg = {
      ...v1KernelPkg,
      manifest: { ...v1KernelPkg.manifest, version: '1.0.2' },
      worker: 'throw new Error("__FAULTY_CANDIDATE__");',
    };
    const stage3 = await kernel.stage(v3BrokenPkg);
    expect(stage3, JSON.stringify(stage3)).toMatchObject({ ok: true });
    if (!stage3.ok) throw new Error(stage3.error);
    const swap3 = await kernel.install(stage3.draftId);
    expect(swap3.ok).toBe(false);
    if (!swap3.ok) expect(swap3.error).toContain('Injected runtime crash');
    // Previous healthy v1.0.1 remains active!
    const activeAfterRollback = kernel.inspect().modules.find((m) => m.manifest.id === 'zotero-citations');
    expect(activeAfterRollback?.manifest.version).toBe('1.0.1');
    expect(activeAfterRollback?.state).toBe('active');
  });
});

describe('Fuzzy citation lookup ranking', () => {
  it('ranks exact citekey, DOI, and multi-token fuzzy queries accurately', () => {
    const items = parseBibTeX(SAMPLE_BIBTEX).items;
    expect(lookupCitations(items, { citekey: 'zhang2024rag' }).map((i) => i.id)).toEqual(['zhang2024rag']);
    expect(lookupCitations(items, { doi: 'https://doi.org/10.48550/arXiv.1706.03762' }).map((i) => i.id)).toEqual([
      'vaswani2017attention',
    ]);
    expect(lookupCitations(items, { query: '清华 2023' }).map((i) => i.id)).toEqual(['li2023thesis']);
    expect(lookupCitations(items, { query: 'Knuth 1997' }).map((i) => i.id)).toEqual(['knuth1997art']);
  });
});
