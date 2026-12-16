// SPDX-License-Identifier: Apache-2.0
import type {
  PluginInputRuleDefinition,
  PluginInputRuleEditor,
  PluginInputRuleLinePrefix,
  PluginInputRuleScope,
} from '@tano.page/protocol';
import { normalizeChineseInput, type ChineseInputPreferences } from './chinese-input';

export interface ActiveEditorInputRule extends PluginInputRuleDefinition {
  moduleId: string;
  moduleName?: string;
}

export interface EditorInputRuleConflictParticipant {
  moduleId: string;
  moduleName?: string;
  ruleId: string;
  label: string;
  scope: PluginInputRuleScope;
  editors: readonly PluginInputRuleEditor[];
  linePrefix?: PluginInputRuleLinePrefix;
}

export interface EditorInputRuleConflict {
  input: string;
  rules: readonly EditorInputRuleConflictParticipant[];
  reason: string;
}

export interface ResolvedEditorInputRules {
  /** Non-conflicting enabled rules ready for synchronous editor execution. */
  active: readonly ActiveEditorInputRule[];
  /** All cross-module conflicts across enabled rules (conflicting rules are excluded from `active`). */
  conflicts: readonly EditorInputRuleConflict[];
  /** Fast lookup of conflicts keyed by `${moduleId}:${ruleId}`. */
  conflictByRuleKey: ReadonlyMap<string, EditorInputRuleConflict>;
}

export interface InputRuleEdit {
  deleteBefore: number;
  insert: string;
  route?: 'slash';
}

export function ruleEditors(rule: Pick<PluginInputRuleDefinition, 'editors'>): readonly PluginInputRuleEditor[] {
  return rule.editors?.length ? rule.editors : ['rich', 'source'];
}

export function inputRuleKey(moduleId: string, ruleId: string): string {
  return `${moduleId}:${ruleId}`;
}

function editorsOverlap(a: readonly PluginInputRuleEditor[], b: readonly PluginInputRuleEditor[]): boolean {
  return a.some((ed) => b.includes(ed));
}

function scopesOverlap(
  a: Pick<PluginInputRuleDefinition, 'scope' | 'linePrefix'>,
  b: Pick<PluginInputRuleDefinition, 'scope' | 'linePrefix'>,
): boolean {
  if (a.scope === 'anywhere' || b.scope === 'anywhere') return true;
  if (a.scope === 'emptyBlock' && b.scope === 'emptyBlock') return true;
  if (a.scope === 'emptyBlock' && b.scope === 'lineStart') return !b.linePrefix;
  if (b.scope === 'emptyBlock' && a.scope === 'lineStart') return !a.linePrefix;
  // Both are lineStart
  return (a.linePrefix ?? '') === (b.linePrefix ?? '');
}

export function rulesConflict(a: ActiveEditorInputRule, b: ActiveEditorInputRule): boolean {
  if (a.moduleId === b.moduleId) return false;
  if (a.input !== b.input) return false;
  if (!editorsOverlap(ruleEditors(a), ruleEditors(b))) return false;
  return scopesOverlap(a, b);
}

/**
 * Resolves conflicts across enabled rules from multiple modules.
 * Whenever two or more distinct modules declare the same `input` with overlapping
 * `scope` and `editors`, ALL participating conflicting rules are disabled (neither triggers)
 * and a human-readable conflict entry is returned for module details UI.
 */
