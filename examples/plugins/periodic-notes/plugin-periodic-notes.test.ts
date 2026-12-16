// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import type {
  PluginDocumentEntry,
  PluginEvent,
  PluginJson,
  PluginTextEdit,
  PluginUiTreeProvider,
  TanoPluginApi,
} from '@tano.page/protocol/plugin-sdk';
import activate from './main';
import {
  DEFAULT_SETTINGS,
  applyTextEdit,
  buildNavState,
  computeCaptureEdit,
  dateFromWeekYearAndNumber,
  ensurePeriodicFrontmatter,
  formatCaptureLine,
  formatDatePattern,
  formatLocalDate,
  formatPeriodicPath,
  getWeekInfo,
  isPeriodicNoteContent,
  parseCaptureTargets,
  parsePeriodicPath,
  renderPeriodicTemplate,
  resolveSettings,
  truncateUtf8Bytes,
} from './model';

describe('periodic-notes pure model', () => {
  describe('filename formatting and cross-year week numbers', () => {
    it('formats YYYY, MM, M, DD, D, ww, w, Q and literal brackets', () => {
      const d = new Date(2026, 3, 5, 9, 7); // 2026-04-05 (Q2, Sunday)
      expect(formatDatePattern(d, 'YYYY-MM-DD')).toBe('2026-04-05');
      expect(formatDatePattern(d, 'YYYY年M月D日')).toBe('2026年4月5日');
      expect(formatDatePattern(d, 'YYYY-[Q]Q')).toBe('2026-Q2');
      expect(formatDatePattern(d, 'YYYY-[W]ww', { weekStart: 'monday', useWeekYear: true })).toBe('2026-W14');
      expect(formatDatePattern(d, 'YYYY-[W]ww', { weekStart: 'sunday', useWeekYear: true })).toBe('2026-W15');
    });

    it('handles cross-year ISO weeks (weekStart: monday) accurately and invertibly', () => {
      // 2025-12-29 (Mon) -> Thu is 2026-01-01 -> ISO 2026-W01
      const dec29 = getWeekInfo(new Date(2025, 11, 29), 'monday');
      expect(dec29.weekYear).toBe(2026);
      expect(dec29.week).toBe(1);
      expect(formatLocalDate(dec29.weekStartDate)).toBe('2025-12-29');

      // 2026-12-31 (Thu) and 2027-01-01 (Fri) -> ISO 2026-W53
      const dec31 = getWeekInfo(new Date(2026, 11, 31), 'monday');
      const jan01 = getWeekInfo(new Date(2027, 0, 1), 'monday');
      expect(dec31.weekYear).toBe(2026);
      expect(dec31.week).toBe(53);
      expect(jan01.weekYear).toBe(2026);
      expect(jan01.week).toBe(53);
      expect(formatLocalDate(jan01.weekStartDate)).toBe('2026-12-28');

      // Inverse round-trip
      expect(formatLocalDate(dateFromWeekYearAndNumber(2026, 1, 'monday')!)).toBe('2025-12-29');
      expect(formatLocalDate(dateFromWeekYearAndNumber(2026, 53, 'monday')!)).toBe('2026-12-28');
      expect(dateFromWeekYearAndNumber(2025, 53, 'monday')).toBeNull();
    });

    it('handles cross-year Sunday-start weeks (weekStart: sunday) accurately and invertibly', () => {
      // 2025-12-28 (Sun) .. 2026-01-03 (Sat) contains 2026-01-01 -> 2026-W01
      const dec28 = getWeekInfo(new Date(2025, 11, 28), 'sunday');
      expect(dec28.weekYear).toBe(2026);
      expect(dec28.week).toBe(1);
      expect(formatLocalDate(dec28.weekStartDate)).toBe('2025-12-28');

      // 2026-12-27 (Sun) .. 2027-01-02 (Sat) contains 2027-01-01 -> 2027-W01
      const dec27 = getWeekInfo(new Date(2026, 11, 27), 'sunday');
      expect(dec27.weekYear).toBe(2027);
      expect(dec27.week).toBe(1);
      expect(formatLocalDate(dec27.weekStartDate)).toBe('2026-12-27');

      // Under Monday-start, 2026-12-27 (Sun) is end of 2026-W52
      const dec27Mon = getWeekInfo(new Date(2026, 11, 27), 'monday');
      expect(dec27Mon.weekYear).toBe(2026);
      expect(dec27Mon.week).toBe(52);

      // Inverse round-trip
      expect(formatLocalDate(dateFromWeekYearAndNumber(2026, 1, 'sunday')!)).toBe('2025-12-28');
      expect(formatLocalDate(dateFromWeekYearAndNumber(2027, 1, 'sunday')!)).toBe('2026-12-27');
    });

    it('formats and round-trip parses paths for all four periods including nested folders', () => {
      const settings = resolveSettings({
        weekStart: 'monday',
        'daily.folder': '日记',
        'daily.format': 'YYYY/YYYY-MM-DD',
        'weekly.folder': '周记',
        'weekly.format': 'YYYY-[W]ww',
        'monthly.folder': '月记',
        'monthly.format': 'YYYY-MM',
        'yearly.folder': '年记',
        'yearly.format': 'YYYY',
      });

      const dayPath = formatPeriodicPath('day', '2026-12-11', settings);
      expect(dayPath).toBe('日记/2026/2026-12-11.md');
      expect(parsePeriodicPath(dayPath, settings)).toEqual({
        period: 'day',
        date: '2026-12-11',
        path: dayPath,
      });

      const weekPath = formatPeriodicPath('week', '2027-01-01', settings);
      expect(weekPath).toBe('周记/2026-W53.md');
      expect(parsePeriodicPath(weekPath, settings)).toEqual({
        period: 'week',
        date: '2026-12-28',
        path: weekPath,
      });

      const monthPath = formatPeriodicPath('month', '2026-12-11', settings);
      expect(monthPath).toBe('月记/2026-12.md');
      expect(parsePeriodicPath(monthPath, settings)).toEqual({
        period: 'month',
        date: '2026-12-01',
        path: monthPath,
      });

      const yearPath = formatPeriodicPath('year', '2026-12-11', settings);
      expect(yearPath).toBe('年记/2026.md');
      expect(parsePeriodicPath(yearPath, settings)).toEqual({
        period: 'year',
        date: '2026-01-01',
        path: yearPath,
      });

      expect(parsePeriodicPath('普通文档.md', settings)).toBeNull();
      expect(parsePeriodicPath('日记/2026/2026-02-30.md', settings)).toBeNull();
    });
  });

  describe('template variables', () => {
    it('renders all supported variables and preserves unknown variables verbatim', () => {
      const tpl = [
        '# {{title}} - {{date:YYYY年M月D日}} ({{weekday}})',
        '日期：{{date}}，时间：{{time}}，周：{{week}}',
        '昨天：{{yesterday}}，明天：{{tomorrow}}',
        '自定义：{{date:YYYY-[Q]Q}}',
        '日程：',
        '{{agenda}}',
        '未知变量：{{author}} 和 {{custom:fmt}}',
      ].join('\n');

      const out = renderPeriodicTemplate(tpl, {
        period: 'day',
        date: '2026-12-11',
        title: '2026-12-11',
        weekStart: 'monday',
        now: new Date(2026, 11, 11, 8, 45),
        agenda: '- 09:30 产品评审',
      });

      expect(out).toBe(
        [
          '# 2026-12-11 - 2026年12月11日 (星期五)',
          '日期：2026-12-11，时间：08:45，周：2026-W50',
          '昨天：2026-12-10，明天：2026-12-12',
          '自定义：2026-Q4',
          '日程：',
          '- 09:30 产品评审',
          '未知变量：{{author}} 和 {{custom:fmt}}',
        ].join('\n'),
      );
    });
  });

  describe('capture insertion positions', () => {
    it('appends under an existing heading before the next same-level heading', () => {
      const doc = [
        '---',
        'periodic: day',
        '---',
        '# 2026-12-11',
        '',
        '## 记录',
        '',
        '- 09:00 晨会',
        '',
        '## 总结',
        '',
        '今日完成。',
        '',
      ].join('\n');

      const edit = computeCaptureEdit(doc, '## 记录', '- 14:32 评审通过');
      const next = applyTextEdit(doc, edit);
      expect(next).toBe(
        [
          '---',
          'periodic: day',
          '---',
          '# 2026-12-11',
          '',
          '## 记录',
          '',
          '- 09:00 晨会',
          '- 14:32 评审通过',
          '',
          '## 总结',
          '',
          '今日完成。',
          '',
        ].join('\n'),
      );
    });

    it('creates the heading at EOF when missing and handles missing trailing newline', () => {
      const docNoEol = '# 2026-12-11\n\n一些内容';
      const edit = computeCaptureEdit(docNoEol, '## 记录', '- 14:32 新想法');
      expect(applyTextEdit(docNoEol, edit)).toBe('# 2026-12-11\n\n一些内容\n\n## 记录\n\n- 14:32 新想法\n');
    });

    it('handles heading at EOF without trailing newline and ignores headings inside fenced code blocks', () => {
      const docWithCodeFence = [
        '# 2026-12-11',
        '',
        '```markdown',
        '## 记录',
        '```',
        '',
        '## 记录',
      ].join('\n'); // no trailing newline

      const edit = computeCaptureEdit(docWithCodeFence, '## 记录', '- 15:00 真记录');
      expect(applyTextEdit(docWithCodeFence, edit)).toBe(
        ['# 2026-12-11', '', '```markdown', '## 记录', '```', '', '## 记录', '', '- 15:00 真记录', ''].join('\n'),
      );
    });

    it('handles UTF-16 emoji surrogate pairs and CRLF cleanly', () => {
      const doc = '# 2026-12-11 🎉\r\n\r\n## 记录\r\n\r\n- 09:00 🚀 启动\r\n\r\n## 总结\r\n';
      const edit = computeCaptureEdit(doc, '## 记录', '- 14:32 ✅ 验收');
      expect(applyTextEdit(doc, edit)).toBe(
        '# 2026-12-11 🎉\r\n\r\n## 记录\r\n\r\n- 09:00 🚀 启动\r\n- 14:32 ✅ 验收\r\n\r\n## 总结\r\n',
      );
    });

    it('parses multiple capture targets and formats lines with/without timestamp', () => {
      const settings = resolveSettings({
        'capture.heading': '## 记录',
        'capture.targets': ['收集箱.md :: ## 灵感', '项目/备忘.md'],
      });
      const targets = parseCaptureTargets(settings);
      expect(targets.map((t) => ({ path: t.path, heading: t.heading, isDaily: t.isDaily }))).toEqual([
        { path: '', heading: '## 记录', isDaily: true },
        { path: '收集箱.md', heading: '## 灵感', isDaily: false },
        { path: '项目/备忘.md', heading: '## 记录', isDaily: false },
      ]);
      expect(formatCaptureLine('测试记录', { timestamp: true, now: new Date(2026, 11, 11, 14, 32) })).toBe(
        '- 14:32 测试记录',
      );
      expect(formatCaptureLine('测试记录', { timestamp: false })).toBe('- 测试记录');
    });
  });

  describe('non-periodic file detection and UTF-8 truncation', () => {
    it('detects periodic marker in frontmatter and merges cleanly without clobbering user YAML', () => {
      expect(isPeriodicNoteContent('# 普通文章\n内容')).toBe(false);
      expect(isPeriodicNoteContent('---\ntitle: 2026-12-11\n---\n# 随笔')).toBe(false);
      expect(isPeriodicNoteContent('---\nperiodic: week\n---\n# 周记', 'day')).toBe(false);
      expect(isPeriodicNoteContent('---\nperiodic: day\n---\n# 日记', 'day')).toBe(true);

      const merged = ensurePeriodicFrontmatter('---\ntags: [work]\n---\n# 日记\n', 'day', '2026-12-11');
      expect(merged).toContain('tags: [work]');
      expect(merged).toContain('periodic: day');
      expect(merged).toContain('periodDate: 2026-12-11');
      expect(isPeriodicNoteContent(merged, 'day')).toBe(true);
    });

    it('truncates UTF-8 text within maxBytes without splitting multi-byte chars or surrogate pairs', () => {
      const text = '你好世界🎉'.repeat(50);
      const { content, truncated } = truncateUtf8Bytes(text, 120);
      expect(truncated).toBe(true);
      expect(new TextEncoder().encode(content).length).toBeLessThanOrEqual(120);
      expect(content.includes('\uFFFD')).toBe(false);
    });
  });

  describe('navigation bar state', () => {
    it('builds prev/today/next and enabled parent week/month links', () => {
      const nav = buildNavState(
        { period: 'day', date: '2026-12-11', path: '2026-12-11.md' },
        'f1',
        DEFAULT_SETTINGS,
        { today: new Date(2026, 11, 11), existingPaths: new Set(['2026-12-10.md', '2026-W50.md']) },
      );
      expect(nav.prev).toMatchObject({ date: '2026-12-10', exists: true });
      expect(nav.current).toMatchObject({ label: '今天', date: '2026-12-11' });
      expect(nav.next).toMatchObject({ date: '2026-12-12', exists: false });
      expect(nav.parents.map((p) => ({ period: p.period, date: p.date }))).toEqual([
        { period: 'week', date: '2026-12-07' },
        { period: 'month', date: '2026-12-01' },
      ]);
    });
  });
});

