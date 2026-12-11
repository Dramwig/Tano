// SPDX-License-Identifier: Apache-2.0
import { Document, isMap, parseDocument, visit } from 'yaml';
import type {
  TemplateRenderResult,
  TemplateVariableContext,
  TemplateVariableProvider,
  TemplateWeekStart,
} from './types';

export const EXTENDED_TEMPLATE_VAR_RE =
  /\{\{([a-zA-Z][a-zA-Z0-9_]{0,39})(?::([^{}\r\n]{1,64}))?\}\}/g;

const FORMAT_TOKEN_RE = /\[([^\]]*)\]|YYYY|MM|M|DD|D|ww|w|Q|HH|mm/g;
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

function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

function startOfWeek(date: Date, weekStart: TemplateWeekStart): Date {
  const dow = date.getDay();
  const offset = weekStart === 'monday' ? (dow + 6) % 7 : dow;
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - offset);
}

function getWeekInfo(
  date: Date,
  weekStart: TemplateWeekStart,
): { weekYear: number; week: number } {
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
    return { weekYear, week: Math.floor(diffDays / 7) + 1 };
  }
  const saturday = addDays(weekStartDate, 6);
  const weekYear = saturday.getFullYear();
  const jan1 = new Date(weekYear, 0, 1);
  const week1Sunday = startOfWeek(jan1, 'sunday');
  const diffDays = Math.round(
    (utcDayTimestamp(weekStartDate.getFullYear(), weekStartDate.getMonth(), weekStartDate.getDate()) -
      utcDayTimestamp(week1Sunday.getFullYear(), week1Sunday.getMonth(), week1Sunday.getDate())) /
      MS_PER_DAY,
  );
  return { weekYear, week: Math.floor(diffDays / 7) + 1 };
}

