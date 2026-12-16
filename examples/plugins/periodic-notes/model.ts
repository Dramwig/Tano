// SPDX-License-Identifier: Apache-2.0

export type PeriodicPeriod = 'day' | 'week' | 'month' | 'year';
export type WeekStart = 'monday' | 'sunday';

export interface PeriodConfig {
  enabled: boolean;
  folder: string;
  format: string;
  template: string;
  templateId: string;
}

export interface WorkspaceTemplateOption {
  id: string;
  name: string;
  shape: 'page' | 'pages' | 'folder';
  source: 'builtin' | 'workspace';
  variables: string[];
}

export interface PeriodicNotesSettings {
  weekStart: WeekStart;
  periods: Record<PeriodicPeriod, PeriodConfig>;
  capture: {
    heading: string;
    timestamp: boolean;
    targets: string[];
  };
}

export interface ParsedCaptureTarget {
  id: string;
  label: string;
  /** Empty string means today's daily note. */
  path: string;
  heading: string;
  isDaily: boolean;
}

export interface AgendaItem {
  title: string;
  time?: string;
  kind?: 'timed' | 'all-day' | 'due';
  completed?: boolean;
  checkable?: boolean;
}

export interface ParsedPeriodicIdentity {
  period: PeriodicPeriod;
  /** Canonical local date YYYY-MM-DD (day itself, start of week, 1st of month, or Jan 1). */
  date: string;
  path: string;
}

export interface TextEdit {
  from: number;
  to: number;
  insert: string;
}

export interface NavLinkItem {
  id: string;
  label: string;
  title: string;
  period: PeriodicPeriod;
  date: string;
  exists?: boolean;
}

export interface PeriodicNavState {
  visible: true;
  fileId: string;
  path: string;
  period: PeriodicPeriod;
  date: string;
  heading: string;
  periodLabel: string;
  prev: NavLinkItem;
  current: NavLinkItem;
  next: NavLinkItem;
  parents: NavLinkItem[];
}

export const PERIOD_LABELS: Readonly<Record<PeriodicPeriod, string>> = Object.freeze({
  day: '日记',
  week: '周记',
  month: '月记',
  year: '年记',
});

export const PERIOD_SETTING_PREFIX: Readonly<Record<PeriodicPeriod, string>> = Object.freeze({
  day: 'daily',
  week: 'weekly',
  month: 'monthly',
  year: 'yearly',
});

export const DEFAULT_SETTINGS: PeriodicNotesSettings = {
  weekStart: 'monday',
  periods: {
    day: { enabled: true, folder: '', format: 'YYYY-MM-DD', template: '', templateId: '' },
    week: { enabled: true, folder: '', format: 'YYYY-[W]ww', template: '', templateId: '' },
    month: { enabled: true, folder: '', format: 'YYYY-MM', template: '', templateId: '' },
    year: { enabled: true, folder: '', format: 'YYYY', template: '', templateId: '' },
  },
  capture: {
    heading: '## 记录',
    timestamp: true,
    targets: [],
  },
};

const WEEKDAYS_ZH = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'] as const;
const MS_PER_DAY = 86_400_000;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function pad4(n: number): string {
  return String(n).padStart(4, '0');
}

function utcDayTimestamp(year: number, monthIndex: number, day: number): number {
  return Date.UTC(year, monthIndex, day);
}

/** Normalizes raw plugin settings from `tano.settings.get()` / `tano.context()`. */
export function resolveSettings(raw?: Record<string, unknown> | null): PeriodicNotesSettings {
  const src = raw && typeof raw === 'object' ? raw : {};
  const str = (key: string, fallback: string) =>
    typeof src[key] === 'string' ? (src[key] as string).trim() : fallback;
  const bool = (key: string, fallback: boolean) =>
    typeof src[key] === 'boolean' ? (src[key] as boolean) : fallback;
  const list = (key: string): string[] =>
    Array.isArray(src[key])
      ? (src[key] as unknown[])
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .map((item) => item.trim())
      : [];

  const rawWeekStart = src['week-start'] ?? src.weekStart;
  const weekStart: WeekStart = rawWeekStart === 'sunday' ? 'sunday' : 'monday';
  const heading = str('capture.heading', DEFAULT_SETTINGS.capture.heading) || DEFAULT_SETTINGS.capture.heading;

  const periodCfg = (prefix: string, fallback: PeriodConfig): PeriodConfig => ({
    enabled: bool(`${prefix}.enabled`, fallback.enabled),
    folder: normalizeFolderPath(str(`${prefix}.folder`, fallback.folder)),
    format: str(`${prefix}.format`, fallback.format) || fallback.format,
    template: normalizeRelativePath(str(`${prefix}.template`, fallback.template)),
    templateId: str(`${prefix}.template-id`, str(`${prefix}.templateId`, fallback.templateId)),
  });

  return {
    weekStart,
    periods: {
      day: periodCfg('daily', DEFAULT_SETTINGS.periods.day),
      week: periodCfg('weekly', DEFAULT_SETTINGS.periods.week),
      month: periodCfg('monthly', DEFAULT_SETTINGS.periods.month),
      year: periodCfg('yearly', DEFAULT_SETTINGS.periods.year),
    },
    capture: {
      heading,
      timestamp: bool('capture.timestamp', DEFAULT_SETTINGS.capture.timestamp),
      targets: list('capture.targets'),
    },
  };
}

