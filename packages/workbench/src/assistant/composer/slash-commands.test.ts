import { describe, expect, it } from 'vitest';
import {
  applySlashCommandFill,
  detectSlashCommandTrigger,
  filterSlashCommands,
  findSlashCommandTokens,
  listAssistantSlashCommands,
  parseSlashCommandInvocation,
  slashCommandRequiresModel,
} from './slash-commands';

describe('assistant / slash commands', () => {
  it('finds finished command tokens for chip display', () => {
    const commands = listAssistantSlashCommands();
    const ids = (text: string, options?: { leading?: boolean }) =>
      findSlashCommandTokens(text, commands, options).map(t => [text.slice(t.start, t.end), t.command.id]);
    expect(ids('/goal /goal /compact /')).toEqual([['/goal', 'goal'], ['/goal', 'goal'], ['/compact', 'compact']]);
    // 正在输入（后面还没有空白）的不算。
    expect(ids('/goal')).toEqual([]);
    expect(ids('看看 /plan 一下')).toEqual([['/plan', 'plan']]);
    // 别名、行首限定命令、路径与 URL。
    expect(ids('/deep 做完')).toEqual([['/deep', 'goal']]);
    expect(ids('  /clear ')).toEqual([['/clear', 'clear']]);
    expect(ids('先 /clear ')).toEqual([]);
    expect(ids('/clear ', { leading: false })).toEqual([]);
    expect(ids('看 src/goal 和 https://a.com/plan ')).toEqual([]);
    expect(ids('/unknown ')).toEqual([]);
  });

  it('detects leading and inline / command triggers while ignoring paths and URLs', () => {
    expect(detectSlashCommandTrigger('/', 1)).toEqual({ start: 0, end: 1, query: '' });
    expect(detectSlashCommandTrigger('/com', 4)).toEqual({ start: 0, end: 4, query: 'com' });
    expect(detectSlashCommandTrigger('  /mem', 6)).toEqual({ start: 2, end: 6, query: 'mem' });
    expect(detectSlashCommandTrigger('/memory 偏好', 10)).toBeNull();
    expect(detectSlashCommandTrigger('看看 /pl', 6)).toEqual({
      start: 3,
      end: 6,
      query: 'pl',
      inline: true,
    });
    expect(detectSlashCommandTrigger('帮我/gr', 5)).toEqual({
      start: 2,
      end: 5,
      query: 'gr',
      inline: true,
    });
    expect(detectSlashCommandTrigger('docs/plan', 9)).toBeNull();
    expect(detectSlashCommandTrigger('https://a.com/plan', 18)).toBeNull();
  });

  it('filters commands by name, alias, and label with prefix matches first', () => {
    const commands = listAssistantSlashCommands({ canUseCodingMode: true, codingMode: true });
    expect(filterSlashCommands(commands, '')).toHaveLength(commands.length);
    expect(filterSlashCommands(commands, 'co').map(c => c.id)).toEqual(['compact', 'coding']);
    expect(filterSlashCommands(commands, 'reset').map(c => c.id)).toEqual(['new']);
    expect(filterSlashCommands(commands, '记忆').map(c => c.id)).toEqual(['memory', 'learn']);
  });

  it('only includes /coding when coding mode is available', () => {
    const desktopCommands = listAssistantSlashCommands({ canUseCodingMode: true });
    const webCommands = listAssistantSlashCommands({ canUseCodingMode: false });
    expect(desktopCommands.some(c => c.id === 'coding')).toBe(true);
    expect(webCommands.some(c => c.id === 'coding')).toBe(false);
  });

  it('fills command token with trailing space and parses invocations with args', () => {
    const commands = listAssistantSlashCommands();
    const trigger = detectSlashCommandTrigger('/mem', 4)!;
    const memoryCmd = commands.find(c => c.id === 'memory')!;
    expect(applySlashCommandFill('/mem', trigger, memoryCmd)).toEqual({
      text: '/memory ',
      caret: 8,
    });

    expect(parseSlashCommandInvocation('/memory 输出风格', commands)).toEqual({
      command: memoryCmd,
      args: '输出风格',
    });
    expect(parseSlashCommandInvocation('/reset', commands)?.command.id).toBe('new');
    expect(parseSlashCommandInvocation('/unknown-cmd', commands)).toBeNull();
    expect(parseSlashCommandInvocation('普通消息 /clear', commands)).toBeNull();
    expect(parseSlashCommandInvocation('docs/compact', commands)).toBeNull();
    expect(parseSlashCommandInvocation('https://a.com/new', commands)).toBeNull();

    // Inline action commands extract remaining text as args while preserving workflow tokens
    expect(parseSlashCommandInvocation('CRDT 和 OT 区别 /btw', commands)).toEqual({
      command: commands.find(c => c.id === 'btw'),
      args: 'CRDT 和 OT 区别',
    });
    expect(parseSlashCommandInvocation('重点保留架构决策 /compact', commands)).toEqual({
      command: commands.find(c => c.id === 'compact'),
      args: '重点保留架构决策',
    });
    expect(parseSlashCommandInvocation('帮我写周报 /new /plan', commands)).toEqual({
      command: commands.find(c => c.id === 'new'),
      args: '帮我写周报 /plan',
    });
    expect(parseSlashCommandInvocation('换个方案 B /fork', commands)).toEqual({
      command: commands.find(c => c.id === 'fork'),
      args: '换个方案 B',
    });
    expect(parseSlashCommandInvocation('输出风格偏好 /memory', commands)).toEqual({
      command: memoryCmd,
      args: '输出风格偏好',
    });
    const desktopCommands = listAssistantSlashCommands({ canUseCodingMode: true });
    expect(parseSlashCommandInvocation('帮我跑单测 /coding', desktopCommands)).toEqual({
      command: desktopCommands.find(c => c.id === 'coding'),
      args: '帮我跑单测',
    });
    expect(slashCommandRequiresModel(parseSlashCommandInvocation('/new', commands)!)).toBe(false);
    expect(slashCommandRequiresModel(parseSlashCommandInvocation('写周报 /new', commands)!)).toBe(true);
    expect(slashCommandRequiresModel(parseSlashCommandInvocation('/compact', commands)!)).toBe(true);
    expect(slashCommandRequiresModel(parseSlashCommandInvocation('偏好 /memory', commands)!)).toBe(false);
  });

  it('includes btw, plan, goal, grill-me, and learn commands with aliases and capabilities', () => {
    const commands = listAssistantSlashCommands();
    const ids = commands.map(c => c.id);
    expect(ids.slice(0, 5)).toEqual(['btw', 'plan', 'goal', 'grill-me', 'learn']);

    const btw = commands.find(c => c.id === 'btw')!;
    expect(btw.acceptsArgs).toBe(true);
    expect(btw.requiresModel).toBe(true);
    expect(btw.allowWhileBusy).toBe(true);
    expect(filterSlashCommands(commands, '', { whileBusyOnly: true }).map(c => c.id)).toEqual(['btw']);
    expect(parseSlashCommandInvocation('/btw 什么是 CRDT', commands)).toEqual({
      command: btw,
      args: '什么是 CRDT',
    });
    expect(parseSlashCommandInvocation('/aside 顺便问一下', commands)?.command.id).toBe('btw');

    for (const id of ['plan', 'goal', 'grill-me', 'learn'] as const) {
      const cmd = commands.find(c => c.id === id)!;
      expect(cmd.acceptsArgs).toBe(true);
      expect(cmd.requiresModel).toBe(true);
      expect(cmd.allowInline).toBe(true);
      expect(cmd.argHint).toBeUndefined();
    }

    expect(filterSlashCommands(commands, 'clear', { inlineOnly: true })).toEqual([]);
    expect(filterSlashCommands(commands, '', { inlineOnly: true }).map(c => c.id)).toEqual([
      'btw',
      'plan',
      'goal',
      'grill-me',
      'learn',
      'compact',
      'new',
      'fork',
      'memory',
    ]);
    expect(
      filterSlashCommands(listAssistantSlashCommands({ canUseCodingMode: true }), '', {
        inlineOnly: true,
      }).map(c => c.id),
    ).toContain('coding');
    expect(filterSlashCommands(commands, 'grill').map(c => c.id)).toEqual(['grill-me']);
    expect(filterSlashCommands(commands, 'remember').map(c => c.id)).toEqual(['learn']);
    expect(parseSlashCommandInvocation('/plan 梳理需求', commands)).toEqual({
      command: commands.find(c => c.id === 'plan'),
      args: '梳理需求',
    });
    expect(parseSlashCommandInvocation('/grill 架构评审', commands)?.command.id).toBe('grill-me');
    expect(parseSlashCommandInvocation('/goal 完成文档迁移', commands)?.command.id).toBe('goal');
    expect(parseSlashCommandInvocation('/learn 记住这个约定', commands)?.command.id).toBe('learn');
  });
});
