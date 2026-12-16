// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import type { PluginDocument, PluginEditorDecoration, PluginJson, TanoPluginApi } from '@tano.page/workbench/plugin-sdk';
import activate from './main';
import {
  applyEditsToText,
  buildLineDiffPreview,
  extractFolderPrefixes,
  formatMarkdown,
  matchesIgnoredPrefix,
  normalizeSettings,
  type TypesetFormatOptions,
} from './model';
import { needsTextSpace, spacingTouchesEdit, textSpacingSpans } from './spacing';

function assertNoSurrogateSplit(text: string, edits: readonly { from: number; to: number }[]) {
  for (const e of edits) {
    for (const pos of [e.from, e.to]) {
      if (pos > 0 && pos < text.length) {
        const prev = text.charCodeAt(pos - 1);
        const curr = text.charCodeAt(pos);
        const split = prev >= 0xd800 && prev <= 0xdbff && curr >= 0xdc00 && curr <= 0xdfff;
        expect(split, `Edit offset ${pos} splits a UTF-16 surrogate pair`).toBe(false);
      }
    }
  }
}

function assertEditsExactAndIdempotent(input: string, options?: TypesetFormatOptions) {
  const first = formatMarkdown(input, options);
  assertNoSurrogateSplit(input, first.edits);
  expect(applyEditsToText(input, first.edits)).toBe(first.text);
  // Edits must be strictly non-overlapping and sorted
  for (let i = 1; i < first.edits.length; i++) {
    expect(first.edits[i].from).toBeGreaterThanOrEqual(first.edits[i - 1].to);
  }
  const second = formatMarkdown(first.text, options);
  expect(second.text).toBe(first.text);
  expect(second.changes).toEqual([]);
  return first;
}

