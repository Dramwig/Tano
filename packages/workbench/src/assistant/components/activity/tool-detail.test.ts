import { describe, expect, it } from 'vitest';
import { FilePen, Search, SquareTerminal, Wrench } from 'lucide-vue-next';
import { assistantToolDetailText } from '../../engine';
import { assistantToolIcon, assistantToolInputText, assistantToolOutputText, assistantToolTarget } from './tool-detail';

describe('assistant tool detail', () => {
  it('picks a category glyph from the tool name', () => {
    expect(assistantToolIcon('shell')).toBe(SquareTerminal);
    expect(assistantToolIcon('grep')).toBe(Search);
    expect(assistantToolIcon('edit')).toBe(FilePen);
    expect(assistantToolIcon('mystery')).toBe(Wrench);
  });

  it('extracts the action target and renders commands as a prompt line', () => {
    const input = assistantToolDetailText('{"path":"notes/会议.md","offset":3}', true);
    expect(input).toContain('\n  "path"');
    expect(assistantToolTarget(input)).toBe('notes/会议.md');
    expect(assistantToolInputText(assistantToolDetailText('{"command":"npm test"}', true))).toEqual({ text: 'npm test', command: true });
    expect(assistantToolTarget(assistantToolDetailText('{"groups":["kernel","plugins"]}', true))).toBe('kernel, plugins');
    expect(assistantToolTarget('not json')).toBe('');
  });

  it('prefers stream text over the JSON envelope and bounds long output', () => {
    expect(assistantToolOutputText(assistantToolDetailText({ exitCode: 0, stdout: 'ok\n', stderr: 'warn' }))).toBe('ok\n\nwarn');
    expect(assistantToolOutputText(assistantToolDetailText({ loaded: ['a'] }))).toContain('"loaded"');
    expect(assistantToolDetailText('x'.repeat(10_000)).length).toBe(6_000);
    expect(assistantToolDetailText({})).toBe('');
  });
});