export function resolveEditorInputRules(
  rules: readonly ActiveEditorInputRule[],
): ResolvedEditorInputRules {
  const byInput = new Map<string, ActiveEditorInputRule[]>();
  for (const rule of rules) {
    const bucket = byInput.get(rule.input);
    if (bucket) bucket.push(rule);
    else byInput.set(rule.input, [rule]);
  }

  const conflictedKeys = new Set<string>();
  const conflictByRuleKey = new Map<string, EditorInputRuleConflict>();
  const conflicts: EditorInputRuleConflict[] = [];

  for (const [input, group] of byInput.entries()) {
    if (group.length < 2) continue;
    // Build connected components of conflicting rules sharing the same `input`.
    const visited = new Set<number>();
    for (let i = 0; i < group.length; i++) {
      if (visited.has(i)) continue;
      const component: number[] = [];
      const queue: number[] = [i];
      visited.add(i);
      while (queue.length) {
        const idx = queue.shift()!;
        component.push(idx);
        const left = group[idx]!;
        for (let j = 0; j < group.length; j++) {
          if (visited.has(j)) continue;
          if (rulesConflict(left, group[j]!)) {
            visited.add(j);
            queue.push(j);
          }
        }
      }
      if (component.length < 2) continue;
      const participants: EditorInputRuleConflictParticipant[] = component.map((idx) => {
        const r = group[idx]!;
        return {
          moduleId: r.moduleId,
          moduleName: r.moduleName,
          ruleId: r.id,
          label: r.label,
          scope: r.scope,
          editors: ruleEditors(r),
          ...(r.linePrefix ? { linePrefix: r.linePrefix } : {}),
        };
      });
      const moduleNames = [...new Set(participants.map((p) => p.moduleName || p.moduleId))];
      const conflict: EditorInputRuleConflict = {
        input,
        rules: participants,
        reason: `多个模块（${moduleNames.join('、')}）声明了相同输入「${input}」且生效范围重叠，冲突规则均已暂停触发。`,
      };
      conflicts.push(conflict);
      for (const p of participants) {
        const key = inputRuleKey(p.moduleId, p.ruleId);
        conflictedKeys.add(key);
        conflictByRuleKey.set(key, conflict);
      }
    }
  }

  const active = rules.filter((rule) => !conflictedKeys.has(inputRuleKey(rule.moduleId, rule.id)));
  return { active, conflicts, conflictByRuleKey };
}

function appliesToMode(rule: ActiveEditorInputRule, mode: PluginInputRuleEditor): boolean {
  return !rule.editors?.length || rule.editors.includes(mode);
}

/**
 * Applies unconditional `anywhere` rules (punctuation / direct text mappings) to newly typed text.
 * Matches strictly by literal string prefix (longest match first); never compiles regexes.
 */
export function mapTextWithInputRules(
  text: string,
  rules: readonly ActiveEditorInputRule[],
  mode: PluginInputRuleEditor,
): string {
  if (!text || !rules.length) return text;
  const direct = rules
    .filter((rule) => rule.scope === 'anywhere' && !rule.requireOpenPair && appliesToMode(rule, mode))
    .sort((a, b) => b.input.length - a.input.length);
  if (!direct.length) return text;

  // Exclude multi-char rules when every single character in their input is covered by single-char rules
  // (e.g. when `【` -> `[` is active, let single-char mapping handle each `【`).
  const singleCharInputs = new Set(
    direct.filter((r) => [...r.input].length === 1).map((r) => r.input),
  );
  const effective = direct.filter((rule) => {
    const chars = [...rule.input];
    return chars.length === 1 || !chars.every((ch) => singleCharInputs.has(ch));
  });
  if (!effective.length) return text;

  let result = '';
  let index = 0;
  let changed = false;
  while (index < text.length) {
    let matched: ActiveEditorInputRule | undefined;
    for (const rule of effective) {
      if (text.startsWith(rule.input, index)) {
        matched = rule;
        break;
      }
    }
    if (matched) {
      result += matched.output;
      index += matched.input.length;
      changed = true;
    } else {
      const cp = text.codePointAt(index)!;
      const step = cp > 0xffff ? 2 : 1;
      result += text.slice(index, index + step);
      index += step;
    }
  }
  return changed ? result : text;
}

type InputRuleKeyEvent = Pick<
  KeyboardEvent,
  | 'key'
  | 'code'
  | 'keyCode'
  | 'shiftKey'
  | 'ctrlKey'
  | 'metaKey'
  | 'altKey'
  | 'isComposing'
  | 'cancelable'
  | 'defaultPrevented'
>;