describe('typeset core formatting rules', () => {
  it('rule 1: adds CJK-Latin/digit spacing consistent with editor text-spacing.ts', () => {
    const res = assertEditsExactAndIdempotent('使用Tano2026版本写Markdown文档\n');
    expect(res.text).toBe('使用 Tano2026 版本写 Markdown 文档\n');
    expect(res.ruleCounts['cjk-spacing']).toBeGreaterThan(0);

    // Inline formatting boundaries & full-width space
    expect(assertEditsExactAndIdempotent('中**Word**文2026年，A。中 A 文\u3000B\n').text).toBe(
      '中 **Word** 文 2026 年，A。中 A 文\u3000B\n',
    );
    expect(assertEditsExactAndIdempotent('中 **Word**文\n').text).toBe('中 **Word** 文\n');

    // Inline math, wiki-link, and object mention objects
    expect(assertEditsExactAndIdempotent('中$x+1$文\n').text).toBe('中 $x+1$ 文\n');
    expect(assertEditsExactAndIdempotent('中\\(x+1\\)文\n').text).toBe('中 \\(x+1\\) 文\n');
    expect(assertEditsExactAndIdempotent('中[[页面A|标题B]]文\n').text).toBe('中 [[页面A|标题B]] 文\n');
    expect(
      assertEditsExactAndIdempotent('中[[object://person/a82f91]]<!--tano:mention:abcd1234-->文\n').text,
    ).toBe('中 [[object://person/a82f91]]<!--tano:mention:abcd1234--> 文\n');

    // Inline code stays opaque 'other' (matches auto-spacing.test.ts)
    expect(assertEditsExactAndIdempotent('中`A中`文\n').text).toBe('中`A中`文\n');

    // Supplementary Han + combining mark (exact parity with auto-spacing.test.ts & source-spacing.test.ts)
    expect(assertEditsExactAndIdempotent('𠀀e\u0301文\n').text).toBe('𠀀 e\u0301 文\n');

    // Rule can be toggled off independently
    expect(formatMarkdown('中文English\n', { rules: { 'cjk-spacing': false } }).text).toBe('中文English\n');
  });

  it('matches packages/editor/src/core/clipboard/text-spacing.ts span classification and boundaries', () => {
    // Parity check for textSpacingSpans + needsTextSpace + spacingTouchesEdit
    const sample = '𠀀e\u0301文';
    const spans = [...textSpacingSpans(sample, 0, true)];
    expect(spans).toEqual([
      { from: 0, to: 2, kind: 'han' },
      { from: 2, to: 4, kind: 'western' },
      { from: 4, to: 5, kind: 'han' },
    ]);
    expect(needsTextSpace(spans[0].kind, spans[1].kind)).toBe(true);
    expect(needsTextSpace(spans[1].kind, spans[2].kind)).toBe(true);
    expect(needsTextSpace('han', 'object')).toBe(true);
    expect(needsTextSpace('object', 'han')).toBe(true);
    expect(needsTextSpace('western', 'object')).toBe(false);
    expect(spacingTouchesEdit(spans[0], spans[1], 2, 4)).toBe(true);
    expect(spacingTouchesEdit(spans[0], spans[1], 4, 5)).toBe(false);

    // Unfinished syntax protection in textSpacingSpans
    const protectedSpans = [...textSpacingSpans('正文 $中A文', 0, true)];
    const kinds = protectedSpans.map((s) => s.kind);
    expect(kinds.slice(0, 2)).toEqual(['han', 'han']);
    expect(kinds.slice(2).every((k) => k === 'other')).toBe(true);
  });

  it('rule 2: normalizes Chinese full-width punctuation while preserving English and technical exceptions', () => {
    expect(assertEditsExactAndIdempotent('你好,世界!这是测试:继续;完成.\n').text).toBe(
      '你好，世界！这是测试：继续；完成。\n',
    );
    expect(assertEditsExactAndIdempotent('同页(Tano)支持中文(简体)排版.\n').text).toBe(
      '同页（Tano）支持中文（简体）排版。\n',
    );
    // Embedded English word inside Chinese sentence with comma
    expect(assertEditsExactAndIdempotent('使用TypeScript,效果很好!\n').text).toBe(
      '使用 TypeScript，效果很好！\n',
    );
    // English prose remains half-width
    expect(assertEditsExactAndIdempotent('Hello, world! This is a test: 1,000 items (ok).\n').text).toBe(
      'Hello, world! This is a test: 1,000 items (ok).\n',
    );
    // Decimals, versions, time, thousands, file extensions, ellipsis, images, callouts, table delimiters
    const exceptions = [
      '圆周率约 3.14，版本 v1.2.3，预算 1,000 元，会议 12:30 开始。\n',
      '请查看说明.md 与 Node.js 文档。\n',
      '等等...这很有趣。\n',
      '![示例图](https://example.com/a.png)\n',
      '> [!NOTE] 提示内容\n',
      '| 列一 | 列二 |\n| :--- | ---: |\n| 中文 | 12:30 |\n',
      '表情 :smile: 不改动。\n',
    ];
    for (const line of exceptions) {
      expect(assertEditsExactAndIdempotent(line, { properNounWhitelist: ['Node.js'] }).text).toBe(line);
    }

    // Conflict avoidance with optional editor.input-rules (e.g. user maps `，` -> `,`)
    const withInputRules = assertEditsExactAndIdempotent('你好,世界!\n', {
      inputRules: [{ input: '，', output: ',', scope: 'anywhere', enabled: true }],
    });
    expect(withInputRules.text).toBe('你好,世界！\n');
  });

  it('rule 3: dedupes repeated punctuation with configurable keep list and removes full-width extra spaces', () => {
    expect(assertEditsExactAndIdempotent('太棒了！！！真的吗？？是的，，好了。。\n').text).toBe(
      '太棒了！真的吗？是的，好了。\n',
    );
    // Repeated half-width punctuation in Chinese context converts and collapses cleanly
    expect(assertEditsExactAndIdempotent('太棒了!!真的吗??\n').text).toBe('太棒了！真的吗？\n');
    expect(
      assertEditsExactAndIdempotent('太棒了!!真的吗??\n', { keepRepeatedPunctuation: '！' }).text,
    ).toBe('太棒了！！真的吗？\n');
    // Preserves standard ……, ——, and ...
    expect(assertEditsExactAndIdempotent('等待……然后——继续...\n').text).toBe('等待……然后——继续...\n');
    // Configurable keepRepeatedPunctuation
    expect(
      assertEditsExactAndIdempotent('太棒了！！！真的吗？？\n', {
        keepRepeatedPunctuation: '！',
      }).text,
    ).toBe('太棒了！！！真的吗？\n');
    // Full-width extra spaces removed, indentation and table pipes preserved
    expect(assertEditsExactAndIdempotent('  - 中文  排版 ， 「 示例 」 （ 说明 ） 测试\n').text).toBe(
      '  - 中文排版，「示例」（说明）测试\n',
    );
    expect(assertEditsExactAndIdempotent('| 中文 | 排版 |\n').text).toBe('| 中文 | 排版 |\n');
  });

  it('rule 4: trims trailing whitespace, compresses consecutive blank lines, and ensures one trailing newline', () => {
    expect(assertEditsExactAndIdempotent('第一行   \n\n\n\n第二行\t\t\n\n\n').text).toBe(
      '第一行\n\n第二行\n',
    );
    expect(assertEditsExactAndIdempotent('末尾无换行').text).toBe('末尾无换行\n');
    expect(assertEditsExactAndIdempotent('   \n  \n').text).toBe('');
    expect(assertEditsExactAndIdempotent('   ').text).toBe('');
    // Selection mode does not force trailing newline
    expect(formatMarkdown('中文English', { selectionMode: true }).text).toBe('中文 English');
  });

  it('rule 5: adds blank lines around headings and optionally unifies unordered list markers', () => {
    const input = '前文\n# 一级标题\n正文\n## 二级标题\n### 三级标题\n内容\n';
    expect(assertEditsExactAndIdempotent(input).text).toBe(
      '前文\n\n# 一级标题\n\n正文\n\n## 二级标题\n\n### 三级标题\n\n内容\n',
    );

    // Unordered list marker unification (off by default)
    const listInput = '* 第一项\n+ 第二项\n- 第三项\n\n* * *\n';
    expect(formatMarkdown(listInput).text).toBe(listInput);
    expect(
      assertEditsExactAndIdempotent(listInput, {
        rules: { 'unordered-list-marker': true },
        unorderedListMarker: '-',
      }).text,
    ).toBe('- 第一项\n- 第二项\n- 第三项\n\n* * *\n');
  });

  it('rule 6: optionally sorts frontmatter keys without modifying values', () => {
    const doc = [
      '---',
      'title: 中A文,不改值',
      'tags:',
      '  - 中文',
      '  - English',
      'author: "张三,李四"',
      'date: 2026-12-11',
      '---',
      '',
      '正文中A文',
    ].join('\n');

    // Default off: frontmatter untouched
    const defaultRes = assertEditsExactAndIdempotent(doc);
    expect(defaultRes.text.startsWith('---\ntitle: 中A文,不改值\n')).toBe(true);
    expect(defaultRes.text.endsWith('正文中 A 文\n')).toBe(true);

    // Enabled: keys sorted alphabetically, values preserved verbatim
    const sortedRes = assertEditsExactAndIdempotent(doc, {
      rules: { 'sort-frontmatter-keys': true },
    });
    expect(sortedRes.text).toBe(
      [
        '---',
        'author: "张三,李四"',
        'date: 2026-12-11',
        'tags:',
        '  - 中文',
        '  - English',
        'title: 中A文,不改值',
        '---',
        '',
        '正文中 A 文',
        '',
      ].join('\n'),
    );
  });

  it('skips all ignore regions: frontmatter, fenced/indented/inline code, math, link URLs, HTML, wiki targets', () => {
    const complex = [
      '---',
      'title: 中文English,不改',
      '---',
      '',
      '```ts',
      'const msg = "中文English,不改";   ',
      '# 不是标题',
      '* 不是列表',
      '```',
      '',
      '> ```',
      '> 引用内中A文,不改',
      '> ```',
      '',
      '    缩进代码块中A文,不改',
      '',
      '行内代码 `中文English,不改` 与双反引号 ``a`中文English``。',
      '',
      '$$',
      'x = 中文English,不改',
      '$$',
      '',
      '行内公式 $a+b=中A文$ 与 \\(c+d=中A文\\)。',
      '',
      '链接文本 [中文English](https://example.test/中A文,1?a=1) 与参考链接：',
      '',
      '[ref]: https://example.test/中A文,2 "title"',
      '',
      '<div class="box">',
      '中文English,不改',
      '</div>',
      '',
      '<!-- 注释中A文,不改 -->',
      '',
      '维基链接 [[目标A,1|别名B]] 与未闭合语法 [[中A文',
      '',
    ].join('\n');

    const res = assertEditsExactAndIdempotent(complex, {
      rules: { 'unordered-list-marker': true },
    });
    expect(res.text).toContain('title: 中文English,不改');
    expect(res.text).toContain('const msg = "中文English,不改";   ');
    expect(res.text).toContain('> 引用内中A文,不改');
    expect(res.text).toContain('    缩进代码块中A文,不改');
    expect(res.text).toContain('`中文English,不改`');
    expect(res.text).toContain('x = 中文English,不改');
    expect(res.text).toContain('$a+b=中A文$');
    expect(res.text).toContain('\\(c+d=中A文\\)');
    expect(res.text).toContain('[中文 English](https://example.test/中A文,1?a=1)');
    expect(res.text).toContain('[ref]: https://example.test/中A文,2 "title"');
    expect(res.text).toContain('<div class="box">\n中文English,不改\n</div>');
    expect(res.text).toContain('<!-- 注释中A文,不改 -->');
    expect(res.text).toContain('[[目标A,1|别名B]]');
    expect(res.text).toContain('与未闭合语法 [[中A文');
  });

  it('handles emoji surrogate pairs, CRLF line endings, proper noun whitelist, and partial range formatting', () => {
    // Emoji surrogate pairs & ZWJ sequences
    const emojiDoc = '🎉发布Tano2026版本,欢迎体验🚀!👨‍👩‍👧‍👦中文123测试\n';
    const emojiRes = assertEditsExactAndIdempotent(emojiDoc);
    expect(emojiRes.text).toBe('🎉发布 Tano2026 版本，欢迎体验🚀！👨‍👩‍👧‍👦中文 123 测试\n');

    // CRLF preservation + exact UTF-16 offsets
    const crlfDoc = '# 标题1\r\n中文English,测试   \r\n\r\n\r\n下一段2026年';
    const crlfRes = assertEditsExactAndIdempotent(crlfDoc);
    expect(crlfRes.text).toBe('# 标题 1\r\n\r\n中文 English，测试\r\n\r\n下一段 2026 年\r\n');
    expect(crlfRes.text.includes('\r\n')).toBe(true);
    expect(crlfRes.text.replace(/\r\n/g, '')).not.toContain('\n');

    // Proper noun whitelist protects internal spelling/punctuation while spacing outer boundaries
    const wlDoc = '使用GitHub和iPhone访问Node.js文档\n';
    const wlRes = assertEditsExactAndIdempotent(wlDoc, {
      properNounWhitelist: ['GitHub', 'iPhone', 'Node.js'],
    });
    expect(wlRes.text).toBe('使用 GitHub 和 iPhone 访问 Node.js 文档\n');

    // Range formatting only modifies inside [from, to]
    const multiLine = '第一行A测试\n第二行B测试\n';
    const line2Start = multiLine.indexOf('第二行');
    const ranged = formatMarkdown(multiLine, { range: { from: line2Start, to: multiLine.length } });
    expect(ranged.text).toBe('第一行A测试\n第二行 B 测试\n');
    expect(applyEditsToText(multiLine, ranged.edits)).toBe(ranged.text);
  });

  it('extracts folder prefixes, matches ignored prefixes, and builds line diffs', () => {
    expect(extractFolderPrefixes(['a.md', '笔记/2026/周报.md', '笔记/想法.md', '归档/旧.md'])).toEqual([
      '笔记/',
      '笔记/2026/',
      '归档/',
    ]);
    expect(matchesIgnoredPrefix('归档/2025/旧.md', ['归档/', 'drafts'])).toBe('归档/');
    expect(matchesIgnoredPrefix('drafts/a.md', ['drafts'])).toBe('drafts');
    expect(matchesIgnoredPrefix('笔记/新.md', ['归档/'])).toBeNull();

    const diffs = buildLineDiffPreview('# 标题\n中文A\n', '# 标题\n\n中文 A\n');
    expect(diffs.length).toBeGreaterThanOrEqual(2);
    expect(normalizeSettings({ 'rule.cjk-spacing': false, 'unordered-list-marker': '*' })).toMatchObject({
      ruleCjkSpacing: false,
      unorderedListMarker: '*',
    });
  });
});

