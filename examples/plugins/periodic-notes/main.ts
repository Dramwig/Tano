// SPDX-License-Identifier: Apache-2.0
import type {
  PluginAssistantContextResult,
  PluginDocumentEntry,
  PluginJson,
  PluginViewNode,
  TanoPluginApi,
} from '@tano.page/protocol/plugin-sdk';
import {
  PERIOD_LABELS,
  PERIOD_SETTING_PREFIX,
  basenameWithoutExtension,
  buildNavState,
  buildPeriodicTemplateVariables,
  buildTemplateSettingsView,
  computeCaptureEdit,
  defaultTemplateForPeriod,
  ensurePeriodicFrontmatter,
  formatAgendaItems,
  formatCaptureLine,
  formatLocalDate,
  formatPeriodicPath,
  isPeriodicNoteContent,
  normalizeHeading,
  normalizeRelativePath,
  parseCaptureTargets,
  parseLocalDate,
  parsePeriodicPath,
  renderPeriodicTemplate,
  resolveSettings,
  shiftPeriod,
  startOfPeriod,
  truncateUtf8Bytes,
  type AgendaItem,
  type ParsedCaptureTarget,
  type PeriodicNavState,
  type PeriodicNotesSettings,
  type PeriodicPeriod,
  type WorkspaceTemplateOption,
} from './model';

const DAILY_CONTEXT_MAX_BYTES = 8000;

export interface ResolvePeriodicResult {
  fileId: string | null;
  path: string;
  created: boolean;
  existed: boolean;
  conflict: boolean;
  reason?: string;
}

export interface CapturePeriodicResult {
  fileId: string;
  path: string;
  heading: string;
  line: string;
  created: boolean;
}

function errorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string') {
    return (error as { code: string }).code;
  }
  return '';
}

function friendlyErrorMessage(error: unknown): string {
  const code = errorCode(error);
  if (code === 'READ_ONLY') return '当前工作区为只读，无法创建或修改笔记';
  if (code === 'CONFLICT' || code === 'STALE_BASELINE') {
    return '文档在写入期间已被外部修改，已取消本次写入以避免覆盖，请重试';
  }
  if (code === 'PERMISSION_DENIED') return '插件缺少所需文档权限，请在插件详情中核对权限';
  return error instanceof Error ? error.message : String(error);
}

async function listAllDocuments(
  tano: TanoPluginApi,
  pathPrefix?: string,
): Promise<PluginDocumentEntry[]> {
  const all: PluginDocumentEntry[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 50; page++) {
    const res = await tano.documents.query({
      ...(pathPrefix ? { pathPrefix } : {}),
      limit: 100,
      ...(cursor ? { cursor } : {}),
    });
    all.push(...res.items);
    if (!res.nextCursor) break;
    cursor = res.nextCursor;
  }
  return all;
}

async function findDocumentByPath(
  tano: TanoPluginApi,
  targetPath: string,
): Promise<PluginDocumentEntry | undefined> {
  const normalized = targetPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const slashIdx = normalized.lastIndexOf('/');
  const prefix = slashIdx > 0 ? normalized.slice(0, slashIdx) : undefined;
  const docs = await listAllDocuments(tano, prefix);
  return docs.find((entry) => entry.path.replace(/\\/g, '/') === normalized);
}

async function readDailyAgenda(tano: TanoPluginApi, dateStr: string): Promise<string> {
  try {
    const available = await tano.services.available('plans', 'agenda');
    if (!available) return '';
    const response = await tano.services.call<{ items?: AgendaItem[] }>('plans', 'agenda', {
      date: dateStr,
    });
    if (!response || typeof response !== 'object' || !Array.isArray(response.items)) return '';
    return formatAgendaItems(response.items);
  } catch {
    // Optional dependency on tano.plans: degrade silently when unavailable.
    return '';
  }
}

async function isTemplatesServiceAvailable(
  tano: TanoPluginApi,
  service: 'list' | 'render',
): Promise<boolean> {
  try {
    return Boolean(await tano.services.available('templates', service));
  } catch {
    return false;
  }
}

