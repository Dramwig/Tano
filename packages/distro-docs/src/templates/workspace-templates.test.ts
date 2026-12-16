// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import { builtinTemplates, loadTemplates, materializeTemplate, nameTemplate, renderTemplate, saveTemplate, templateEntryPath, templateVariables, writeTemplateFiles } from './workspace-templates';
import { documentTargets, parseDataTable } from '@tano.page/protocol';

it('creates a page with nested sub-pages under a fresh folder, following the folder home setting', async () => {
  // The demo adapter requires Web Locks once data tables exist.
  vi.stubGlobal('navigator', Object.create(navigator, { locks: { value: { request: async (_name: string, action: () => unknown) => action() } } }));
  localStorage.clear(); const adapter = new DemoAdapter();
  const workspace = await adapter.refresh();
  const template = builtinTemplates.find(item => item.id === 'project')!;
  const values = { title: '新官网', date: '2026-12-11', owner: '张三' };
  const files = materializeTemplate(template, values, 'index.md');
  expect(files.map(file => file.path)).toContain('会议记录/index.md');
  // Links into renamed home pages follow the rename; sibling links stay intact.
  expect(files.find(file => file.path === '复盘.md')!.content).toContain('](index.md)');
  expect(files.find(file => file.path === 'index.md')!.content).toContain('](会议记录/index.md)');
  expect(files.find(file => file.path === 'index.md')!.content).toContain('](需求与范围.md)');
  const entry = templateEntryPath(template, 'index.md');
  const first = await writeTemplateFiles(adapter, '新官网', files, entry, workspace.id);
  const second = await writeTemplateFiles(adapter, '新官网', files, entry, workspace.id);
  expect(first.entry).toBe('新官网/index.md');
  expect(second.folder).toBe('新官网 2');
  const tables = await Promise.all([first, second].map(async receipt =>
    parseDataTable((await adapter.read(`${receipt.folder}/任务看板.table.json`)).content)));
  expect(tables[0]!.id).not.toBe(tables[1]!.id);
  expect(tables[0]!.name).toBe('任务看板');
  expect((await adapter.read(first.entry)).content).toContain('title: "新官网"');
  await expect(writeTemplateFiles(adapter, '新官网', files, entry, 'other')).rejects.toThrow('工作区已切换');
  vi.unstubAllGlobals();
});
import { parse } from 'yaml';

it('keeps Markdown templates portable and out of user document targets and searches', async () => {
  localStorage.clear(); const adapter = new DemoAdapter();
  const path = await saveTemplate(adapter, '# 验收模板\n\n{{title}} {{owner}} {{title}}\n');
  const workspace = await adapter.refresh();
  const template = (await loadTemplates(adapter, workspace)).templates[0]!;
  expect(template.path).toBe(path);
  expect(templateVariables(template.content)).toEqual(['title', 'owner']);
  expect(renderTemplate(template.content, { title: '验收', owner: 'Alice' })).toContain('验收 Alice 验收');
  expect(() => renderTemplate(template.content, { title: '验收' })).toThrow('owner');
  expect(documentTargets(workspace.id, workspace.files).some(target => target.path === path)).toBe(false);
  expect(await adapter.search(workspace.id, '验收模板')).toEqual([]);
});
it('merges independent template edits and preserves overlapping external changes', async () => {
  localStorage.clear(); const adapter = new DemoAdapter();
  const path = await saveTemplate(adapter, '# 模板\n\n标题\n\n备注\n');
  const base = (await loadTemplates(adapter, await adapter.refresh())).templates[0]!;
  await adapter.write(path, '# 模板\n\n标题\n\n外部备注\n', base.snapshot!.hash);
  await saveTemplate(adapter, '# 模板\n\n修改标题\n\n备注\n', base);
  expect((await adapter.read(path)).content).toContain('修改标题\n\n外部备注');
  await expect(saveTemplate(adapter, '# 模板\n\n另一标题\n\n备注\n', base)).rejects.toThrow('外部修改');
  expect((await adapter.read(path)).content).toContain('修改标题');
});
it('keeps the template name in Markdown metadata while preserving document frontmatter on use', async () => {
  localStorage.clear(); const adapter = new DemoAdapter();
  const content = nameTemplate('---\nowner: "{{owner}}"\n---\n# {{title}}\n', '团队周报');
  await saveTemplate(adapter, content);
  expect((await loadTemplates(adapter, await adapter.refresh())).templates[0]!.name).toBe('团队周报');
  const rendered = renderTemplate(content, { owner: 'Alice', title: '第 1 周' });
  expect(rendered).toContain('owner: "Alice"');
  expect(rendered).toContain('# 第 1 周');
  expect(rendered).not.toContain('tanoTemplate');
  const quoted = renderTemplate(content, { owner: 'Alice "QA"', title: '第 2 周' });
  expect(parse(quoted.split('---')[1]!).owner).toBe('Alice "QA"');
});