export function mappedInputRuleKey(
  event: InputRuleKeyEvent,
  rules: readonly ActiveEditorInputRule[],
  mode: PluginInputRuleEditor,
): string | null {
  if (
    !event.cancelable ||
    event.defaultPrevented ||
    event.isComposing ||
    event.key === 'Dead' ||
    event.key === 'Process' ||
    event.key === 'Unidentified' ||
    event.keyCode === 229 ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey
  ) {
    return null;
  }
  const mapped = mapTextWithInputRules(event.key, rules, mode);
  return mapped !== event.key ? mapped : null;
}

export function mappedInputRuleBeforeInput(
  event: Pick<InputEvent, 'inputType' | 'data' | 'isComposing' | 'cancelable' | 'defaultPrevented'>,
  rules: readonly ActiveEditorInputRule[],
  mode: PluginInputRuleEditor,
): string | null {
  if (
    !event.cancelable ||
    event.defaultPrevented ||
    event.isComposing ||
    event.inputType !== 'insertText' ||
    !event.data
  ) {
    return null;
  }
  const mapped = mapTextWithInputRules(event.data, rules, mode);
  return mapped !== event.data ? mapped : null;
}

function endsWithInput(combined: string, rule: ActiveEditorInputRule): boolean {
  if (combined.endsWith(rule.input)) return true;
  // For lineStart rules ending with an ASCII space (e.g. `》 ` or `。 `),
  // also accept a full-width ideographic space (`\u3000`) commonly produced by Chinese IMEs.
  if (rule.scope === 'lineStart' && rule.input.endsWith(' ')) {
    const fullWidth = `${rule.input.slice(0, -1)}\u3000`;
    if (combined.endsWith(fullWidth)) return true;
  }
  return false;
}

function matchSingleStep(
  before: string,
  typedChar: string,
  rules: readonly ActiveEditorInputRule[],
  mode: PluginInputRuleEditor,
  originalBeforeLength: number,
  originalTyped: string,
  stepOffsetInTyped: number,
): InputRuleEdit | null {
  const combined = before + typedChar;
  const lineStartRe = mode === 'source' ? /^(?:[ \t]*)(?:> ?)*$/ : /^$/;
  const lineStartDigitsRe = mode === 'source' ? /^(?:[ \t]*)(?:> ?)*\d{1,9}$/ : /^\d{1,9}$/;
  const singleCharAnywhere = new Set(
    rules
      .filter(
        (r) =>
          r.scope === 'anywhere' &&
          !r.requireOpenPair &&
          appliesToMode(r, mode) &&
          [...r.input].length === 1,
      )
      .map((r) => r.input),
  );
  const ruleByKey = new Map(rules.map((r) => [inputRuleKey(r.moduleId, r.id), r]));

  const result = (matchLength: number, insert: string, route?: 'slash'): InputRuleEdit => ({
    deleteBefore: matchLength - typedChar.length,
    insert,
    ...(route ? { route } : {}),
  });

  // 1. lineStart rules
  for (const rule of rules) {
    if (rule.scope !== 'lineStart' || !appliesToMode(rule, mode)) continue;
    if (!endsWithInput(combined, rule)) continue;
    const prefix = combined.slice(0, combined.length - rule.input.length);
    const re = rule.linePrefix === 'digits' ? lineStartDigitsRe : lineStartRe;
    if (re.test(prefix)) {
      return result(rule.input.length, rule.output);
    }
  }

  // 2. emptyBlock rules
  for (const rule of rules) {
    if (rule.scope !== 'emptyBlock' || !appliesToMode(rule, mode)) continue;
    if (combined === rule.input) {
      const route = mode === 'rich' && rule.output === '/' ? 'slash' : undefined;
      return result(rule.input.length, rule.output, route);
    }
  }

  // 3. requireOpenPair rules (e.g. `】】` -> `]]` when `[[` is open)
  for (const rule of rules) {
    if (rule.scope !== 'anywhere' || !rule.requireOpenPair || !rule.pairWith || !appliesToMode(rule, mode)) {
      continue;
    }
    const chars = [...rule.input];
    if (chars.every((ch) => singleCharAnywhere.has(ch))) continue;
    if (!combined.endsWith(rule.input)) continue;
    const openRule = ruleByKey.get(inputRuleKey(rule.moduleId, rule.pairWith));
    if (!openRule) continue;
    const prefix = combined.slice(0, combined.length - rule.input.length);
    if (prefix.lastIndexOf(openRule.output) > prefix.lastIndexOf(rule.output)) {
      return result(rule.input.length, rule.output);
    }
  }

  // 4. Multi-char `anywhere` rules (e.g. `【【` -> `[[`, or user/agent rules like `->` -> `→`).
  // Match here when `originalBefore` contributed a prefix of the rule OR when the entire typed
  // payload equals `rule.input` (preserving multi-token punctuation batches like `（！……` for `mapTextWithInputRules`).
  for (const rule of rules) {
    if (rule.scope !== 'anywhere' || rule.requireOpenPair || !appliesToMode(rule, mode)) continue;
    const chars = [...rule.input];
    if (chars.length <= 1) continue;
    if (chars.every((ch) => singleCharAnywhere.has(ch))) continue;
    if (!combined.endsWith(rule.input)) continue;
    const matchStartInCombined = combined.length - rule.input.length;
    const contributedByOriginalBefore =
      originalBeforeLength > 0 && matchStartInCombined < originalBeforeLength;
    const exactWholeTyped =
      originalTyped === rule.input && stepOffsetInTyped + typedChar.length === originalTyped.length;
    if (contributedByOriginalBefore || exactWholeTyped) {
      return result(rule.input.length, rule.output);
    }
  }

  return null;
}