export function formatLocalDate(date: Date): string {
  return `${pad4(date.getFullYear())}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function formatLocalTime(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function parseLocalDateOrNull(input?: string): Date | null {
  if (!input) return null;
  const trimmed = input.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  return date;
}

export function formatTemplateDatePattern(
  date: Date,
  pattern: string,
  options?: { weekStart?: TemplateWeekStart; timeSource?: Date },
): string {
  const weekStart = options?.weekStart ?? 'monday';
  const weekInfo = getWeekInfo(date, weekStart);
  const yearValue = date.getFullYear();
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

function resolveBuiltinDateVariable(
  name: string,
  arg: string | undefined,
  context: TemplateVariableContext,
): string | undefined {
  if (name === 'date' && arg !== undefined) {
    return formatTemplateDatePattern(context.date, arg, {
      weekStart: context.weekStart,
      timeSource: context.now,
    });
  }
  if (arg !== undefined) return undefined;
  switch (name) {
    case 'date':
      return formatLocalDate(context.date);
    case 'time':
      return formatLocalTime(context.now);
    case 'weekday':
      return WEEKDAYS_ZH[context.date.getDay()]!;
    case 'week': {
      const info = getWeekInfo(context.date, context.weekStart);
      return `${pad4(info.weekYear)}-W${pad2(info.week)}`;
    }
    case 'yesterday':
      return formatLocalDate(addDays(context.date, -1));
    case 'tomorrow':
      return formatLocalDate(addDays(context.date, 1));
    default:
      return undefined;
  }
}

export interface TemplateVariableRegistry {
  register(provider: TemplateVariableProvider): () => void;
  list(): readonly string[];
  resolve(
    name: string,
    arg: string | undefined,
    context: TemplateVariableContext,
  ): Promise<string | undefined>;
  clear(): void;
}

export function createTemplateVariableRegistry(): TemplateVariableRegistry {
  const providers = new Map<string, TemplateVariableProvider>();

  return {
    register(provider) {
      if (!provider.id || typeof provider.id !== 'string' || typeof provider.resolve !== 'function') {
        throw new Error('模板变量提供者必须包含有效的 id 与 resolve 函数');
      }
      providers.set(provider.id, provider);
      return () => {
        if (providers.get(provider.id) === provider) {
          providers.delete(provider.id);
        }
      };
    },
    list() {
      return [...providers.keys()];
    },
    async resolve(name, arg, context) {
      for (const provider of [...providers.values()]) {
        if (provider.names && provider.names.length > 0 && !provider.names.includes(name)) {
          continue;
        }
        try {
          const result = await provider.resolve(name, arg, context);
          if (typeof result === 'string') return result;
        } catch {
          // Isolate individual variable provider failures so rendering degrades cleanly.
        }
      }
      return undefined;
    },
    clear() {
      providers.clear();
    },
  };
}

function tryStripTemplateHeader(content: string): {
  document: Document | null;
  body: string;
  strippedContent: string;
} {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
  if (!match) {
    return { document: null, body: content, strippedContent: content };
  }
  const doc = parseDocument(match[1]!);
  if (doc.errors.length || !isMap(doc.contents)) {
    return { document: null, body: content, strippedContent: content };
  }
  const restBody = content.slice(match[0].length);
  if (doc.has('tanoTemplate')) {
    doc.delete('tanoTemplate');
  }
  if (!isMap(doc.contents) || doc.contents.items.length === 0) {
    return { document: null, body: restBody, strippedContent: restBody };
  }
  return {
    document: doc,
    body: restBody,
    strippedContent: `---\n${doc.toString()}---\n${restBody}`,
  };
}

/** Extracts unique variable names (`{{name}}` and `{{name:format}}`) after stripping `tanoTemplate` metadata. */
export function extractExtendedTemplateVariables(content: string): string[] {
  const { strippedContent } = tryStripTemplateHeader(content);
  const found = new Set<string>();
  for (const match of strippedContent.matchAll(EXTENDED_TEMPLATE_VAR_RE)) {
    if (match[1]) found.add(match[1]);
  }
  return [...found];
}

function parseNowClock(nowInput?: string | Date, timeVariable?: string): Date {
  let base: Date;
  if (nowInput instanceof Date && !Number.isNaN(nowInput.getTime())) {
    base = new Date(nowInput.getTime());
  } else if (typeof nowInput === 'string' && nowInput.trim()) {
    const parsed = new Date(nowInput);
    base = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  } else {
    base = new Date();
  }
  if (timeVariable) {
    const hhmm = /^(\d{1,2}):(\d{2})$/.exec(timeVariable.trim());
    if (hhmm) {
      const h = Number(hhmm[1]);
      const m = Number(hhmm[2]);
      if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
        base = new Date(base.getFullYear(), base.getMonth(), base.getDate(), h, m, 0, 0);
      }
    }
  }
  return base;
}

export async function renderTemplateWithVariables(
  content: string,
  options?: {
    variables?: Record<string, string>;
    weekStart?: TemplateWeekStart;
    now?: Date | string;
    templateId?: string;
    registry?: TemplateVariableRegistry;
  },
): Promise<TemplateRenderResult> {
  const callerVars: Record<string, string> = {};
  if (options?.variables) {
    for (const [k, v] of Object.entries(options.variables)) {
      if (typeof v === 'string') callerVars[k] = v;
    }
  }
  const weekStart: TemplateWeekStart = options?.weekStart === 'sunday' ? 'sunday' : 'monday';
  const now = parseNowClock(options?.now, callerVars.time);
  const anchorDate =
    parseLocalDateOrNull(callerVars.date) ??
    new Date(now.getFullYear(), now.getMonth(), now.getDate());

  const context: TemplateVariableContext = {
    date: anchorDate,
    now,
    weekStart,
    variables: Object.freeze({ ...callerVars }),
    ...(options?.templateId ? { templateId: options.templateId } : {}),
  };

  const { document, body, strippedContent } = tryStripTemplateHeader(content);
  const tokenKeys = new Map<string, { full: string; name: string; arg?: string }>();
  const variableNames = new Set<string>();

  for (const match of strippedContent.matchAll(EXTENDED_TEMPLATE_VAR_RE)) {
    const full = match[0]!;
    const name = match[1]!;
    const arg = match[2];
    variableNames.add(name);
    if (!tokenKeys.has(full)) {
      tokenKeys.set(full, { full, name, arg });
    }
  }

  const resolvedMap = new Map<string, string>();
  const unresolvedNames = new Set<string>();

  for (const { full, name, arg } of tokenKeys.values()) {
    let resolved: string | undefined;
    // 1. Explicit caller variable (exact name without format argument)
    if (arg === undefined && Object.prototype.hasOwnProperty.call(callerVars, name)) {
      resolved = callerVars[name]!;
    }
    // 2. Registered variable providers (can handle both {{name}} and {{name:arg}})
    if (resolved === undefined && options?.registry) {
      resolved = await options.registry.resolve(name, arg, context);
    }
    // 3. Built-in date variables (date, time, weekday, week, yesterday, tomorrow, date:<format>)
    if (resolved === undefined) {
      resolved = resolveBuiltinDateVariable(name, arg, context);
    }
    if (resolved !== undefined) {
      resolvedMap.set(full, resolved);
    } else {
      unresolvedNames.add(name);
    }
  }

  const replaceText = (text: string) =>
    text.replace(EXTENDED_TEMPLATE_VAR_RE, (full) =>
      resolvedMap.has(full) ? resolvedMap.get(full)! : full,
    );

  let renderedContent: string;
  if (!document) {
    renderedContent = replaceText(body);
  } else {
    visit(document, {
      Scalar(_key, node) {
        if (typeof node.value === 'string') {
          node.value = replaceText(node.value);
        }
      },
    });
    renderedContent = `---\n${document.toString()}---\n${replaceText(body)}`;
  }

  return {
    content: renderedContent,
    ...(options?.templateId ? { templateId: options.templateId } : {}),
    variables: [...variableNames],
    unresolved: [...unresolvedNames],
  };
}