describe('typeset worker commands, assistant tools, folder batch, and check mode', () => {
  function createMockApi(initialDocs: Record<string, { id: string; content: string; hash: string; readOnly?: boolean }>) {
    const docs = new Map(Object.entries(initialDocs));
    const commands = new Map<string, (ctx?: { fileId?: string; workspaceId: string }) => void | Promise<void>>();
    const services = new Map<string, (payload: PluginJson, caller: { pluginId: string }) => PluginJson | Promise<PluginJson>>();
    const assistantTools = new Map<
      string,
      (args: Record<string, unknown>, ctx: { workspaceId: string; activeFileId?: string }) => PluginJson | Promise<PluginJson>
    >();
    const viewMessages = new Map<string, (msg: PluginJson) => void | Promise<void>>();
    const decorations = new Map<string, PluginEditorDecoration[]>();
    const statusBar = new Map<string, unknown>();
    const deactivators: (() => void | Promise<void>)[] = [];
    const uiTreeProviders = new Map<string, Parameters<NonNullable<TanoPluginApi['views']['registerUiTreeProvider']>>[1]>();
    let lastViewState: PluginJson = null;
    let activeFileId: string | null = Object.values(initialDocs)[0]?.id ?? null;
    let activeSelectedText = '';
    let confirmAnswer = true;
    let pickAnswer: string | null = '__ALL__';
    let editorInputRules: unknown = null;
    const toasts: { message: string; tone?: string }[] = [];
    const writeCalls: { method: 'edit' | 'write' | 'replaceSelection'; fileId?: string; baseHash?: string; count?: number }[] = [];
    let forceWriteError: (Error & { code: string }) | null = null;

    const findById = (id: string) => {
      for (const [path, rec] of docs.entries()) {
        if (rec.id === id) return { path, rec };
      }
      return undefined;
    };

    const api = {
      context: vi.fn(async () => ({ workspaceId: 'ws-1', pluginId: 'typeset', settings: {} })),
      settings: {
        get: vi.fn(async () => ({})),
        set: vi.fn(async () => {}),
        onDidChange: vi.fn(() => () => {}),
      },
      hostInfo: vi.fn(async () => ({ coreVersion: '0.20.0', apiVersion: '1', platform: 'web' as const, capabilities: [] })),
      lifecycle: {
        onDeactivate: vi.fn((fn: () => void | Promise<void>) => {
          deactivators.push(fn);
          return () => {};
        }),
      },
      documents: {
        query: vi.fn(async (opts?: { pathPrefix?: string }) => {
          const items = [...docs.entries()]
            .filter(([path]) => !opts?.pathPrefix || path.startsWith(opts.pathPrefix))
            .map(([path, rec]) => ({ id: rec.id, name: path.split('/').pop()!, path, readOnly: Boolean(rec.readOnly) }));
          return { items };
        }),
        read: vi.fn(async (fileId: string): Promise<PluginDocument> => {
          const found = findById(fileId);
          if (!found) throw Object.assign(new Error('not found'), { code: 'NOT_FOUND' });
          return { id: found.rec.id, path: found.path, content: found.rec.content, hash: found.rec.hash };
        }),
        edit: vi.fn(async (fileId: string, edits: { from: number; to: number; insert: string }[], baseHash: string) => {
          if (forceWriteError) throw forceWriteError;
          const found = findById(fileId);
          if (!found) throw Object.assign(new Error('not found'), { code: 'NOT_FOUND' });
          if (found.rec.readOnly) throw Object.assign(new Error('readonly'), { code: 'READ_ONLY' });
          if (found.rec.hash !== baseHash) throw Object.assign(new Error('conflict'), { code: 'CONFLICT' });
          found.rec.content = applyEditsToText(found.rec.content, edits);
          found.rec.hash = `${found.rec.hash}-next`;
          writeCalls.push({ method: 'edit', fileId, baseHash, count: edits.length });
          return { id: fileId, hash: found.rec.hash, status: 'applied' as const };
        }),
        write: vi.fn(async (fileId: string, content: string, baseHash: string) => {
          if (forceWriteError) throw forceWriteError;
          const found = findById(fileId);
          if (!found) throw Object.assign(new Error('not found'), { code: 'NOT_FOUND' });
          if (found.rec.hash !== baseHash) throw Object.assign(new Error('conflict'), { code: 'CONFLICT' });
          found.rec.content = content;
          found.rec.hash = `${found.rec.hash}-next`;
          writeCalls.push({ method: 'write', fileId, baseHash });
          return { id: fileId, hash: found.rec.hash, status: 'applied' as const };
        }),
        open: vi.fn(async () => {}),
      },
      editor: {
        active: vi.fn(async () => {
          if (!activeFileId) return null;
          const found = findById(activeFileId);
          if (!found) return null;
          return {
            fileId: found.rec.id,
            path: found.path,
            mode: 'source' as const,
            readOnly: Boolean(found.rec.readOnly),
            selection: { from: 0, to: activeSelectedText.length, empty: activeSelectedText.length === 0 },
            selectedText: activeSelectedText,
            hash: found.rec.hash,
          };
        }),
        replaceSelection: vi.fn(async (text: string) => {
          activeSelectedText = text;
          writeCalls.push({ method: 'replaceSelection', fileId: activeFileId ?? undefined });
          return { fileId: activeFileId!, hash: 'h-sel', status: 'applied' as const };
        }),
        setDecorations: vi.fn(async (fileId: string, items: PluginEditorDecoration[]) => {
          decorations.set(fileId, items);
        }),
        clearDecorations: vi.fn(async (fileId?: string) => {
          if (fileId) decorations.delete(fileId);
          else decorations.clear();
        }),
      },
      commands: {
        register: vi.fn(async (id: string, handler: (ctx?: { fileId?: string; workspaceId: string }) => void | Promise<void>) => {
          commands.set(id, handler);
        }),
      },
      views: {
        setHeader: vi.fn(async () => {}),
        renderCustom: vi.fn(async (_id: string, state: PluginJson) => {
          lastViewState = state;
        }),
        open: vi.fn(async () => {}),
        onMessage: vi.fn((id: string, handler: (msg: PluginJson) => void | Promise<void>) => {
          viewMessages.set(id, handler);
          return () => viewMessages.delete(id);
        }),
        registerUiTreeProvider: vi.fn((id: string, provider: Parameters<NonNullable<TanoPluginApi['views']['registerUiTreeProvider']>>[1]) => {
          uiTreeProviders.set(id, provider);
          return () => uiTreeProviders.delete(id);
        }),
      },
      ui: {
        pick: vi.fn(async () => pickAnswer),
        confirm: vi.fn(async () => confirmAnswer),
        toast: vi.fn(async (message: string, tone?: string) => {
          toasts.push({ message, tone });
        }),
        setStatusBar: vi.fn(async (item: { id: string }) => {
          statusBar.set(item.id, item);
        }),
        removeStatusBar: vi.fn(async (id: string) => {
          statusBar.delete(id);
        }),
      },
      assistant: {
        registerTool: vi.fn(
          async (
            name: string,
            handler: (args: Record<string, unknown>, ctx: { workspaceId: string; activeFileId?: string }) => PluginJson | Promise<PluginJson>,
          ) => {
            assistantTools.set(name, handler);
          },
        ),
      },
      services: {
        register: vi.fn(
          async (name: string, handler: (payload: PluginJson, caller: { pluginId: string }) => PluginJson | Promise<PluginJson>) => {
            services.set(name, handler);
          },
        ),
        available: vi.fn(async (pluginId: string, service: string) => pluginId === 'editor' && service === 'input-rules' && editorInputRules !== null),
        call: vi.fn(async () => editorInputRules as PluginJson),
      },
      events: {
        subscribe: vi.fn(() => () => {}),
      },
    } as unknown as TanoPluginApi;

    return {
      api,
      docs,
      commands,
      services,
      assistantTools,
      viewMessages,
      decorations,
      statusBar,
      deactivators,
      uiTreeProviders,
      toasts,
      writeCalls,
      getLastViewState: () => lastViewState,
      setActiveSelection: (text: string) => {
        activeSelectedText = text;
      },
      setConfirm: (value: boolean) => {
        confirmAnswer = value;
      },
      setPick: (value: string | null) => {
        pickAnswer = value;
      },
      setEditorInputRules: (rules: unknown) => {
        editorInputRules = rules;
      },
      setForceWriteError: (err: (Error & { code: string }) | null) => {
        forceWriteError = err;
      },
    };
  }

  it('formats current document via edit (<=100 edits) and falls back to write (>100 edits) with baseline hash', async () => {
    const manyChanges = Array.from({ length: 110 }, (_, i) => `第${i}项`).join('\n') + '\n';
    const env = createMockApi({
      'small.md': { id: 'f1', content: '中文English,测试!\n', hash: 'h1' },
      'large.md': { id: 'f2', content: manyChanges, hash: 'h2' },
    });
    await activate(env.api);

    // Small document -> documents.edit
    await env.commands.get('format-document')!({ fileId: 'f1', workspaceId: 'ws-1' });
    expect(env.docs.get('small.md')!.content).toBe('中文 English，测试！\n');
    expect(env.writeCalls.at(-1)).toEqual({ method: 'edit', fileId: 'f1', baseHash: 'h1', count: 3 });

    // Large document (>100 edits) -> documents.write with baseline hash
    await env.commands.get('format-document')!({ fileId: 'f2', workspaceId: 'ws-1' });
    expect(env.writeCalls.at(-1)).toEqual({ method: 'write', fileId: 'f2', baseHash: 'h2' });
    expect(env.docs.get('large.md')!.content.startsWith('第 0 项\n')).toBe(true);
  });

  it('formats selection via editor.replaceSelection without adding trailing newline', async () => {
    const env = createMockApi({ 'note.md': { id: 'f1', content: '中文English', hash: 'h1' } });
    env.setActiveSelection('中文English,测试');
    await activate(env.api);

    await env.commands.get('format-selection')!({ workspaceId: 'ws-1' });
    expect(env.api.editor.replaceSelection).toHaveBeenCalledWith('中文 English，测试');
  });

  it('previews folder batch, separates read-only & external conflicts without retrying, and exposes AUTP tree', async () => {
    const env = createMockApi({
      'docs/a.md': { id: 'f1', content: '中文A\n', hash: 'h1' },
      'docs/b.md': { id: 'f2', content: '中文B\n', hash: 'h2' },
      'docs/ro.md': { id: 'f3', content: '中文C\n', hash: 'h3', readOnly: true },
    });
    await activate(env.api);

    // Trigger folder pick & preview
    env.setPick('docs/');
    await env.commands.get('format-folder')!({ workspaceId: 'ws-1' });
    const preview = env.getLastViewState() as { phase: string; pending: { fileId: string }[]; readOnly: { fileId: string }[] };
    expect(preview.phase).toBe('preview');
    expect(preview.pending.map((p) => p.fileId)).toEqual(['f1', 'f2']);
    expect(preview.readOnly.map((r) => r.fileId)).toEqual(['f3']);

    // Verify AUTP UiTreeProvider exposes summary & confirm-risk action
    const provider = env.uiTreeProviders.get('batch-preview')!;
    const tree = await provider.provideChildren();
    expect(tree[0].id).toBe('summary');
    expect(tree[0].actions?.some((a) => a.name === 'apply_selected' && a.risk === 'confirm')).toBe(true);
    expect(tree[0].children?.length).toBe(2);

    // Simulate external edit to docs/b.md AFTER preview, BEFORE apply
    env.docs.get('docs/b.md')!.hash = 'h2-external';
    env.docs.get('docs/b.md')!.content = '外部已修改B\n';

    await env.viewMessages.get('batch-preview')!({ type: 'apply-selected' });
    const done = env.getLastViewState() as {
      phase: string;
      applied: { fileId: string }[];
      conflicts: { fileId: string }[];
      readOnly: { fileId: string }[];
    };
    expect(done.phase).toBe('done');
    expect(done.applied.map((a) => a.fileId)).toEqual(['f1']);
    expect(done.conflicts.map((c) => c.fileId)).toEqual(['f2']);
    expect(done.readOnly.map((r) => r.fileId)).toEqual(['f3']);
    // External edit must NOT be overwritten!
    expect(env.docs.get('docs/b.md')!.content).toBe('外部已修改B\n');
  });

  it('supports format service, assistantTools, check-mode decorations, and cleans up on deactivate', async () => {
    const env = createMockApi({ 'note.md': { id: 'f1', content: '中文A,测试!\n', hash: 'h1' } });
    await activate(env.api);

    // Service call
    const svcResult = (await env.services.get('format')!({ text: '中文A,测试!\n' }, { pluginId: 'tano.import' })) as {
      text: string;
      changes: { from: number; to: number; rule: string }[];
    };
    expect(svcResult.text).toBe('中文 A，测试！\n');
    expect(svcResult.changes.length).toBeGreaterThan(0);

    // Assistant read tool does NOT write
    const readRes = (await env.assistantTools.get('format_text')!({ text: '中文A\n' }, { workspaceId: 'ws-1' })) as {
      text: string;
      changeCount: number;
    };
    expect(readRes.text).toBe('中文 A\n');
    expect(env.writeCalls).toHaveLength(0);

    // Check mode sets decorations and cleans up on deactivate
    await env.commands.get('toggle-lint')!({ workspaceId: 'ws-1' });
    expect((env.decorations.get('f1') ?? []).length).toBeGreaterThan(0);
    expect(env.statusBar.has('typeset-lint')).toBe(true);

    // Fix single issue at cursor
    await env.commands.get('fix-issue')!({ fileId: 'f1', workspaceId: 'ws-1' });
    expect(env.writeCalls).toHaveLength(1);

    // Assistant write tool applies remaining edits
    const writeRes = (await env.assistantTools.get('format_document')!({ fileId: 'f1' }, { workspaceId: 'ws-1' })) as {
      applied: boolean;
    };
    expect(writeRes.applied).toBe(true);
    expect(env.docs.get('note.md')!.content).toBe('中文 A，测试！\n');

    // Deactivate removes decorations and status bar cleanly, leaving document intact
    for (const fn of env.deactivators) await fn();
    expect(env.decorations.size).toBe(0);
    expect(env.statusBar.size).toBe(0);
    expect(env.docs.get('note.md')!.content).toBe('中文 A，测试！\n');
  });
});