/**
 * Evaluates contextual and multi-character declarative input rules (`lineStart`, `emptyBlock`,
 * `requireOpenPair`, and cross-keystroke / exact multi-char `anywhere` rules).
 */
export function matchInputRuleEdit(
  before: string,
  typed: string,
  rules: readonly ActiveEditorInputRule[],
  mode: PluginInputRuleEditor,
): InputRuleEdit | null {
  if (!typed || !rules.length) return null;
  const typedChars = [...typed];
  if (typedChars.length > 1) {
    let current = before;
    let changed = false;
    let route: 'slash' | undefined;
    let offset = 0;
    for (const char of typedChars) {
      const edit = matchSingleStep(current, char, rules, mode, before.length, typed, offset);
      if (edit) {
        current = current.slice(0, current.length - edit.deleteBefore) + edit.insert;
        changed = true;
        route = edit.route ?? route;
      } else {
        current += char;
      }
      offset += char.length;
    }
    if (!changed) return null;
    let common = 0;
    while (common < before.length && before[common] === current[common]) common++;
    return {
      deleteBefore: before.length - common,
      insert: current.slice(common),
      ...(route ? { route } : {}),
    };
  }
  return matchSingleStep(before, typed, rules, mode, before.length, typed, 0);
}

/** Returns true when an active `emptyBlock` rule routes `、` to `/` in rich mode. */
export function hasSlashInputRule(
  rules: readonly ActiveEditorInputRule[],
  mode: PluginInputRuleEditor = 'rich',
): boolean {
  return rules.some(
    (rule) =>
      rule.scope === 'emptyBlock' &&
      rule.input === '、' &&
      rule.output === '/' &&
      appliesToMode(rule, mode),
  );
}

const LEGACY_MODULE_ID = 'tano.editor.chinese-input';

/**
 * Builds an active input-rule list from legacy `ChineseInputPreferences`.
 * Used only when the `editorInputRules` feature flag is disabled or in standalone editor mounts.
 */