function createMockPluginRuntime(options?: {
  initialDocs?: Record<string, string>;
  settings?: Record<string, unknown>;
  agendaByDate?: Record<string, Array<{ title: string; time?: string; checkable?: boolean; completed?: boolean }>>;
  plansAvailable?: boolean;
  templatesAvailable?: boolean;
  workspaceTemplates?: Array<{
    id: string;
    name: string;
    shape: 'page' | 'pages' | 'folder';
    source: 'builtin' | 'workspace';
    variables: string[];
    content?: string;
  }>;
  renderTemplate?: (payload: {
    templateId?: string;
    content?: string;
    variables?: Record<string, string>;
    weekStart?: 'monday' | 'sunday';
    now?: string;
  }) => { content: string; templateId?: string; variables: string[]; unresolved: string[] };
}) {
  const docs = new Map<string, { id: string; path: string; content: string; hash: string }>();
  const folders = new Set<string>();
  let seq = 1;
  const makeHash = (content: string) => `h-${content.length}-${seq++}`;
  const recordParents = (path: string) => {
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i++) {
      folders.add(parts.slice(0, i).join('/'));
    }
  };
  for (const [path, content] of Object.entries(options?.initialDocs ?? {})) {
    const id = `doc-${seq++}`;
    docs.set(id, { id, path, content, hash: makeHash(content) });
    recordParents(path);
  }

  let currentSettings: Record<string, unknown> = { ...(options?.settings ?? {}) };
  let activeId: string | undefined;
  let lastNavState: PluginJson | undefined = undefined;
  const renderedViews = new Map<string, unknown>();
  const viewActions = new Map<string, (event: { action: string; values: Record<string, string> }) => Promise<void> | void>();
  const commands = new Map<string, (ctx?: unknown) => Promise<void> | void>();
  const services = new Map<string, (payload: PluginJson, caller: { pluginId: string }) => Promise<PluginJson> | PluginJson>();
  const tools = new Map<string, (args: Record<string, unknown>, ctx: { workspaceId: string }) => Promise<PluginJson> | PluginJson>();
  const contextProviders = new Map<string, (q: string, ctx: { workspaceId: string }) => Promise<unknown> | unknown>();
  const eventListeners: Array<(event: PluginEvent) => Promise<void> | void> = [];
  const settingsListeners: Array<(e: { keys: string[] }) => Promise<void> | void> = [];
  const deactivators: Array<() => Promise<void> | void> = [];
  let navMessageHandler: ((msg: PluginJson) => Promise<void> | void) | undefined;
  let uiTreeProvider: PluginUiTreeProvider | undefined;

  const toasts: Array<{ message: string; tone?: string }> = [];
  const opened: string[] = [];
  let pickAnswer: string | null = null;
  let promptAnswer: string | null = null;

  const tano = {
    context: vi.fn(async () => ({ workspaceId: 'ws-1', pluginId: 'periodic-notes', settings: currentSettings })),
    settings: {
      get: vi.fn(async (key?: string) => (key ? currentSettings[key] : currentSettings)),
      set: vi.fn(async (key: string, value: unknown) => {
        currentSettings[key] = value;
      }),
      onDidChange: vi.fn((cb: (e: { keys: string[] }) => Promise<void> | void) => {
        settingsListeners.push(cb);
        return () => {};
      }),
    },
    lifecycle: {
      onDeactivate: vi.fn((cb: () => Promise<void> | void) => {
        deactivators.push(cb);
        return () => {};
      }),
    },
    documents: {
      query: vi.fn(async (opts?: { pathPrefix?: string }) => {
        const items: PluginDocumentEntry[] = [...docs.values()]
          .filter((d) => !opts?.pathPrefix || d.path.startsWith(`${opts.pathPrefix}/`) || d.path === opts.pathPrefix)
          .map((d) => ({ id: d.id, name: d.path.split('/').at(-1)!, path: d.path, readOnly: false }));
        return { items };
      }),
      read: vi.fn(async (fileId: string) => {
        const doc = docs.get(fileId);
        if (!doc) throw new Error('NOT_FOUND');
        return { ...doc };
      }),
      create: vi.fn(async (path: string, content: string, createOptions?: { createParents?: boolean }) => {
        const slash = path.lastIndexOf('/');
        if (slash > 0) {
          const parent = path.slice(0, slash);
          if (!folders.has(parent)) {
            if (!createOptions?.createParents) {
              throw new Error('目标文件夹不存在，请先创建文件夹');
            }
            recordParents(path);
          }
        }
        const id = `doc-${seq++}`;
        docs.set(id, { id, path, content, hash: makeHash(content) });
        return { id, path };
      }),
      edit: vi.fn(async (fileId: string, edits: PluginTextEdit[], baseHash: string) => {
        const doc = docs.get(fileId);
        if (!doc) throw new Error('NOT_FOUND');
        if (doc.hash !== baseHash) {
          const err = new Error('stale') as Error & { code: string };
          err.code = 'STALE_BASELINE';
          throw err;
        }
        let next = doc.content;
        for (const edit of [...edits].sort((a, b) => b.from - a.from)) {
          next = next.slice(0, edit.from) + edit.insert + next.slice(edit.to);
        }
        doc.content = next;
        doc.hash = makeHash(next);
        return { id: doc.id, hash: doc.hash, status: 'saved' as const };
      }),
      open: vi.fn(async (fileId: string) => {
        activeId = fileId;
        opened.push(fileId);
      }),
    },
    editor: {
      active: vi.fn(async () => {
        if (!activeId || !docs.has(activeId)) return null;
        const doc = docs.get(activeId)!;
        return { fileId: doc.id, path: doc.path, mode: 'rich', readOnly: false, selection: { from: 0, to: 0 }, selectedText: '', hash: doc.hash };
      }),
    },
    commands: {
      register: vi.fn(async (id: string, handler: (ctx?: unknown) => Promise<void> | void) => {
        commands.set(id, handler);
      }),
    },
    views: {
      render: vi.fn(async (id: string, tree: unknown) => {
        renderedViews.set(id, tree);
      }),
      onAction: vi.fn((id: string, handler: (event: { action: string; values: Record<string, string> }) => Promise<void> | void) => {
        viewActions.set(id, handler);
        return () => {
          viewActions.delete(id);
        };
      }),
      renderCustom: vi.fn(async (_id: string, state: PluginJson) => {
        lastNavState = state;
      }),
      onMessage: vi.fn((_id: string, handler: (msg: PluginJson) => Promise<void> | void) => {
        navMessageHandler = handler;
        return () => {
          navMessageHandler = undefined;
        };
      }),
      registerUiTreeProvider: vi.fn((_id: string, provider: PluginUiTreeProvider) => {
        uiTreeProvider = provider;
        return () => {
          uiTreeProvider = undefined;
        };
      }),
    },
    ui: {
      pick: vi.fn(async () => pickAnswer),
      prompt: vi.fn(async () => promptAnswer),
      confirm: vi.fn(async () => true),
      toast: vi.fn(async (message: string, tone?: string) => {
        toasts.push({ message, tone });
      }),
    },
    services: {
      register: vi.fn(async (name: string, handler: (payload: PluginJson, caller: { pluginId: string }) => Promise<PluginJson> | PluginJson) => {
        services.set(name, handler);
      }),
      available: vi.fn(async (pluginId: string, service: string) => {
        if (pluginId === 'plans' && service === 'agenda') {
          return options?.plansAvailable ?? Boolean(options?.agendaByDate);
        }
        if (pluginId === 'templates' && (service === 'list' || service === 'render')) {
          return options?.templatesAvailable ?? Boolean(options?.workspaceTemplates || options?.renderTemplate);
        }
        return false;
      }),
      call: vi.fn(async (pluginId: string, service: string, payload?: PluginJson) => {
        if (pluginId === 'plans' && service === 'agenda') {
          const date = (payload as { date?: string })?.date ?? '';
          return { date, items: options?.agendaByDate?.[date] ?? [] };
        }
        if (pluginId === 'templates' && service === 'list') {
          const items = (options?.workspaceTemplates ?? []).map(({ content: _content, ...meta }) => meta);
          return { templates: items };
        }
        if (pluginId === 'templates' && service === 'render') {
          const req = (payload ?? {}) as {
            templateId?: string;
            content?: string;
            variables?: Record<string, string>;
            weekStart?: 'monday' | 'sunday';
            now?: string;
          };
          if (options?.renderTemplate) return options.renderTemplate(req);
          const matched = req.templateId
            ? options?.workspaceTemplates?.find((item) => item.id === req.templateId)
            : undefined;
          const base = req.content ?? matched?.content;
          if (base === undefined) throw new Error('NOT_FOUND');
          const vars = req.variables ?? {};
          const rendered = renderPeriodicTemplate(base, {
            period: 'day',
            date: vars.date ?? '2026-12-11',
            title: vars.title ?? '',
            weekStart: req.weekStart ?? 'monday',
            now: req.now ? new Date(req.now) : undefined,
            agenda: vars.agenda ?? '',
          });
          return { content: rendered, ...(req.templateId ? { templateId: req.templateId } : {}), variables: [], unresolved: [] };
        }
        throw new Error('UNAVAILABLE');
      }),
    },
    assistant: {
      registerTool: vi.fn(async (name: string, handler: (args: Record<string, unknown>, ctx: { workspaceId: string }) => Promise<PluginJson> | PluginJson) => {
        tools.set(name, handler);
      }),
      registerContextProvider: vi.fn(async (id: string, handler: (q: string, ctx: { workspaceId: string }) => Promise<unknown> | unknown) => {
        contextProviders.set(id, handler);
      }),
    },
    events: {
      subscribe: vi.fn((handler: (event: PluginEvent) => Promise<void> | void) => {
        eventListeners.push(handler);
        return () => {};
      }),
    },
  } as unknown as TanoPluginApi;

  return {
    tano,
    docs,
    folders,
    commands,
    services,
    tools,
    contextProviders,
    toasts,
    opened,
    getLastNavState: () => lastNavState,
    getRenderedView: (id: string) => renderedViews.get(id),
    triggerViewAction: (id: string, action: string, values: Record<string, string> = {}) =>
      viewActions.get(id)?.({ action, values }),
    getSettings: () => ({ ...currentSettings }),
    getUiTreeProvider: () => uiTreeProvider,
    sendNavMessage: (msg: PluginJson) => navMessageHandler?.(msg),
    setPick: (v: string | null) => {
      pickAnswer = v;
    },
    setPrompt: (v: string | null) => {
      promptAnswer = v;
    },
    emitEvent: async (event: PluginEvent) => {
      if (event.type === 'workspace.changed') activeId = event.fileId;
      for (const listener of eventListeners) await listener(event);
    },
    deactivate: async () => {
      for (const fn of deactivators) await fn();
    },
  };
}

