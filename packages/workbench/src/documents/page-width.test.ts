import { expect, it } from 'vitest';
import { effectivePageWidth, pageWidthProperty, withPageWidth } from './page-width';
import { builtinTemplates, templateFiles } from '../workspace/demo/workspace-templates';

it('reads and toggles the page width declared in Markdown', () => {
  expect(pageWidthProperty('# 无属性')).toBeUndefined();
  expect(pageWidthProperty('---\nwidth: Full\n---\n正文')).toBe('full');
  expect(pageWidthProperty('---\nwidth: 600\n---\n')).toBeUndefined();
  expect(pageWidthProperty('---\nwidth: [\n---\n')).toBeUndefined();
});

it('stores the width choice in the page, removing it again when back to normal', () => {
  const page = '---\ntitle: 看板\n---\n正文\n';
  const wide = withPageWidth(page, 'full');
  expect(wide).toBe('---\ntitle: 看板\nwidth: full\n---\n正文\n');
  expect(withPageWidth(wide, 'normal')).toBe(page);
  expect(withPageWidth('正文\n', 'normal')).toBe('正文\n');
  expect(pageWidthProperty(withPageWidth('正文\n', 'full'))).toBe('full');
});

it('reads legacy workspace widths only as a fallback and overrides them explicitly', () => {
  expect(effectivePageWidth('正文', true)).toBe('full');
  expect(effectivePageWidth('---\nwidth: normal\n---\n', true)).toBe('normal');
  const normal = withPageWidth('正文\n', 'normal', true);
  expect(pageWidthProperty(normal)).toBe('normal');
  expect(effectivePageWidth(normal, true)).toBe('normal');
});

it('lays out dashboards full width and keeps reading pages at text width', () => {
  const entry = (id: string) => {
    const template = builtinTemplates.find(item => item.id === id)!;
    return pageWidthProperty(templateFiles(template).find(file => file.path === (template.entry ?? ''))?.content ?? template.content);
  };
  for (const id of ['finance', 'project', 'course', 'research', 'knowledge', 'reading', 'travel']) expect(entry(id), id).toBe('full');
  for (const id of ['meeting', 'weekly', 'prd', 'paper', 'journal']) expect(entry(id), id).toBeUndefined();
});
