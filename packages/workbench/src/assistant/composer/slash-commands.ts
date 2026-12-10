export type SlashCommandId =
  | 'btw'
  | 'plan'
  | 'goal'
  | 'grill-me'
  | 'learn'
  | 'compact'
  | 'new'
  | 'fork'
  | 'clear'
  | 'model'
  | 'skills'
  | 'memory'
  | 'mcp'
  | 'coding';

export interface SlashCommandDefinition {
  id: SlashCommandId;
  name: string;
  aliases?: readonly string[];
  label: string;
  description: string;
  /** Optional usage hint shown beside the command name (e.g. `[关键词]`). */
  argHint?: string;
  /** Whether selecting the command should fill `/name ` so the user can type arguments. */
  acceptsArgs?: boolean;
  /** Whether executing the command sends a turn to the configured model. */
  requiresModel?: boolean;
  /** Whether the command can also be triggered and used anywhere inside a sentence. */
  allowInline?: boolean;
  /** Whether the command can execute immediately while the main conversation is busy. */
  allowWhileBusy?: boolean;
}

export interface SlashCommandTrigger {
  start: number;
  end: number;
  query: string;
  /** True when `/` appears after earlier text rather than at the start of the composer. */
  inline?: boolean;
}

export interface ParsedSlashCommand {
  command: SlashCommandDefinition;
  args: string;
}

export interface SlashCommandContextFlags {
  canUseCodingMode?: boolean;
  codingMode?: boolean;
  hasMessages?: boolean;
  skillCount?: number;
  demo?: boolean;
}

export function listAssistantSlashCommands(
  flags: SlashCommandContextFlags = {},
  translate: (key: string, params?: readonly unknown[]) => string = key => key,
): SlashCommandDefinition[] {
  const items: SlashCommandDefinition[] = [
    {
      id: 'btw',
      name: 'btw',
      aliases: ['aside'],
      label: translate('顺便问一下'),
      description: translate('不打断主任务、不写入主上下文，快速插问一个临时问题'),
      acceptsArgs: true,
      requiresModel: true,
      allowInline: true,
      allowWhileBusy: true,
    },
    {
      id: 'plan',
      name: 'plan',
      aliases: ['planning'],
      label: translate('制定实施计划'),
      description: translate('先梳理目标、边界与分步方案，确认后再动手执行'),
      acceptsArgs: true,
      requiresModel: true,
      allowInline: true,
    },
    {
      id: 'goal',
      name: 'goal',
      aliases: ['deep'],
      label: translate('深度目标模式'),
      description: translate('围绕目标持续拆解、执行与自检，直到彻底完成并给出验收结果'),
      acceptsArgs: true,
      requiresModel: true,
      allowInline: true,
    },
    {
      id: 'grill-me',
      name: 'grill-me',
      aliases: ['grill', 'interview'],
      label: translate('深度追问对齐'),
      description: translate('通过逐轮聚焦提问压力测试方案细节，补齐盲区与边界决策'),
      acceptsArgs: true,
      requiresModel: true,
      allowInline: true,
    },
    {
      id: 'learn',
      name: 'learn',
      aliases: ['remember'],
      label: translate('沉淀规则与经验'),
      description: translate('将纠偏、偏好或工作流经验提炼并持久化到长期记忆或工作区规则'),
      acceptsArgs: true,
      requiresModel: true,
      allowInline: true,
    },
    {
      id: 'compact',
      name: 'compact',
      label: translate('压缩上下文'),
      description: translate('用模型摘要压缩较早对话，释放上下文窗口'),
      allowInline: true,
    },
    {
      id: 'new',
      name: 'new',
      aliases: ['reset'],
      label: translate('新建会话'),
      description: translate('开启一条全新的助手会话'),
      allowInline: true,
    },
    {
      id: 'fork',
      name: 'fork',
      label: translate('分叉会话'),
      description: translate('从当前最新消息分叉一条新会话，保留上下文探索分支'),
      allowInline: true,
    },
    {
      id: 'clear',
      name: 'clear',
      label: translate('清空草稿与上下文'),
      description: translate('清空当前输入内容、已选文档、附件与插件上下文'),
    },
    {
      id: 'model',
      name: 'model',
      label: translate('切换模型'),
      description: translate('打开模型选择菜单切换当前会话模型'),
    },
    {
      id: 'skills',
      name: 'skills',
      aliases: ['skill'],
      label: translate('查看可用技能'),
      description:
        flags.skillCount && flags.skillCount > 0
          ? translate('已发现 {0} 个 Agent Skill，输入 $ 可直接调用', [flags.skillCount])
          : translate('刷新并查看当前工作区与插件的 Agent Skills'),
    },
    {
      id: 'memory',
      name: 'memory',
      aliases: ['mem'],
      label: translate('检索长期记忆'),
      description: translate('查看当前记忆提供方，或带关键词检索长期记忆'),
      argHint: translate('[关键词]'),
      acceptsArgs: true,
      allowInline: true,
    },
    {
      id: 'mcp',
      name: 'mcp',
      label: translate('外部 MCP 服务'),
      description: flags.demo
        ? translate('外部 MCP 服务仅在桌面端可用')
        : translate('查看当前工作区与全局已配置的外部 MCP 服务器'),
    },
  ];

  if (flags.canUseCodingMode) {
    items.push({
      id: 'coding',
      name: 'coding',
      aliases: ['code'],
      label: flags.codingMode ? translate('关闭代码与终端模式') : translate('开启代码与终端模式'),
      description: flags.codingMode
        ? translate('当前已开启桌面代码编辑与终端能力，执行以切换为纯文档模式')
        : translate('当前为纯文档模式，执行以开启代码读写与终端能力'),
      allowInline: true,
    });
  }

  return items;
}