export function chinesePreferencesToInputRules(
  options?: Partial<ChineseInputPreferences>,
  legacyWrapping?: unknown,
): ActiveEditorInputRule[] {
  const settings = normalizeChineseInput(options, legacyWrapping);
  const out: ActiveEditorInputRule[] = [];
  const push = (enabled: boolean, rule: PluginInputRuleDefinition) => {
    if (enabled) out.push({ ...rule, moduleId: LEGACY_MODULE_ID, moduleName: '中文输入优化' });
  };
  push(settings.quoteMarker, {
    id: 'quote-marker',
    label: '行首 》 识别为引用',
    input: '》 ',
    output: '> ',
    scope: 'lineStart',
    defaultEnabled: true,
    group: '语法快捷输入',
  });
  push(settings.orderedMarker, {
    id: 'ordered-marker',
    label: '行首 数字。 识别为有序列表',
    input: '。 ',
    output: '. ',
    scope: 'lineStart',
    linePrefix: 'digits',
    displayInput: '1。 ',
    displayOutput: '1. ',
    defaultEnabled: true,
    group: '语法快捷输入',
  });
  push(settings.codeFence, {
    id: 'code-fence',
    label: '行首 ··· 识别为代码块',
    input: '···',
    output: '```',
    scope: 'lineStart',
    defaultEnabled: true,
    group: '语法快捷输入',
  });
  push(settings.wikiLink, {
    id: 'wiki-link',
    label: '双链左右括号分别识别',
    input: '【【',
    output: '[[',
    scope: 'anywhere',
    defaultEnabled: true,
    group: '语法快捷输入',
  });
  push(settings.wikiLink, {
    id: 'wiki-link-close',
    label: '双链右括号',
    input: '】】',
    output: ']]',
    scope: 'anywhere',
    pairWith: 'wiki-link',
    requireOpenPair: true,
    defaultEnabled: true,
    group: '语法快捷输入',
  });
  push(settings.slashCommand, {
    id: 'slash-command',
    label: '空行 、 打开块菜单（仅可视化编辑）',
    input: '、',
    output: '/',
    scope: 'emptyBlock',
    editors: ['rich'],
    defaultEnabled: true,
    group: '语法快捷输入',
  });
  push(settings.middleDot, {
    id: 'middle-dot',
    label: '中文间隔号 · 映射为 `',
    input: '·',
    output: '`',
    scope: 'anywhere',
    defaultEnabled: false,
    group: '标点映射',
  });
  push(settings.brackets, {
    id: 'brackets',
    label: '中文方括号',
    input: '【',
    output: '[',
    scope: 'anywhere',
    defaultEnabled: false,
    group: '标点映射',
  });
  push(settings.brackets, {
    id: 'brackets-close',
    label: '中文右方括号',
    input: '】',
    output: ']',
    scope: 'anywhere',
    pairWith: 'brackets',
    defaultEnabled: false,
    group: '标点映射',
  });
  push(settings.parentheses, {
    id: 'parentheses',
    label: '中文圆括号',
    input: '（',
    output: '(',
    scope: 'anywhere',
    defaultEnabled: false,
    group: '标点映射',
  });
  push(settings.parentheses, {
    id: 'parentheses-close',
    label: '中文右圆括号',
    input: '）',
    output: ')',
    scope: 'anywhere',
    pairWith: 'parentheses',
    defaultEnabled: false,
    group: '标点映射',
  });
  push(settings.semicolon, {
    id: 'semicolon',
    label: '中文分号',
    input: '；',
    output: ';',
    scope: 'anywhere',
    defaultEnabled: false,
    group: '标点映射',
  });
  push(settings.comma, {
    id: 'comma',
    label: '中文逗号',
    input: '，',
    output: ',',
    scope: 'anywhere',
    defaultEnabled: false,
    group: '标点映射',
  });
  push(settings.period, {
    id: 'period',
    label: '中文句号',
    input: '。',
    output: '.',
    scope: 'anywhere',
    defaultEnabled: false,
    group: '标点映射',
  });
  push(settings.exclamation, {
    id: 'exclamation',
    label: '中文感叹号',
    input: '！',
    output: '!',
    scope: 'anywhere',
    defaultEnabled: false,
    group: '标点映射',
  });
  push(settings.ellipsisToCaret, {
    id: 'ellipsis-to-caret',
    label: '中文省略号映射为 ^',
    input: '……',
    output: '^',
    scope: 'anywhere',
    defaultEnabled: false,
    group: '标点映射',
  });
  push(settings.yenToDollar, {
    id: 'yen-to-dollar',
    label: '中文 ￥ 映射为 $',
    input: '￥',
    output: '$',
    scope: 'anywhere',
    defaultEnabled: false,
    group: '标点映射',
  });
  return out;
}