/** Sanitizes a relative folder path (no leading/trailing slash, no `..`, no `.tano`). */
export function normalizeFolderPath(input: string): string {
  const cleaned = input.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').trim();
  if (!cleaned) return '';
  const segments = cleaned.split('/').filter(Boolean);
  for (const seg of segments) {
    if (seg === '.' || seg === '..' || seg === '.tano' || /[\u0000-\u001f:*?"<>|]/.test(seg)) {
      throw new Error(`文件夹路径无效：${input}`);
    }
  }
  return segments.join('/');
}

/** Sanitizes a relative Markdown file path inside the workspace. */
export function normalizeRelativePath(input: string): string {
  const cleaned = input.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').trim();
  if (!cleaned) return '';
  const segments = cleaned.split('/').filter(Boolean);
  for (const seg of segments) {
    if (seg === '.' || seg === '..' || seg === '.tano' || /[\u0000-\u001f:*?"<>|]/.test(seg)) {
      throw new Error(`文件路径无效：${input}`);
    }
  }
  return segments.join('/');
}

/** Parses `YYYY-MM-DD` (or ISO date prefix) into a local-midnight `Date`, rejecting invalid calendar dates. */
export function parseLocalDate(input: string | Date): Date {
  if (input instanceof Date) {
    if (Number.isNaN(input.getTime())) throw new Error('日期无效');
    return new Date(input.getFullYear(), input.getMonth(), input.getDate());
  }
  const trimmed = String(input ?? '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(trimmed);
  if (!match) throw new Error(`日期格式无效，应为 YYYY-MM-DD：${trimmed}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    throw new Error(`日期不存在：${trimmed}`);
  }
  return date;
}

export function formatLocalDate(date: Date): string {
  return `${pad4(date.getFullYear())}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function formatLocalTime(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** Returns the local start-of-week date for `date` under the configured `weekStart`. */
export function startOfWeek(date: Date, weekStart: WeekStart): Date {
  const dow = date.getDay(); // 0=Sun .. 6=Sat
  const offset = weekStart === 'monday' ? (dow + 6) % 7 : dow;
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - offset);
}

/**
 * Computes week-year and 1-based week number for `date`:
 * - `monday`: ISO 8601 week numbering (Thursday determines week-year; Week 1 contains Jan 4).
 * - `sunday`: Sunday-start week numbering (Week 1 is the Sun–Sat week containing Jan 1;
 *   Saturday determines week-year so every Sun–Sat block has a unique, invertible `(weekYear, week)`).
 */
export function getWeekInfo(
  date: Date,
  weekStart: WeekStart,
): { weekYear: number; week: number; weekStartDate: Date } {
  const weekStartDate = startOfWeek(date, weekStart);
  if (weekStart === 'monday') {
    const thursday = addDays(weekStartDate, 3);
    const weekYear = thursday.getFullYear();
    const jan4 = new Date(weekYear, 0, 4);
    const week1Monday = startOfWeek(jan4, 'monday');
    const diffDays = Math.round(
      (utcDayTimestamp(weekStartDate.getFullYear(), weekStartDate.getMonth(), weekStartDate.getDate()) -
        utcDayTimestamp(week1Monday.getFullYear(), week1Monday.getMonth(), week1Monday.getDate())) /
        MS_PER_DAY,
    );
    return { weekYear, week: Math.floor(diffDays / 7) + 1, weekStartDate };
  }

  // Sunday-start: Saturday (weekStartDate + 6) determines week-year so the week containing Jan 1 is W01.
  const saturday = addDays(weekStartDate, 6);
  const weekYear = saturday.getFullYear();
  const jan1 = new Date(weekYear, 0, 1);
  const week1Sunday = startOfWeek(jan1, 'sunday');
  const diffDays = Math.round(
    (utcDayTimestamp(weekStartDate.getFullYear(), weekStartDate.getMonth(), weekStartDate.getDate()) -
      utcDayTimestamp(week1Sunday.getFullYear(), week1Sunday.getMonth(), week1Sunday.getDate())) /
      MS_PER_DAY,
  );
  return { weekYear, week: Math.floor(diffDays / 7) + 1, weekStartDate };
}

/** Inverse of `getWeekInfo`: returns the start-of-week Date for `(weekYear, week)`, or null if out of range. */
export function dateFromWeekYearAndNumber(
  weekYear: number,
  week: number,
  weekStart: WeekStart,
): Date | null {
  if (!Number.isInteger(weekYear) || !Number.isInteger(week) || week < 1 || week > 53) return null;
  const anchor = weekStart === 'monday' ? new Date(weekYear, 0, 4) : new Date(weekYear, 0, 1);
  const week1Start = startOfWeek(anchor, weekStart);
  const candidate = addDays(week1Start, (week - 1) * 7);
  const verified = getWeekInfo(candidate, weekStart);
  if (verified.weekYear !== weekYear || verified.week !== week) return null;
  return verified.weekStartDate;
}

export function startOfPeriod(date: Date, period: PeriodicPeriod, weekStart: WeekStart): Date {
  if (period === 'day') return new Date(date.getFullYear(), date.getMonth(), date.getDate());
  if (period === 'week') return startOfWeek(date, weekStart);
  if (period === 'month') return new Date(date.getFullYear(), date.getMonth(), 1);
  return new Date(date.getFullYear(), 0, 1);
}

export function shiftPeriod(
  date: Date,
  period: PeriodicPeriod,
  offset: number,
  weekStart: WeekStart,
): Date {
  const base = startOfPeriod(date, period, weekStart);
  if (period === 'day') return addDays(base, offset);
  if (period === 'week') return addDays(base, offset * 7);
  if (period === 'month') return new Date(base.getFullYear(), base.getMonth() + offset, 1);
  return new Date(base.getFullYear() + offset, 0, 1);
}

const FORMAT_TOKEN_RE = /\[([^\]]*)\]|YYYY|MM|M|DD|D|ww|w|Q|HH|mm/g;

/**
 * Formats a date pattern supporting tokens `YYYY`, `MM`, `M`, `DD`, `D`, `ww`, `w`, `Q`, `HH`, `mm`,
 * plus `[literal]` escapes. When `useWeekYear` is true (or `ww`/`w` is present for weekly notes),
 * `YYYY` uses the week-year to prevent cross-year filename collisions.
 */
export function formatDatePattern(
  date: Date,
  pattern: string,
  options?: { weekStart?: WeekStart; useWeekYear?: boolean; timeSource?: Date },
): string {
  const weekStart = options?.weekStart ?? 'monday';
  const weekInfo = getWeekInfo(date, weekStart);
  const useWeekYear = options?.useWeekYear ?? false;
  const yearValue = useWeekYear ? weekInfo.weekYear : date.getFullYear();
  const monthValue = date.getMonth() + 1;
  const dayValue = date.getDate();
  const quarter = Math.floor(date.getMonth() / 3) + 1;
  const clock = options?.timeSource ?? date;

  return pattern.replace(FORMAT_TOKEN_RE, (token, escaped?: string) => {
    if (escaped !== undefined) return escaped;
    switch (token) {
      case 'YYYY':
        return pad4(yearValue);
      case 'MM':
        return pad2(monthValue);
      case 'M':
        return String(monthValue);
      case 'DD':
        return pad2(dayValue);
      case 'D':
        return String(dayValue);
      case 'ww':
        return pad2(weekInfo.week);
      case 'w':
        return String(weekInfo.week);
      case 'Q':
        return String(quarter);
      case 'HH':
        return pad2(clock.getHours());
      case 'mm':
        return pad2(clock.getMinutes());
      default:
        return token;
    }
  });
}

/** Computes the workspace-relative `.md` path for a periodic note. */
export function formatPeriodicPath(
  period: PeriodicPeriod,
  dateInput: Date | string,
  settings: PeriodicNotesSettings,
): string {
  const date = parseLocalDate(dateInput);
  const cfg = settings.periods[period];
  const anchor = startOfPeriod(date, period, settings.weekStart);
  const hasWeekToken = /(?:^|[^[])(?:ww|w)/.test(cfg.format.replace(/\[[^\]]*\]/g, ''));
  const formatted = formatDatePattern(anchor, cfg.format, {
    weekStart: settings.weekStart,
    useWeekYear: period === 'week' && hasWeekToken,
  });
  const relative = normalizeRelativePath(formatted.endsWith('.md') ? formatted : `${formatted}.md`);
  if (!relative || relative === '.md') {
    throw new Error(`周期笔记文件名格式无效：${cfg.format}`);
  }
  return cfg.folder ? `${cfg.folder}/${relative}` : relative;
}

export function basenameWithoutExtension(path: string): string {
  const name = path.split('/').at(-1) ?? path;
  return name.replace(/\.md$/i, '');
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Attempts to match a workspace file path back to a periodic note `(period, canonicalDate)`.
 * Verifies exact round-trip formatting so non-matching paths never produce false positives.
 */
export function parsePeriodicPath(
  filePath: string,
  settings: PeriodicNotesSettings,
  options?: { includeDisabled?: boolean },
): ParsedPeriodicIdentity | null {
  const normalized = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized.toLowerCase().endsWith('.md')) return null;

  const periods: PeriodicPeriod[] = ['day', 'week', 'month', 'year'];
  for (const period of periods) {
    const cfg = settings.periods[period];
    if (!options?.includeDisabled && !cfg.enabled) continue;

    let remainder = normalized;
    if (cfg.folder) {
      const prefix = `${cfg.folder}/`;
      if (!remainder.startsWith(prefix)) continue;
      remainder = remainder.slice(prefix.length);
    }
    const stem = remainder.slice(0, -3); // strip `.md`
    const patternWithoutExt = cfg.format.replace(/\.md$/i, '');

    let regexSource = '^';
    let lastIndex = 0;
    const groups: string[] = [];
    FORMAT_TOKEN_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = FORMAT_TOKEN_RE.exec(patternWithoutExt)) !== null) {
      if (match.index > lastIndex) {
        regexSource += escapeRegExp(patternWithoutExt.slice(lastIndex, match.index));
      }
      const [token, escaped] = match;
      if (escaped !== undefined) {
        regexSource += escapeRegExp(escaped);
      } else {
        switch (token) {
          case 'YYYY':
            groups.push('YYYY');
            regexSource += '(\\d{4})';
            break;
          case 'MM':
            groups.push('MM');
            regexSource += '(\\d{2})';
            break;
          case 'M':
            groups.push('M');
            regexSource += '(\\d{1,2})';
            break;
          case 'DD':
            groups.push('DD');
            regexSource += '(\\d{2})';
            break;
          case 'D':
            groups.push('D');
            regexSource += '(\\d{1,2})';
            break;
          case 'ww':
            groups.push('ww');
            regexSource += '(\\d{2})';
            break;
          case 'w':
            groups.push('w');
            regexSource += '(\\d{1,2})';
            break;
          case 'Q':
            groups.push('Q');
            regexSource += '([1-4])';
            break;
          default:
            regexSource += escapeRegExp(token);
            break;
        }
      }
      lastIndex = match.index + token.length;
    }
    if (lastIndex < patternWithoutExt.length) {
      regexSource += escapeRegExp(patternWithoutExt.slice(lastIndex));
    }
    regexSource += '$';

    const matched = new RegExp(regexSource).exec(stem);
    if (!matched) continue;

    const captured: Record<string, number> = {};
    let conflictValue = false;
    for (let i = 0; i < groups.length; i++) {
      const key = groups[i]!;
      const value = Number(matched[i + 1]);
      if (captured[key] !== undefined && captured[key] !== value) {
        conflictValue = true;
        break;
      }
      captured[key] = value;
    }
    if (conflictValue) continue;

    const year = captured.YYYY;
    const month = captured.MM ?? captured.M;
    const day = captured.DD ?? captured.D;
    const week = captured.ww ?? captured.w;
    if (year === undefined) continue;

    let anchor: Date | null = null;
    if (period === 'day') {
      if (month === undefined || day === undefined) continue;
      const d = new Date(year, month - 1, day);
      if (d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day) {
        anchor = d;
      }
    } else if (period === 'week') {
      if (week !== undefined) {
        anchor = dateFromWeekYearAndNumber(year, week, settings.weekStart);
      } else if (month !== undefined && day !== undefined) {
        const d = new Date(year, month - 1, day);
        if (d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day) {
          anchor = startOfWeek(d, settings.weekStart);
        }
      }
    } else if (period === 'month') {
      if (month === undefined || month < 1 || month > 12) continue;
      anchor = new Date(year, month - 1, 1);
    } else if (period === 'year') {
      anchor = new Date(year, 0, 1);
    }

    if (!anchor) continue;
    try {
      const roundTrip = formatPeriodicPath(period, anchor, settings);
      if (roundTrip === normalized) {
        return { period, date: formatLocalDate(anchor), path: normalized };
      }
    } catch {
      continue;
    }
  }
  return null;
}

/** Extracts top-level YAML frontmatter block if present at document start. */
function splitFrontmatter(content: string): { frontmatter: string | null; body: string; eol: string } {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
  if (!match) return { frontmatter: null, body: content, eol };
  return { frontmatter: match[1]!, body: content.slice(match[0].length), eol };
}

/**
 * Checks whether a Markdown document carries the `periodic` frontmatter marker for the given period.
 * Existing files without this marker are treated as non-periodic files and will never be overwritten.
 */
export function isPeriodicNoteContent(content: string, expectedPeriod?: PeriodicPeriod): boolean {
  const { frontmatter } = splitFrontmatter(content);
  if (!frontmatter) return false;
  const match = /^[ \t]*periodic[ \t]*:[ \t]*["']?(day|week|month|year)["']?[ \t]*$/m.exec(frontmatter);
  if (!match) return false;
  return expectedPeriod ? match[1] === expectedPeriod : true;
}

/** Ensures a newly created periodic note carries portable `periodic` and `periodDate` frontmatter. */
export function ensurePeriodicFrontmatter(
  content: string,
  period: PeriodicPeriod,
  date: string,
): string {
  const { frontmatter, body, eol } = splitFrontmatter(content);
  if (frontmatter === null) {
    return `---${eol}periodic: ${period}${eol}periodDate: ${date}${eol}---${eol}${body}`;
  }
  const lines = frontmatter.split(/\r?\n/);
  const hasPeriodic = lines.some((line) => /^[ \t]*periodic[ \t]*:/.test(line));
  const hasPeriodDate = lines.some((line) => /^[ \t]*periodDate[ \t]*:/.test(line));
  const nextLines = [...lines];
  if (!hasPeriodic) nextLines.push(`periodic: ${period}`);
  if (!hasPeriodDate) nextLines.push(`periodDate: ${date}`);
  return `---${eol}${nextLines.join(eol)}${eol}---${eol}${body}`;
}

export function defaultTemplateForPeriod(period: PeriodicPeriod): string {
  switch (period) {
    case 'day':
      return [
        '# {{date:YYYY年M月D日}} {{weekday}}',
        '',
        '## 今日日程',
        '',
        '{{agenda}}',
        '',
        '## 记录',
        '',
        '## 总结',
        '',
      ].join('\n');
    case 'week':
      return [
        '# {{week}} 周记',
        '',
        '> 起始日期：{{date}}',
        '',
        '## 本周重点',
        '',
        '## 进展与记录',
        '',
        '## 下周计划',
        '',
      ].join('\n');
    case 'month':
      return [
        '# {{date:YYYY年M月}} 月记',
        '',
        '## 本月目标',
        '',
        '## 关键里程碑',
        '',
        '## 月度复盘',
        '',
      ].join('\n');
    case 'year':
      return [
        '# {{date:YYYY年}} 年记',
        '',
        '## 年度方向',
        '',
        '## 季度回顾',
        '',
        '## 年度总结',
        '',
      ].join('\n');
  }
}

export function formatAgendaItems(items: readonly AgendaItem[]): string {
  if (!items.length) return '';
  return items
    .map((item) => {
      const title = item.title.trim();
      const time = item.time?.trim();
      const prefix = item.checkable ? (item.completed ? '- [x] ' : '- [ ] ') : '- ';
      return time ? `${prefix}${time} ${title}` : `${prefix}${title}`;
    })
    .join('\n');
}

const TEMPLATE_VAR_RE = /\{\{([a-zA-Z][a-zA-Z0-9_]{0,39})(?::([^{}\r\n]{1,64}))?\}\}/g;

export interface RenderPeriodicTemplateOptions {
  period: PeriodicPeriod;
  date: Date | string;
  title: string;
  weekStart: WeekStart;
  now?: Date;
  agenda?: string;
}

export function buildPeriodicTemplateVariables(
  options: RenderPeriodicTemplateOptions,
): Record<string, string> {
  const anchor = parseLocalDate(options.date);
  const now = options.now ?? new Date();
  const weekInfo = getWeekInfo(anchor, options.weekStart);
  return {
    date: formatLocalDate(anchor),
    time: formatLocalTime(now),
    title: options.title,
    weekday: WEEKDAYS_ZH[anchor.getDay()]!,
    week: `${pad4(weekInfo.weekYear)}-W${pad2(weekInfo.week)}`,
    yesterday: formatLocalDate(addDays(anchor, -1)),
    tomorrow: formatLocalDate(addDays(anchor, 1)),
    agenda: options.agenda ?? '',
  };
}

/**
 * Renders periodic template variables:
 * `{{date}}`, `{{time}}`, `{{title}}`, `{{weekday}}`, `{{week}}`,
 * `{{yesterday}}`, `{{tomorrow}}`, `{{date:<format>}}`, and `{{agenda}}`.
 * Unknown variables are preserved verbatim.
 */
export function renderPeriodicTemplate(
  template: string,
  options: RenderPeriodicTemplateOptions,
): string {
  const anchor = parseLocalDate(options.date);
  const now = options.now ?? new Date();
  const values = buildPeriodicTemplateVariables(options);

  return template.replace(TEMPLATE_VAR_RE, (full, name: string, formatArg?: string) => {
    if (name === 'date' && formatArg !== undefined) {
      return formatDatePattern(anchor, formatArg, {
        weekStart: options.weekStart,
        timeSource: now,
      });
    }
    if (formatArg === undefined && Object.prototype.hasOwnProperty.call(values, name)) {
      return values[name]!;
    }
    return full;
  });
}

export interface TemplateSettingsViewNode {
  type: 'text' | 'heading' | 'code' | 'button' | 'table' | 'stack';
  text?: string;
  label?: string;
  action?: string;
  columns?: string[];
  rows?: string[][];
  children?: TemplateSettingsViewNode[];
}

export function buildTemplateSettingsView(
  settings: PeriodicNotesSettings,
  state: {
    available: boolean;
    templates: readonly WorkspaceTemplateOption[];
    error?: string;
  },
): TemplateSettingsViewNode {
  if (!state.available) {
    return {
      type: 'stack',
      children: [
        {
          type: 'text',
          text: '文档模板模块（tano.templates）当前未启用，已自动退回普通 Markdown 模板文件路径与自带默认模板。',
        },
      ],
    };
  }

  const byId = new Map(state.templates.map((item) => [item.id, item]));
  const periods: PeriodicPeriod[] = ['day', 'week', 'month', 'year'];
  const rows = periods.map((period) => {
    const cfg = settings.periods[period];
    let currentLabel = '自带默认模板';
    if (cfg.templateId) {
      const matched = byId.get(cfg.templateId);
      currentLabel = matched
        ? `${matched.source === 'workspace' ? '[工作区]' : '[内置]'} ${matched.name}`
        : `模板 ID：${cfg.templateId}（未找到）`;
    } else if (cfg.template) {
      currentLabel = `普通文件：${cfg.template}`;
    }
    return [PERIOD_LABELS[period], cfg.enabled ? '已启用' : '未启用', currentLabel];
  });

  const children: TemplateSettingsViewNode[] = [
    {
      type: 'text',
      text: `可直接从文档模板模块选用工作区或内置单页模板（当前可用 ${state.templates.length} 个）。选择后将优先通过 templates.render 渲染；停用文档模板模块时自动退回普通模板文件或默认模板。`,
    },
    ...(state.error ? [{ type: 'text' as const, text: `提示：${state.error}` }] : []),
    {
      type: 'table',
      columns: ['周期', '状态', '当前模板'],
      rows,
    },
    { type: 'button', label: '选择每日笔记模板', action: 'select-day' },
    { type: 'button', label: '选择每周笔记模板', action: 'select-week' },
    { type: 'button', label: '选择每月笔记模板', action: 'select-month' },
    { type: 'button', label: '选择每年笔记模板', action: 'select-year' },
    { type: 'button', label: '刷新模板列表', action: 'refresh-templates' },
  ];

  return { type: 'stack', children };
}

/** Parses `capture.targets` string-list entries (`路径 :: 标题`, `路径 | 标题`, or `路径`). */
export function parseCaptureTargets(
  settings: PeriodicNotesSettings,
): ParsedCaptureTarget[] {
  const defaultHeading = normalizeHeading(settings.capture.heading);
  const dailyTarget: ParsedCaptureTarget = {
    id: 'daily',
    label: `今日笔记（${defaultHeading}）`,
    path: '',
    heading: defaultHeading,
    isDaily: true,
  };
  if (!settings.capture.targets.length) return [dailyTarget];

  const targets: ParsedCaptureTarget[] = [dailyTarget];
  const seen = new Set<string>(['daily']);

  for (let index = 0; index < settings.capture.targets.length; index++) {
    const raw = settings.capture.targets[index]!.trim();
    if (!raw) continue;
    const sepMatch = /^(.*?)\s*(?:::|\|)\s*(.+)$/.exec(raw);
    const rawPath = (sepMatch ? sepMatch[1]! : raw).trim();
    const rawHeading = (sepMatch ? sepMatch[2]! : defaultHeading).trim();
    const heading = normalizeHeading(rawHeading || defaultHeading);
    const isDaily = !rawPath || rawPath === '@daily' || rawPath === '今日笔记';
    let path = '';
    if (!isDaily) {
      const normalized = normalizeRelativePath(rawPath);
      path = normalized.endsWith('.md') ? normalized : `${normalized}.md`;
    }
    const id = isDaily ? `daily:${heading}` : `file:${path}:${heading}`;
    if (seen.has(id)) continue;
    seen.add(id);
    targets.push({
      id,
      label: isDaily ? `今日笔记（${heading}）` : `${path}（${heading}）`,
      path,
      heading,
      isDaily,
    });
  }
  return targets;
}

export function normalizeHeading(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '## 记录';
  const match = /^(#{1,6})\s+(.+?)\s*#*$/.exec(trimmed);
  if (match) return `${match[1]} ${match[2]!.trim()}`;
  return `## ${trimmed}`;
}

function parseHeadingLine(line: string): { level: number; text: string } | null {
  const match = /^[ \t]{0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
  if (!match) return null;
  return { level: match[1]!.length, text: match[2]!.trim() };
}

export function formatCaptureLine(
  text: string,
  options: { timestamp: boolean; now?: Date },
): string {
  const cleaned = text.replace(/\r?\n/g, ' ').trim();
  if (!cleaned) throw new Error('记录内容不能为空');
  if (options.timestamp) {
    return `- ${formatLocalTime(options.now ?? new Date())} ${cleaned}`;
  }
  return `- ${cleaned}`;
}

interface LineSpan {
  text: string;
  start: number;
  /** End offset before line ending. */
  contentEnd: number;
  /** End offset including line ending. */
  lineEnd: number;
}

function scanLines(content: string): LineSpan[] {
  const spans: LineSpan[] = [];
  let offset = 0;
  while (offset < content.length) {
    let end = offset;
    while (end < content.length && content[end] !== '\n' && content[end] !== '\r') end++;
    let lineEnd = end;
    if (content[end] === '\r' && content[end + 1] === '\n') lineEnd = end + 2;
    else if (content[end] === '\n' || content[end] === '\r') lineEnd = end + 1;
    spans.push({ text: content.slice(offset, end), start: offset, contentEnd: end, lineEnd });
    offset = lineEnd;
  }
  return spans;
}

/**
 * Computes a single minimal UTF-16 `TextEdit` to append `line` under `heading`.
 * - Ignores headings inside YAML frontmatter or fenced code blocks.
 * - If `heading` exists, inserts after the last non-blank line in that section (before any next
 *   heading of equal or higher level), preserving blank line separation.
 * - If `heading` does not exist, appends `heading` + `line` cleanly at EOF (handling missing trailing newline).
 */
export function computeCaptureEdit(
  content: string,
  headingInput: string,
  line: string,
): TextEdit {
  const targetHeading = normalizeHeading(headingInput);
  const parsedTarget = parseHeadingLine(targetHeading)!;
  const eol = content.includes('\r\n') ? '\r\n' : '\n';

  if (!content.trim()) {
    const insert = `${targetHeading}${eol}${eol}${line}${eol}`;
    return { from: 0, to: content.length, insert };
  }

  const lines = scanLines(content);
  let startLineIdx = 0;

  // Skip leading YAML frontmatter.
  if (lines[0]?.text === '---') {
    for (let i = 1; i < lines.length; i++) {
      if (lines[i]!.text === '---') {
        startLineIdx = i + 1;
        break;
      }
    }
  }

  let fenceChar = '';
  let fenceLen = 0;
  let headingIdx = -1;

  for (let i = startLineIdx; i < lines.length; i++) {
    const text = lines[i]!.text;
    const fenceMatch = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(text);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      if (!fenceChar) {
        fenceChar = marker[0]!;
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && /^[ \t]*$/.test(text.slice(fenceMatch[0].length))) {
        fenceChar = '';
        fenceLen = 0;
      }
      continue;
    }
    if (fenceChar) continue;

    const h = parseHeadingLine(text);
    if (h && h.level === parsedTarget.level && h.text === parsedTarget.text) {
      headingIdx = i;
      break;
    }
  }

  if (headingIdx >= 0) {
    // Find end of this section (exclusive line index).
    let sectionEndIdx = lines.length;
    fenceChar = '';
    fenceLen = 0;
    for (let i = headingIdx + 1; i < lines.length; i++) {
      const text = lines[i]!.text;
      const fenceMatch = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(text);
      if (fenceMatch) {
        const marker = fenceMatch[1]!;
        if (!fenceChar) {
          fenceChar = marker[0]!;
          fenceLen = marker.length;
        } else if (marker[0] === fenceChar && marker.length >= fenceLen && /^[ \t]*$/.test(text.slice(fenceMatch[0].length))) {
          fenceChar = '';
          fenceLen = 0;
        }
        continue;
      }
      if (fenceChar) continue;
      const h = parseHeadingLine(text);
      if (h && h.level <= parsedTarget.level) {
        sectionEndIdx = i;
        break;
      }
    }

    // Walk back over trailing blank lines inside this section.
    let lastContentIdx = sectionEndIdx - 1;
    while (lastContentIdx > headingIdx && lines[lastContentIdx]!.text.trim() === '') {
      lastContentIdx--;
    }

    const anchorLine = lines[lastContentIdx]!;
    const hasFollowingHeading = sectionEndIdx < lines.length;
    const hasBlankBeforeNext = lastContentIdx < sectionEndIdx - 1;
    const anchorEndsWithEol = anchorLine.lineEnd > anchorLine.contentEnd;

    if (lastContentIdx === headingIdx) {
      // Section is currently empty right after the heading line.
      if (anchorEndsWithEol) {
        // Keep one blank line after heading if there isn't already one, or reuse existing blank line.
        if (hasBlankBeforeNext) {
          const insertPos = lines[headingIdx + 1]!.lineEnd;
          const tail = hasFollowingHeading && headingIdx + 1 === sectionEndIdx - 1 ? eol : '';
          return { from: insertPos, to: insertPos, insert: `${line}${eol}${tail}` };
        }
        const insertPos = anchorLine.lineEnd;
        const tail = hasFollowingHeading ? eol : '';
        return { from: insertPos, to: insertPos, insert: `${eol}${line}${eol}${tail}` };
      }
      // Heading is the very last line of the file without trailing newline.
      const insertPos = anchorLine.contentEnd;
      return { from: insertPos, to: insertPos, insert: `${eol}${eol}${line}${eol}` };
    }

    // Section already has content; append directly after last non-blank line.
    if (anchorEndsWithEol) {
      const insertPos = anchorLine.lineEnd;
      const tail = hasFollowingHeading && !hasBlankBeforeNext ? eol : '';
      return { from: insertPos, to: insertPos, insert: `${line}${eol}${tail}` };
    }
    const insertPos = anchorLine.contentEnd;
    return { from: insertPos, to: insertPos, insert: `${eol}${line}${eol}` };
  }

  // Heading does not exist: append at EOF cleanly.
  const endsWithDoubleEol = content.endsWith(`${eol}${eol}`) || content.endsWith('\n\n');
  const endsWithSingleEol = content.endsWith('\n') || content.endsWith('\r');
  const prefix = endsWithDoubleEol ? '' : endsWithSingleEol ? eol : `${eol}${eol}`;
  return {
    from: content.length,
    to: content.length,
    insert: `${prefix}${targetHeading}${eol}${eol}${line}${eol}`,
  };
}

/** Applies a `TextEdit` locally (used for pure unit tests and verification). */
export function applyTextEdit(content: string, edit: TextEdit): string {
  return content.slice(0, edit.from) + edit.insert + content.slice(edit.to);
}

/** Truncates UTF-8 text cleanly without splitting multi-byte code points or UTF-16 surrogate pairs. */
export function truncateUtf8Bytes(text: string, maxBytes: number): { content: string; truncated: boolean } {
  const encoder = new TextEncoder();
  const totalBytes = encoder.encode(text).length;
  if (totalBytes <= maxBytes) return { content: text, truncated: false };

  const suffix = '\n...[已按上限截断]';
  const suffixBytes = encoder.encode(suffix).length;
  const budget = Math.max(0, maxBytes - suffixBytes);
  if (budget === 0) return { content: '', truncated: true };

  let used = 0;
  let cutIndex = 0;
  for (const ch of text) {
    const bytes = encoder.encode(ch).length;
    if (used + bytes > budget) break;
    used += bytes;
    cutIndex += ch.length;
  }
  return { content: text.slice(0, cutIndex) + suffix, truncated: true };
}

/** Builds navigation bar state for a recognized periodic note. */
export function buildNavState(
  identity: ParsedPeriodicIdentity,
  fileId: string,
  settings: PeriodicNotesSettings,
  options?: { today?: Date; existingPaths?: ReadonlySet<string> },
): PeriodicNavState {
  const anchor = parseLocalDate(identity.date);
  const today = parseLocalDate(options?.today ?? new Date());
  const exists = (period: PeriodicPeriod, date: Date): boolean | undefined => {
    if (!options?.existingPaths) return undefined;
    try {
      return options.existingPaths.has(formatPeriodicPath(period, date, settings));
    } catch {
      return undefined;
    }
  };

  const prevDate = shiftPeriod(anchor, identity.period, -1, settings.weekStart);
  const nextDate = shiftPeriod(anchor, identity.period, 1, settings.weekStart);
  const currentDate = startOfPeriod(today, identity.period, settings.weekStart);

  const currentLabels: Record<PeriodicPeriod, string> = {
    day: '今天',
    week: '本周',
    month: '本月',
    year: '本年',
  };

  const formatHeading = (): string => {
    if (identity.period === 'day') {
      return `${formatDatePattern(anchor, 'YYYY年M月D日', { weekStart: settings.weekStart })} · ${WEEKDAYS_ZH[anchor.getDay()]}`;
    }
    if (identity.period === 'week') {
      const info = getWeekInfo(anchor, settings.weekStart);
      return `${info.weekYear} 年第 ${info.week} 周`;
    }
    if (identity.period === 'month') {
      return `${anchor.getFullYear()} 年 ${anchor.getMonth() + 1} 月`;
    }
    return `${anchor.getFullYear()} 年`;
  };

  const parents: NavLinkItem[] = [];
  if (identity.period === 'day') {
    if (settings.periods.week.enabled) {
      const weekDate = startOfPeriod(anchor, 'week', settings.weekStart);
      const info = getWeekInfo(weekDate, settings.weekStart);
      parents.push({
        id: 'week',
        label: `W${pad2(info.week)} 周记`,
        title: `跳转到所在周（${info.weekYear}-W${pad2(info.week)}）`,
        period: 'week',
        date: formatLocalDate(weekDate),
        exists: exists('week', weekDate),
      });
    }
    if (settings.periods.month.enabled) {
      const monthDate = startOfPeriod(anchor, 'month', settings.weekStart);
      parents.push({
        id: 'month',
        label: `${monthDate.getMonth() + 1} 月记`,
        title: `跳转到所在月（${monthDate.getFullYear()}年${monthDate.getMonth() + 1}月）`,
        period: 'month',
        date: formatLocalDate(monthDate),
        exists: exists('month', monthDate),
      });
    }
  } else if (identity.period === 'week') {
    if (settings.periods.month.enabled) {
      // Use mid-week (start + 3) so cross-month weeks map to their majority month.
      const midWeek = addDays(anchor, 3);
      const monthDate = startOfPeriod(midWeek, 'month', settings.weekStart);
      parents.push({
        id: 'month',
        label: `${monthDate.getMonth() + 1} 月记`,
        title: `跳转到所在月（${monthDate.getFullYear()}年${monthDate.getMonth() + 1}月）`,
        period: 'month',
        date: formatLocalDate(monthDate),
        exists: exists('month', monthDate),
      });
    }
    if (settings.periods.year.enabled) {
      const info = getWeekInfo(anchor, settings.weekStart);
      const yearDate = new Date(info.weekYear, 0, 1);
      parents.push({
        id: 'year',
        label: `${info.weekYear} 年记`,
        title: `跳转到所在年（${info.weekYear}年）`,
        period: 'year',
        date: formatLocalDate(yearDate),
        exists: exists('year', yearDate),
      });
    }
  } else if (identity.period === 'month' && settings.periods.year.enabled) {
    const yearDate = new Date(anchor.getFullYear(), 0, 1);
    parents.push({
      id: 'year',
      label: `${anchor.getFullYear()} 年记`,
      title: `跳转到所在年（${anchor.getFullYear()}年）`,
      period: 'year',
      date: formatLocalDate(yearDate),
      exists: exists('year', yearDate),
    });
  }

  return {
    visible: true,
    fileId,
    path: identity.path,
    period: identity.period,
    date: identity.date,
    heading: formatHeading(),
    periodLabel: PERIOD_LABELS[identity.period],
    prev: {
      id: 'prev',
      label: '上一篇',
      title: `打开上一篇${PERIOD_LABELS[identity.period]}（${formatLocalDate(prevDate)}）`,
      period: identity.period,
      date: formatLocalDate(prevDate),
      exists: exists(identity.period, prevDate),
    },
    current: {
      id: 'today',
      label: currentLabels[identity.period],
      title: `打开${currentLabels[identity.period]}的${PERIOD_LABELS[identity.period]}（${formatLocalDate(currentDate)}）`,
      period: identity.period,
      date: formatLocalDate(currentDate),
      exists: exists(identity.period, currentDate),
    },
    next: {
      id: 'next',
      label: '下一篇',
      title: `打开下一篇${PERIOD_LABELS[identity.period]}（${formatLocalDate(nextDate)}）`,
      period: identity.period,
      date: formatLocalDate(nextDate),
      exists: exists(identity.period, nextDate),
    },
    parents,
  };
}