const slashBodyPattern = /^[a-zA-Z0-9_-]*$/;

/** Detect a `/` slash command trigger before `caret` (leading or inline, closing once whitespace is typed). */
export function detectSlashCommandTrigger(text: string, caret: number): SlashCommandTrigger | null {
  if (caret < 1 || caret > text.length) return null;
  const before = text.slice(0, caret);
  const leading = before.match(/^([ \t]*)\/([a-zA-Z0-9_-]*)$/);
  if (leading) {
    const leadingSpaces = leading[1]?.length ?? 0;
    const query = leading[2] ?? '';
    if (!slashBodyPattern.test(query)) return null;
    return { start: leadingSpaces, end: caret, query };
  }
  const inline = before.match(/(?:^|[^a-zA-Z0-9._~:/\\-])\/([a-zA-Z0-9_-]*)$/);
  if (!inline) return null;
  const query = inline[1] ?? '';
  if (!slashBodyPattern.test(query)) return null;
  return { start: caret - 1 - query.length, end: caret, query, inline: true };
}

export function filterSlashCommands(
  commands: readonly SlashCommandDefinition[],
  query: string,
  options: { inlineOnly?: boolean; whileBusyOnly?: boolean } = {},
): SlashCommandDefinition[] {
  let pool = options.inlineOnly ? commands.filter(cmd => cmd.allowInline) : commands;
  if (options.whileBusyOnly) pool = pool.filter(cmd => cmd.allowWhileBusy);
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [...pool];
  const scored: { command: SlashCommandDefinition; score: number }[] = [];
  for (const command of pool) {
    const name = command.name.toLocaleLowerCase();
    const aliases = (command.aliases ?? []).map(a => a.toLocaleLowerCase());
    const label = command.label.toLocaleLowerCase();
    const desc = command.description.toLocaleLowerCase();
    let score = 0;
    if (name === needle || aliases.includes(needle)) score = 100;
    else if (name.startsWith(needle) || aliases.some(a => a.startsWith(needle))) score = 80;
    else if (name.includes(needle) || aliases.some(a => a.includes(needle))) score = 60;
    else if (label.includes(needle)) score = 40;
    else if (desc.includes(needle)) score = 20;
    else continue;
    scored.push({ command, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.map(item => item.command);
}

export function applySlashCommandFill(
  text: string,
  trigger: SlashCommandTrigger,
  command: SlashCommandDefinition,
): { text: string; caret: number } {
  const before = text.slice(0, trigger.start);
  const after = text.slice(trigger.end);
  const token = `/${command.name}`;
  const suffix = after.startsWith(' ') || after.startsWith('\n') ? '' : ' ';
  const nextText = `${before}${token}${suffix}${after}`;
  return { text: nextText, caret: before.length + token.length + suffix.length };
}

const inlineSlashTokenPattern =
  /(^|[^a-zA-Z0-9._~:/\\-])\/([a-zA-Z0-9_-]+)(?![a-zA-Z0-9_/-]|\.[a-zA-Z0-9])/g;
const workflowSlashCommandIds = new Set<SlashCommandId>(['plan', 'goal', 'grill-me', 'learn']);

function stripInlineSlashToken(text: string, tokenStart: number, tokenEnd: number): string {
  let before = text.slice(0, tokenStart);
  let after = text.slice(tokenEnd);
  if (/[ \t]+$/.test(before) && /^[ \t]+/.test(after)) {
    before = before.replace(/[ \t]+$/, '');
    after = ` ${after.replace(/^[ \t]+/, '')}`;
  } else if (/[ \t]+$/.test(before) && (!after || after.startsWith('\n'))) {
    before = before.replace(/[ \t]+$/, '');
  } else if (/^[ \t]+/.test(after) && (!before || before.endsWith('\n'))) {
    after = after.replace(/^[ \t]+/, '');
  }
  return `${before}${after}`.trim();
}

export interface SlashCommandTokenRange {
  start: number;
  end: number;
  command: SlashCommandDefinition;
}

/**
 * Locate finished slash-command tokens for display (the composer shows them as chips).
 * A token counts once it is followed by whitespace, so the one still being typed stays plain text
 * and can be edited character by character. The first token of the prompt may name any command;
 * later ones must be inline-enabled, matching what `parseSlashCommandInvocation` /
 * `resolveWorkflowRuntimePolicy` will actually recognise. URLs and paths are ignored.
 */
export function findSlashCommandTokens(
  text: string,
  commands: readonly SlashCommandDefinition[],
  /** `leading: false` when `text` is a later slice of the prompt, so no token can be the leading one. */
  options: { leading?: boolean } = {},
): SlashCommandTokenRange[] {
  const byName = new Map<string, SlashCommandDefinition>();
  for (const command of commands) {
    for (const alias of command.aliases ?? []) byName.set(alias.toLocaleLowerCase(), command);
  }
  for (const command of commands) byName.set(command.name.toLocaleLowerCase(), command);
  const leadingStart = options.leading === false ? -1 : text.length - text.trimStart().length;
  const ranges: SlashCommandTokenRange[] = [];
  for (const match of text.matchAll(inlineSlashTokenPattern)) {
    const start = (match.index ?? 0) + (match[1] ?? '').length;
    const end = (match.index ?? 0) + match[0].length;
    if (!/\s/.test(text[end] ?? '')) continue;
    const command = byName.get((match[2] ?? '').toLocaleLowerCase());
    if (!command) continue;
    if (start !== leadingStart && !command.allowInline) continue;
    ranges.push({ start, end, command });
  }
  return ranges;
}

export function slashCommandRequiresModel(parsed: ParsedSlashCommand): boolean {
  if (parsed.command.requiresModel) return true;
  if (parsed.command.id === 'compact') return true;
  if (
    parsed.args &&
    (parsed.command.id === 'new' || parsed.command.id === 'fork' || parsed.command.id === 'coding')
  ) {
    return true;
  }
  return false;
}

/**
 * Parse a submitted prompt into a known slash command.
 * Supports leading `/cmd [args]` for all commands, plus inline `... /cmd ...` for inline-enabled action commands
 * (`btw`, `compact`, `new`, `fork`, `memory`, `coding`), ignoring URLs and file paths.
 * Inline workflow modifiers (`plan`, `goal`, `grill-me`, `learn`) stay in the prompt for `resolveWorkflowRuntimePolicy`.
 */
export function parseSlashCommandInvocation(
  text: string,
  commands: readonly SlashCommandDefinition[],
): ParsedSlashCommand | null {
  const trimmed = text.trim();
  const findCommand = (rawName: string) =>
    commands.find(
      item =>
        item.name.toLocaleLowerCase() === rawName ||
        item.aliases?.some(alias => alias.toLocaleLowerCase() === rawName),
    );

  const leading = trimmed.match(/^\/([a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/);
  if (leading) {
    const rawName = (leading[1] ?? '').toLocaleLowerCase();
    const args = (leading[2] ?? '').trim();
    const command = findCommand(rawName);
    if (command) return { command, args };
  }

  for (const match of trimmed.matchAll(inlineSlashTokenPattern)) {
    const rawName = (match[2] ?? '').toLocaleLowerCase();
    const command = findCommand(rawName);
    if (!command || !command.allowInline || workflowSlashCommandIds.has(command.id)) continue;
    const prefixLength = (match[1] ?? '').length;
    const tokenStart = (match.index ?? 0) + prefixLength;
    const tokenEnd = (match.index ?? 0) + match[0].length;
    const args = stripInlineSlashToken(trimmed, tokenStart, tokenEnd);
    return { command, args };
  }

  return null;
}