describe('periodic-notes worker integration', () => {
  it('never overwrites an existing non-periodic file with the same path', async () => {
    const rt = createMockPluginRuntime({
      settings: { 'daily.folder': '日记' },
      initialDocs: {
        '日记/2026-12-11.md': '# 我的普通笔记\n\n绝不能被覆盖的内容\n',
      },
    });
    await activate(rt.tano);

    const resolve = rt.services.get('resolve')!;
    const res = (await resolve({ period: 'day', date: '2026-12-11', create: true }, { pluginId: 'tano.plans' })) as Record<string, unknown>;
    expect(res.conflict).toBe(true);
    expect(res.created).toBe(false);
    expect(res.fileId).toBeUndefined();
    expect(rt.tano.documents.create).not.toHaveBeenCalled();

    const untouched = [...rt.docs.values()].find((d) => d.path === '日记/2026-12-11.md')!;
    expect(untouched.content).toBe('# 我的普通笔记\n\n绝不能被覆盖的内容\n');
  });

  it('resolves daily note with optional {{agenda}} from plans.agenda and degrades cleanly when plans is absent', async () => {
    const rtWithPlans = createMockPluginRuntime({
      plansAvailable: true,
      agendaByDate: {
        '2026-12-11': [
          { title: '设计评审', time: '10:00–11:00', checkable: false },
          { title: '提交报告', time: '截止', checkable: true, completed: false },
        ],
      },
    });
    await activate(rtWithPlans.tano);
    const created = (await rtWithPlans.services.get('resolve')!(
      { period: 'day', date: '2026-12-11', create: true },
      { pluginId: 'tano.plans' },
    )) as { fileId: string; created: boolean };
    expect(created.created).toBe(true);
    const doc = rtWithPlans.docs.get(created.fileId)!;
    expect(doc.content).toContain('- 10:00–11:00 设计评审');
    expect(doc.content).toContain('- [ ] 截止 提交报告');

    // Without plans available: creates cleanly with empty {{agenda}}
    const rtWithoutPlans = createMockPluginRuntime({ plansAvailable: false });
    await activate(rtWithoutPlans.tano);
    const created2 = (await rtWithoutPlans.services.get('resolve')!(
      { period: 'day', date: '2026-12-11', create: true },
      { pluginId: 'other' },
    )) as { fileId: string; created: boolean };
    expect(created2.created).toBe(true);
    expect(rtWithoutPlans.docs.get(created2.fileId)!.content).not.toContain('{{agenda}}');
  });

  it('shows navigation bar only on periodic notes and hides it on ordinary documents', async () => {
    const rt = createMockPluginRuntime({
      initialDocs: {
        '普通文档.md': '# 普通文档\n',
      },
    });
    await activate(rt.tano);

    // Create and open today's note via command
    await rt.commands.get('open-daily')!();
    const navOnPeriodic = rt.getLastNavState() as Record<string, unknown>;
    expect(navOnPeriodic).toMatchObject({ visible: true, period: 'day' });
    expect(rt.getUiTreeProvider()?.provideChildren()).toHaveLength(1);

    // Switch to ordinary document -> nav hides (null)
    const plainDoc = [...rt.docs.values()].find((d) => d.path === '普通文档.md')!;
    await rt.emitEvent({ type: 'workspace.changed', fileId: plainDoc.id });
    expect(rt.getLastNavState()).toBeNull();
    expect(rt.getUiTreeProvider()?.provideChildren()).toEqual([]);

    // Navigate via nav message to weekly note -> creates and shows weekly nav
    await rt.sendNavMessage({ type: 'navigate', period: 'week', date: '2026-12-07' });
    expect(rt.getLastNavState()).toMatchObject({ visible: true, period: 'week' });
  });

  it('supports quick capture with multiple targets via ui.pick + ui.prompt and read -> edit baseline', async () => {
    const rt = createMockPluginRuntime({
      initialDocs: {
        '收集箱.md': '# 收集箱\n\n## 灵感\n\n- 旧灵感\n',
      },
      settings: {
        'capture.timestamp': false,
        'capture.targets': ['收集箱.md :: ## 灵感'],
      },
    });
    await activate(rt.tano);

    rt.setPick('file:收集箱.md:## 灵感');
    rt.setPrompt('新的周期笔记想法');
    await rt.commands.get('quick-capture')!();

    expect(rt.tano.ui.pick).toHaveBeenCalledTimes(1);
    expect(rt.tano.documents.edit).toHaveBeenCalledTimes(1);
    const inbox = [...rt.docs.values()].find((d) => d.path === '收集箱.md')!;
    expect(inbox.content).toContain('- 旧灵感\n- 新的周期笔记想法\n');
  });

  it('provides assistant tools (append_to_daily_note, open_periodic_note) and @daily-note context obeying maxBytes', async () => {
    const rt = createMockPluginRuntime({
      settings: { 'capture.timestamp': false },
    });
    await activate(rt.tano);

    const appendTool = rt.tools.get('append_to_daily_note')!;
    const openTool = rt.tools.get('open_periodic_note')!;
    const dailyCtx = rt.contextProviders.get('daily-note')!;

    // Before creation, open_periodic_note (read) reports not found without writing
    const missing = (await openTool({ period: 'day', offset: 0 }, { workspaceId: 'ws-1' })) as Record<string, unknown>;
    expect(missing.found).toBe(false);
    expect(rt.tano.documents.create).not.toHaveBeenCalled();

    // append_to_daily_note creates today's note and appends entry
    const appended = (await appendTool({ text: '助手记录条目', heading: '## 记录' }, { workspaceId: 'ws-1' })) as {
      fileId: string;
      path: string;
    };
    expect(appended.fileId).toBeTruthy();
    expect(rt.docs.get(appended.fileId)!.content).toContain('- 助手记录条目');

    // Now open_periodic_note finds and opens it
    const opened = (await openTool({ period: 'day', offset: 0 }, { workspaceId: 'ws-1' })) as Record<string, unknown>;
    expect(opened.found).toBe(true);
    expect(opened.opened).toBe(true);

    // Put oversized content (> 8000 bytes) and verify @daily-note truncates within maxBytes
    const doc = rt.docs.get(appended.fileId)!;
    doc.content = `---\nperiodic: day\n---\n# 今日\n${'中文内容测试'.repeat(600)}`;
    const ctxResult = (await dailyCtx('', { workspaceId: 'ws-1' })) as { content: string; metadata: { truncated: boolean } };
    expect(ctxResult.metadata.truncated).toBe(true);
    expect(new TextEncoder().encode(ctxResult.content).length).toBeLessThanOrEqual(8000);

    await rt.deactivate();
  });

  it('creates missing multi-level custom folders on first periodic note and capture creation via createParents: true', async () => {
    const rt = createMockPluginRuntime({
      settings: {
        'daily.folder': '工作日志/2026/12月',
        'daily.format': 'YYYY-MM-DD',
        'capture.timestamp': false,
      },
    });
    await activate(rt.tano);

    const resolve = rt.services.get('resolve')!;
    const daily = (await resolve(
      { period: 'day', date: '2026-12-11', create: true },
      { pluginId: 'tano.plans' },
    )) as { fileId: string; path: string; created: boolean };

    expect(daily.created).toBe(true);
    expect(daily.path).toBe('工作日志/2026/12月/2026-12-11.md');
    expect(rt.folders.has('工作日志')).toBe(true);
    expect(rt.folders.has('工作日志/2026')).toBe(true);
    expect(rt.folders.has('工作日志/2026/12月')).toBe(true);
    expect(rt.tano.documents.create).toHaveBeenCalledWith(
      '工作日志/2026/12月/2026-12-11.md',
      expect.stringContaining('periodic: day'),
      { createParents: true },
    );

    const capture = rt.services.get('capture')!;
    const captured = (await capture(
      { text: '新灵感', target: { path: '收集箱/季度/Q4.md', heading: '## 灵感' } },
      { pluginId: 'tano.assistant' },
    )) as { fileId: string; path: string; created: boolean };
    expect(captured.created).toBe(true);
    expect(captured.path).toBe('收集箱/季度/Q4.md');
    expect(rt.folders.has('收集箱/季度')).toBe(true);
    expect(rt.tano.documents.create).toHaveBeenCalledWith(
      '收集箱/季度/Q4.md',
      expect.stringContaining('- 新灵感'),
      { createParents: true },
    );
  });

  it('uses templates.list and templates.render when tano.templates is available (workspace template + preferred rendering)', async () => {
    const rt = createMockPluginRuntime({
      templatesAvailable: true,
      workspaceTemplates: [
        {
          id: 'ws-daily-1',
          name: '工作区每日复盘',
          shape: 'page',
          source: 'workspace',
          variables: ['date', 'weekday', 'custom_ext'],
          content: '# {{date:YYYY年M月D日}} {{weekday}}\n\n扩展：{{custom_ext}}\n',
        },
      ],
      renderTemplate: (req) => {
        const raw =
          req.templateId === 'ws-daily-1'
            ? '# {{date:YYYY年M月D日}} {{weekday}}\n\n扩展：{{custom_ext}}\n'
            : req.content ?? '';
        const base = renderPeriodicTemplate(raw, {
          period: 'day',
          date: req.variables?.date ?? '2026-12-11',
          title: req.variables?.title ?? '',
          weekStart: req.weekStart ?? 'monday',
          agenda: req.variables?.agenda ?? '',
        });
        return {
          content: base.replace('{{custom_ext}}', '来自变量提供者'),
          ...(req.templateId ? { templateId: req.templateId } : {}),
          variables: ['date', 'weekday', 'custom_ext'],
          unresolved: [],
        };
      },
    });
    await activate(rt.tano);

    // Settings view lists workspace templates and lets user pick one directly
    const view = rt.getRenderedView('template-settings');
    expect(JSON.stringify(view)).toContain('选择每日笔记模板');
    rt.setPick('ws-daily-1');
    await rt.triggerViewAction('template-settings', 'select-day');
    expect(rt.getSettings()['daily.template-id']).toBe('ws-daily-1');

    // Creating a daily note calls templates.render with templateId
    const res = (await rt.services.get('resolve')!(
      { period: 'day', date: '2026-12-11', create: true },
      { pluginId: 'tano.plans' },
    )) as { fileId: string; created: boolean };
    expect(res.created).toBe(true);
    expect(rt.tano.services.call).toHaveBeenCalledWith(
      'templates',
      'render',
      expect.objectContaining({ templateId: 'ws-daily-1' }),
    );
    expect(rt.docs.get(res.fileId)!.content).toContain('# 2026年12月11日 星期五');
    expect(rt.docs.get(res.fileId)!.content).toContain('扩展：来自变量提供者');

    // Default / ordinary Markdown templates also preferentially call templates.render({ content })
    const weekRes = (await rt.services.get('resolve')!(
      { period: 'week', date: '2026-12-11', create: true },
      { pluginId: 'tano.plans' },
    )) as { fileId: string; created: boolean };
    expect(weekRes.created).toBe(true);
    expect(rt.tano.services.call).toHaveBeenCalledWith(
      'templates',
      'render',
      expect.objectContaining({ content: expect.stringContaining('# {{week}} 周记') }),
    );

    await rt.deactivate();
  });

  it('degrades to ordinary Markdown template file and built-in default template when tano.templates is unavailable', async () => {
    const rt = createMockPluginRuntime({
      templatesAvailable: false,
      initialDocs: {
        '模板/普通日记.md': '# 普通模板 {{date:YYYY年M月D日}} {{weekday}}\n\n昨日：{{yesterday}}\n',
      },
      settings: {
        'daily.template-id': 'ws-daily-1',
        'daily.template': '模板/普通日记.md',
      },
    });
    await activate(rt.tano);

    // Settings view shows clean fallback message without workspace template picker buttons
    const view = JSON.stringify(rt.getRenderedView('template-settings'));
    expect(view).toContain('未启用');
    expect(view).not.toContain('select-day');

    // Daily note falls back to ordinary Markdown file with local renderPeriodicTemplate
    const dailyRes = (await rt.services.get('resolve')!(
      { period: 'day', date: '2026-12-11', create: true },
      { pluginId: 'tano.plans' },
    )) as { fileId: string; created: boolean };
    expect(dailyRes.created).toBe(true);
    expect(rt.docs.get(dailyRes.fileId)!.content).toContain('# 普通模板 2026年12月11日 星期五');
    expect(rt.docs.get(dailyRes.fileId)!.content).toContain('昨日：2026-12-10');

    // Weekly note without ordinary file falls back to built-in default template
    const weeklyRes = (await rt.services.get('resolve')!(
      { period: 'week', date: '2026-12-11', create: true },
      { pluginId: 'tano.plans' },
    )) as { fileId: string; created: boolean };
    expect(weeklyRes.created).toBe(true);
    expect(rt.docs.get(weeklyRes.fileId)!.content).toContain('# 2026-W50 周记');
    expect(rt.tano.services.call).not.toHaveBeenCalledWith('templates', 'render', expect.anything());

    await rt.deactivate();
  });
});