async function listWorkspaceTemplates(
  tano: TanoPluginApi,
): Promise<{ available: boolean; templates: WorkspaceTemplateOption[]; error?: string }> {
  const available = await isTemplatesServiceAvailable(tano, 'list');
  if (!available) return { available: false, templates: [] };
  try {
    const response = await tano.services.call<{ templates?: WorkspaceTemplateOption[] }>(
      'templates',
      'list',
      { shape: 'page' },
    );
    const items = Array.isArray(response?.templates) ? response.templates : [];
    return { available: true, templates: items };
  } catch (error) {
    return {
      available: true,
      templates: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function renderWithTemplatesService(
  tano: TanoPluginApi,
  payload: {
    templateId?: string;
    content?: string;
    variables: Record<string, string>;
    weekStart: 'monday' | 'sunday';
    now: Date;
  },
): Promise<string | null> {
  if (!(await isTemplatesServiceAvailable(tano, 'render'))) {
    return null;
  }
  const response = await tano.services.call<{ content?: string }>('templates', 'render', {
    ...(payload.templateId ? { templateId: payload.templateId } : {}),
    ...(payload.content !== undefined ? { content: payload.content } : {}),
    variables: payload.variables,
    weekStart: payload.weekStart,
    now: payload.now.toISOString(),
  });
  if (response && typeof response === 'object' && typeof response.content === 'string') {
    return response.content;
  }
  return null;
}

async function loadTemplateSource(
  tano: TanoPluginApi,
  period: PeriodicPeriod,
  settings: PeriodicNotesSettings,
): Promise<{ source: string; warning?: string }> {
  const configured = settings.periods[period].template;
  if (!configured) {
    return { source: defaultTemplateForPeriod(period) };
  }
  try {
    const templatePath = configured.endsWith('.md') ? configured : `${configured}.md`;
    const entry = await findDocumentByPath(tano, templatePath);
    if (!entry) {
      return {
        source: defaultTemplateForPeriod(period),
        warning: `未找到模板文件「${templatePath}」，已使用内置模板`,
      };
    }
    const doc = await tano.documents.read(entry.id);
    return { source: doc.content };
  } catch {
    return {
      source: defaultTemplateForPeriod(period),
      warning: `读取模板文件「${configured}」失败，已使用内置模板`,
    };
  }
}

export default async function activate(tano: TanoPluginApi) {
  let settings: PeriodicNotesSettings = resolveSettings((await tano.context()).settings);
  let activeFileId: string | undefined;
  let currentNavState: PeriodicNavState | null = null;
  let navTicket = 0;

  async function refreshSettings() {
    try {
      const raw = await tano.settings.get();
      settings = resolveSettings(raw);
    } catch {
      const ctx = await tano.context();
      settings = resolveSettings(ctx.settings);
    }
  }

  async function resolvePeriodicNote(
    period: PeriodicPeriod,
    dateInput: Date | string,
    options?: { create?: boolean; now?: Date },
  ): Promise<ResolvePeriodicResult & { warning?: string }> {
    const cfg = settings.periods[period];
    if (!cfg.enabled) {
      throw new Error(`未启用${PERIOD_LABELS[period]}，请在周期笔记设置中开启`);
    }
    const anchor = startOfPeriod(parseLocalDate(dateInput), period, settings.weekStart);
    const canonicalDate = formatLocalDate(anchor);
    const path = formatPeriodicPath(period, anchor, settings);
    const existing = await findDocumentByPath(tano, path);

    if (existing) {
      const doc = await tano.documents.read(existing.id);
      if (!isPeriodicNoteContent(doc.content, period)) {
        return {
          fileId: null,
          path,
          created: false,
          existed: true,
          conflict: true,
          reason: `同名文件「${path}」已存在且不是${PERIOD_LABELS[period]}，已保留原文件未覆盖`,
        };
      }
      return {
        fileId: existing.id,
        path: existing.path,
        created: false,
        existed: true,
        conflict: false,
      };
    }

    if (!options?.create) {
      return {
        fileId: null,
        path,
        created: false,
        existed: false,
        conflict: false,
      };
    }

    const now = options?.now ?? new Date();
    const agenda = period === 'day' ? await readDailyAgenda(tano, canonicalDate) : '';
    const title = basenameWithoutExtension(path);
    const renderOptions = {
      period,
      date: anchor,
      title,
      weekStart: settings.weekStart,
      now,
      agenda,
    };
    const variables = buildPeriodicTemplateVariables(renderOptions);

    let rendered: string | undefined;
    let warning: string | undefined;

    // Path 1: Workspace/builtin template ID via optional `templates.render` capability.
    if (cfg.templateId) {
      try {
        const viaService = await renderWithTemplatesService(tano, {
          templateId: cfg.templateId,
          variables,
          weekStart: settings.weekStart,
          now,
        });
        if (viaService !== null) {
          rendered = viaService;
        } else {
          warning = `文档模板模块未启用，模板「${cfg.templateId}」已退回普通模板文件或内置默认模板`;
        }
      } catch {
        warning = `未能渲染工作区模板「${cfg.templateId}」，已退回普通模板文件或内置默认模板`;
      }
    }

    // Path 2: Ordinary Markdown template file or built-in default template.
    // Preferentially renders through `templates.render` (for shared variable providers),
    // falling back to local `renderPeriodicTemplate` when `tano.templates` is absent.
    if (rendered === undefined) {
      const loaded = await loadTemplateSource(tano, period, settings);
      if (loaded.warning) {
        warning = warning ? `${warning}；${loaded.warning}` : loaded.warning;
      }
      try {
        const viaService = await renderWithTemplatesService(tano, {
          content: loaded.source,
          variables,
          weekStart: settings.weekStart,
          now,
        });
        rendered = viaService ?? renderPeriodicTemplate(loaded.source, renderOptions);
      } catch {
        rendered = renderPeriodicTemplate(loaded.source, renderOptions);
      }
    }
    const content = ensurePeriodicFrontmatter(rendered, period, canonicalDate);
    const created = await tano.documents.create(path, content, { createParents: true });
    return {
      fileId: created.id,
      path: created.path,
      created: true,
      existed: false,
      conflict: false,
      ...(warning ? { warning } : {}),
    };
  }

  async function openPeriodicNote(period: PeriodicPeriod, dateInput: Date | string) {
    try {
      const result = await resolvePeriodicNote(period, dateInput, { create: true });
      if (result.conflict || !result.fileId) {
        await tano.ui.toast(result.reason ?? `无法打开${PERIOD_LABELS[period]}`, 'warning');
        return result;
      }
      if (result.warning) {
        await tano.ui.toast(result.warning, 'warning');
      }
      await tano.documents.open(result.fileId);
      activeFileId = result.fileId;
      await refreshNavForFile(result.fileId);
      return result;
    } catch (error) {
      await tano.ui.toast(friendlyErrorMessage(error), 'error');
      throw error;
    }
  }

  async function appendCapture(options: {
    text: string;
    targetPath?: string;
    heading?: string;
    date?: string;
    timestamp?: boolean;
    now?: Date;
  }): Promise<CapturePeriodicResult> {
    const now = options.now ?? new Date();
    const heading = normalizeHeading(options.heading || settings.capture.heading);
    const useTimestamp = options.timestamp ?? settings.capture.timestamp;
    const line = formatCaptureLine(options.text, { timestamp: useTimestamp, now });

    let fileId: string;
    let path: string;
    let created = false;

    const customPath = options.targetPath?.trim() ? normalizeRelativePath(options.targetPath.trim()) : '';
    if (!customPath) {
      const targetDate = options.date ? parseLocalDate(options.date) : now;
      const resolved = await resolvePeriodicNote('day', targetDate, { create: true, now });
      if (resolved.conflict || !resolved.fileId) {
        throw new Error(resolved.reason ?? '今日笔记路径存在非周期文件冲突，未写入');
      }
      fileId = resolved.fileId;
      path = resolved.path;
      created = resolved.created;
    } else {
      const mdPath = customPath.endsWith('.md') ? customPath : `${customPath}.md`;
      const existing = await findDocumentByPath(tano, mdPath);
      if (existing) {
        fileId = existing.id;
        path = existing.path;
      } else {
        const title = basenameWithoutExtension(mdPath);
        const createdDoc = await tano.documents.create(mdPath, `# ${title}\n\n${heading}\n\n${line}\n`, {
          createParents: true,
        });
        return { fileId: createdDoc.id, path: createdDoc.path, heading, line, created: true };
      }
    }

    // Read fresh baseline hash and apply minimal UTF-16 edit.
    const doc = await tano.documents.read(fileId);
    const edit = computeCaptureEdit(doc.content, heading, line);
    await tano.documents.edit(fileId, [edit], doc.hash);
    return { fileId, path, heading, line, created };
  }

  async function refreshNavForFile(fileId?: string) {
    const ticket = ++navTicket;
    try {
      let resolvedId = fileId;
      if (!resolvedId) {
        const active = await tano.editor.active();
        resolvedId = active?.fileId;
      }
      if (ticket !== navTicket) return;
      if (!resolvedId) {
        currentNavState = null;
        await tano.views.renderCustom('nav', null);
        return;
      }
      const doc = await tano.documents.read(resolvedId);
      if (ticket !== navTicket) return;

      const identity = parsePeriodicPath(doc.path, settings);
      if (!identity || !isPeriodicNoteContent(doc.content, identity.period)) {
        currentNavState = null;
        await tano.views.renderCustom('nav', null);
        return;
      }

      const docs = await listAllDocuments(tano);
      if (ticket !== navTicket) return;
      const existingPaths = new Set(docs.map((item) => item.path.replace(/\\/g, '/')));
      const state = buildNavState(identity, doc.id, settings, { existingPaths });
      currentNavState = state;
      await tano.views.renderCustom('nav', state as unknown as PluginJson);
    } catch {
      if (ticket === navTicket) {
        currentNavState = null;
        await tano.views.renderCustom('nav', null).catch(() => {});
      }
    }
  }

  // ---- Commands ----
  await tano.commands.register('open-daily', async () => {
    await openPeriodicNote('day', new Date());
  });
  await tano.commands.register('open-weekly', async () => {
    await openPeriodicNote('week', new Date());
  });
  await tano.commands.register('open-monthly', async () => {
    await openPeriodicNote('month', new Date());
  });
  await tano.commands.register('open-yearly', async () => {
    await openPeriodicNote('year', new Date());
  });

  await tano.commands.register('quick-capture', async () => {
    try {
      const targets = parseCaptureTargets(settings);
      let chosen: ParsedCaptureTarget = targets[0]!;
      if (targets.length > 1) {
        const picked = await tano.ui.pick({
          title: '选择捕获目标',
          placeholder: '搜索或选择记录目标…',
          items: targets.map((item) => ({
            id: item.id,
            label: item.label,
            detail: item.isDaily ? '按今日笔记模板自动创建' : item.path,
          })),
        });
        if (!picked) return;
        const matched = targets.find((item) => item.id === picked);
        if (!matched) return;
        chosen = matched;
      }

      const text = await tano.ui.prompt({
        title: `快速记录 · ${chosen.label}`,
        placeholder: '输入一行记录内容…',
        confirmLabel: '记录',
      });
      if (!text || !text.trim()) return;

      const result = await appendCapture({
        text,
        targetPath: chosen.isDaily ? undefined : chosen.path,
        heading: chosen.heading,
      });
      await tano.ui.toast(`已记录到「${result.path}」`, 'success');
    } catch (error) {
      await tano.ui.toast(friendlyErrorMessage(error), 'error');
    }
  });

  async function refreshTemplateSettingsView() {
    if (typeof tano.views.render !== 'function') return;
    try {
      const state = await listWorkspaceTemplates(tano);
      const tree = buildTemplateSettingsView(settings, state);
      await tano.views.render('template-settings', tree as unknown as PluginViewNode);
    } catch {
      // Settings view may not be mounted in lightweight runtimes.
    }
  }

  async function pickWorkspaceTemplateForPeriod(period: PeriodicPeriod) {
    const state = await listWorkspaceTemplates(tano);
    if (!state.available) {
      await tano.ui.toast('文档模板模块未启用，请在设置中填写普通 Markdown 模板文件路径', 'warning');
      await refreshTemplateSettingsView();
      return;
    }
    const items = [
      {
        id: '__clear__',
        label: '不使用工作区模板（退回普通模板文件或默认模板）',
        detail: settings.periods[period].template
          ? `当前普通模板文件：${settings.periods[period].template}`
          : '使用周期笔记自带默认模板',
      },
      ...state.templates.map((tpl) => ({
        id: tpl.id,
        label: `${tpl.source === 'workspace' ? '[工作区]' : '[内置]'} ${tpl.name}`,
        detail: tpl.variables.length ? `变量：${tpl.variables.join(', ')}` : '无自定义变量',
      })),
    ];
    const picked = await tano.ui.pick({
      title: `选择${PERIOD_LABELS[period]}模板`,
      placeholder: '搜索工作区或内置单页模板…',
      items,
    });
    if (!picked) return;
    const nextId = picked === '__clear__' ? '' : picked;
    const settingKey = `${PERIOD_SETTING_PREFIX[period]}.template-id`;
    await tano.settings.set(settingKey, nextId);
    await refreshSettings();
    await refreshTemplateSettingsView();
    if (nextId) {
      const matched = state.templates.find((item) => item.id === nextId);
      await tano.ui.toast(`已将${PERIOD_LABELS[period]}模板设为「${matched?.name ?? nextId}」`, 'success');
    } else {
      await tano.ui.toast(`已清除${PERIOD_LABELS[period]}工作区模板，将使用普通模板文件或默认模板`, 'info');
    }
  }

  await tano.commands.register('choose-template', async () => {
    try {
      const periodPicked = await tano.ui.pick({
        title: '选择要配置模板的周期类型',
        items: (['day', 'week', 'month', 'year'] as PeriodicPeriod[]).map((period) => ({
          id: period,
          label: PERIOD_LABELS[period],
          detail: settings.periods[period].templateId
            ? `已选模板 ID：${settings.periods[period].templateId}`
            : settings.periods[period].template || '自带默认模板',
        })),
      });
      if (
        periodPicked !== 'day' &&
        periodPicked !== 'week' &&
        periodPicked !== 'month' &&
        periodPicked !== 'year'
      ) {
        return;
      }
      await pickWorkspaceTemplateForPeriod(periodPicked);
    } catch (error) {
      await tano.ui.toast(friendlyErrorMessage(error), 'error');
    }
  });

  const unsubTemplateSettingsAction = tano.views.onAction?.('template-settings', async ({ action }) => {
    try {
      if (action === 'select-day') await pickWorkspaceTemplateForPeriod('day');
      else if (action === 'select-week') await pickWorkspaceTemplateForPeriod('week');
      else if (action === 'select-month') await pickWorkspaceTemplateForPeriod('month');
      else if (action === 'select-year') await pickWorkspaceTemplateForPeriod('year');
      else if (action === 'refresh-templates') await refreshTemplateSettingsView();
    } catch (error) {
      await tano.ui.toast(friendlyErrorMessage(error), 'error');
    }
  });

  // ---- Navigation Bar View Messages & AUTP Provider ----
  const unsubMessage = tano.views.onMessage('nav', async (message) => {
    if (!message || typeof message !== 'object' || Array.isArray(message)) return;
    const msg = message as Record<string, unknown>;
    if (msg.type === 'navigate') {
      const period = msg.period;
      const date = msg.date;
      if (
        (period === 'day' || period === 'week' || period === 'month' || period === 'year') &&
        typeof date === 'string'
      ) {
        await openPeriodicNote(period, date).catch(() => {});
      }
    }
  });

  const unsubUiTree = tano.views.registerUiTreeProvider?.('nav', {
    provideChildren() {
      const nav = currentNavState;
      if (!nav) return [];
      const buttons = [nav.prev, nav.current, nav.next, ...nav.parents];
      return [
        {
          id: 'periodic-nav',
          kind: 'toolbar',
          label: `${nav.periodLabel}导航：${nav.heading}`,
          state: { period: nav.period, date: nav.date, path: nav.path },
          children: buttons.map((btn) => ({
            id: `periodic-nav-${btn.id}`,
            kind: 'button',
            label: btn.label,
            state: { period: btn.period, date: btn.date, ...(btn.exists !== undefined ? { exists: btn.exists } : {}) },
            actions: [
              {
                name: 'navigate',
                description: btn.title,
                risk: 'read' as const,
              },
            ],
          })),
        },
      ];
    },
    async executeAction(nodeId, action) {
      const nav = currentNavState;
      if (!nav || action !== 'navigate') {
        return { message: '当前文档不是周期笔记' };
      }
      const buttons = [nav.prev, nav.current, nav.next, ...nav.parents];
      const match = buttons.find((btn) => `periodic-nav-${btn.id}` === nodeId);
      if (!match) return { message: `未找到导航按钮：${nodeId}` };
      await openPeriodicNote(match.period, match.date);
      return { message: `已打开 ${match.date} 的${PERIOD_LABELS[match.period]}` };
    },
  });

  // ---- Cross-Module Services (`periodic.resolve` & `periodic.capture`) ----
  await tano.services.register('resolve', async (payload) => {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('resolve 参数必须为对象');
    }
    const req = payload as Record<string, unknown>;
    const period = req.period;
    if (period !== 'day' && period !== 'week' && period !== 'month' && period !== 'year') {
      throw new Error('period 必须为 day、week、month 或 year');
    }
    if (typeof req.date !== 'string' || !req.date.trim()) {
      throw new Error('date 必须为 YYYY-MM-DD 字符串');
    }
    const create = req.create === true;
    const result = await resolvePeriodicNote(period, req.date, { create });
    return {
      ...(result.fileId ? { fileId: result.fileId } : {}),
      path: result.path,
      created: result.created,
      existed: result.existed,
      conflict: result.conflict,
      ...(result.reason ? { reason: result.reason } : {}),
    };
  });

  await tano.services.register('capture', async (payload) => {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('capture 参数必须为对象');
    }
    const req = payload as Record<string, unknown>;
    if (typeof req.text !== 'string' || !req.text.trim()) {
      throw new Error('text 不能为空');
    }
    let targetPath: string | undefined;
    let heading: string | undefined;
    let date: string | undefined;
    let timestamp: boolean | undefined;

    if (typeof req.target === 'string' && req.target.trim()) {
      const sepMatch = /^(.*?)\s*(?:::|\|)\s*(.+)$/.exec(req.target.trim());
      if (sepMatch) {
        const rawPath = sepMatch[1]!.trim();
        targetPath = rawPath === '@daily' || rawPath === '今日笔记' ? undefined : rawPath || undefined;
        heading = sepMatch[2]!.trim();
      } else {
        targetPath = req.target.trim();
      }
    } else if (req.target && typeof req.target === 'object' && !Array.isArray(req.target)) {
      const t = req.target as Record<string, unknown>;
      if (typeof t.path === 'string' && t.path.trim()) targetPath = t.path.trim();
      if (typeof t.heading === 'string' && t.heading.trim()) heading = t.heading.trim();
      if (typeof t.date === 'string' && t.date.trim()) date = t.date.trim();
      if (typeof t.timestamp === 'boolean') timestamp = t.timestamp;
    }

    const result = await appendCapture({ text: req.text, targetPath, heading, date, timestamp });
    return result as unknown as PluginJson;
  });

  // ---- Assistant Tools ----
  await tano.assistant.registerTool('append_to_daily_note', async (args) => {
    const text = typeof args.text === 'string' ? args.text : '';
    const heading = typeof args.heading === 'string' && args.heading.trim() ? args.heading.trim() : undefined;
    const result = await appendCapture({ text, heading });
    return result as unknown as PluginJson;
  });

  await tano.assistant.registerTool('open_periodic_note', async (args): Promise<PluginJson> => {
    const period = args.period;
    if (period !== 'day' && period !== 'week' && period !== 'month' && period !== 'year') {
      throw new Error('period 必须为 day、week、month 或 year');
    }
    const offset = typeof args.offset === 'number' && Number.isInteger(args.offset) ? args.offset : 0;
    const targetDate = shiftPeriod(new Date(), period, offset, settings.weekStart);
    const resolved = await resolvePeriodicNote(period, targetDate, { create: false });
    if (resolved.conflict) {
      return {
        found: false,
        opened: false,
        conflict: true,
        path: resolved.path,
        period,
        date: formatLocalDate(targetDate),
        message: resolved.reason ?? '目标路径存在非周期笔记文件',
      };
    }
    if (!resolved.fileId) {
      return {
        found: false,
        opened: false,
        path: resolved.path,
        period,
        date: formatLocalDate(targetDate),
        message: `该${PERIOD_LABELS[period]}（${resolved.path}）尚未创建`,
      };
    }
    await tano.documents.open(resolved.fileId);
    activeFileId = resolved.fileId;
    await refreshNavForFile(resolved.fileId);
    return {
      found: true,
      opened: true,
      fileId: resolved.fileId,
      path: resolved.path,
      period,
      date: formatLocalDate(targetDate),
    };
  });

  // ---- Assistant Context Provider (`@今日笔记`) ----
  await tano.assistant.registerContextProvider('daily-note', async (): Promise<PluginAssistantContextResult> => {
    const today = new Date();
    const todayStr = formatLocalDate(today);
    if (!settings.periods.day.enabled) {
      return {
        title: '今日笔记',
        content: '每日笔记功能当前已关闭。',
        metadata: { enabled: false, date: todayStr },
      };
    }
    const resolved = await resolvePeriodicNote('day', today, { create: false });
    if (resolved.conflict) {
      return {
        title: '今日笔记',
        content: resolved.reason ?? `路径 ${resolved.path} 存在非周期文件，未自动读取。`,
        metadata: { conflict: true, path: resolved.path, date: todayStr },
      };
    }
    if (!resolved.fileId) {
      return {
        title: '今日笔记',
        content: `今日笔记（${resolved.path}）尚未创建。`,
        metadata: { exists: false, path: resolved.path, date: todayStr },
      };
    }
    const doc = await tano.documents.read(resolved.fileId);
    const { content, truncated } = truncateUtf8Bytes(doc.content, DAILY_CONTEXT_MAX_BYTES);
    return {
      title: `今日笔记（${doc.path}）`,
      content,
      metadata: {
        fileId: doc.id,
        path: doc.path,
        date: todayStr,
        truncated,
      },
    };
  });

  // ---- Live Events & Settings Subscription ----
  const unsubEvents = tano.events.subscribe(
    async (event) => {
      if (event.type === 'workspace.changed') {
        activeFileId = event.fileId;
        await refreshNavForFile(event.fileId);
        await refreshTemplateSettingsView();
        return;
      }
      if (event.type === 'documents.changed') {
        if (event.reset || (activeFileId && event.changes.some((c) => c.id === activeFileId))) {
          await refreshNavForFile(activeFileId);
        }
      }
    },
    { types: ['workspace.changed', 'documents.changed'] },
  );

  const unsubSettings = tano.settings.onDidChange(async () => {
    await refreshSettings();
    await refreshNavForFile(activeFileId);
    await refreshTemplateSettingsView();
  });

  tano.lifecycle.onDeactivate(() => {
    unsubTemplateSettingsAction?.();
    unsubMessage();
    unsubUiTree?.();
    unsubEvents();
    unsubSettings();
  });

  // Initial sync for currently open document and template settings view.
  await refreshNavForFile();
  await refreshTemplateSettingsView();
}
