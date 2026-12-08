import type { Component } from 'vue';
import {
  Blocks, Brain, FilePen, FileText, Flag, Globe, MessageCircleQuestion, MousePointerClick,
  Package, Search, SquareTerminal, Trash2, Wrench,
} from 'lucide-vue-next';

/** Pick a category glyph from the tool name so a step is recognisable at a glance. */
export function assistantToolIcon(name: string): Component {
  const n = name.toLowerCase();
  if (n === 'ask_user') return MessageCircleQuestion;
  if (n === 'goal_complete') return Flag;
  if (n.startsWith('memory_')) return Brain;
  if (n.startsWith('ui_')) return MousePointerClick;
  if (n.startsWith('mcp__') || n === 'load_tools') return Blocks;
  if (/(^|_)(shell|exec|command|terminal|run)(_|$)/.test(n)) return SquareTerminal;
  if (/web|fetch|url|browse/.test(n)) return Globe;
  if (/delete|remove|forget|trash/.test(n)) return Trash2;
  if (/find|grep|search|query|recall|lookup/.test(n)) return Search;
  if (/edit|write|patch|replace|create|rename|move|update|stage|propose/.test(n)) return FilePen;
  if (/plugin|kernel|module|install|checkout|extension/.test(n)) return Package;
  if (/read|inspect|snapshot|open|list|view|skill/.test(n)) return FileText;
  return Wrench;
}

const TARGET_KEYS = ['command', 'path', 'filePath', 'file', 'destination', 'url', 'query', 'pattern', 'title', 'name'];

function parsed(text: string | undefined): unknown {
  if (!text) return undefined;
  try { return JSON.parse(text); } catch { return undefined; }
}

/** The object of the action (file, query, command…), shown after the tool label like "读取文件 notes.md". */
export function assistantToolTarget(input: string | undefined): string {
  const value = parsed(input);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '';
  const record = value as Record<string, unknown>;
  for (const key of TARGET_KEYS) {
    const item = record[key];
    if (typeof item === 'string' && item.trim()) return item.trim().split('\n')[0]!.slice(0, 160);
  }
  for (const item of Object.values(record)) {
    if (Array.isArray(item) && item.length && item.every(entry => typeof entry === 'string')) return item.join(', ').slice(0, 160);
  }
  return '';
}

/** Shell-like calls read best as a prompt line; everything else keeps the pretty-printed arguments. */
export function assistantToolInputText(input: string | undefined): { text: string; command: boolean } {
  const value = parsed(input);
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const command = (value as Record<string, unknown>).command;
    if (typeof command === 'string' && Object.keys(value).length <= 3) return { text: command, command: true };
  }
  return { text: input ?? '', command: false };
}

const STREAM_KEYS = ['stdout', 'output', 'content', 'text', 'result'];

/** Prefer a tool's own stream text (stdout/stderr/content) over its JSON envelope. */
export function assistantToolOutputText(output: string | undefined): string {
  if (!output) return '';
  const value = parsed(output);
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    const streams = STREAM_KEYS.map(key => record[key]).filter((item): item is string => typeof item === 'string' && !!item.trim());
    const stderr = typeof record.stderr === 'string' && record.stderr.trim() ? record.stderr : '';
    if (streams.length || stderr) return [streams[0], stderr].filter(Boolean).join('\n');
  }
  return output;
}
