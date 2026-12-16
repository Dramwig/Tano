import { expect, it } from 'vitest';
import { parse } from 'yaml';
import { isDataTableFilePath, parseDataTable } from '@tano.page/protocol';
import { allTemplateVariables, builtinTemplates, isTemplatePage, renderTemplate, templateFiles, templateShape } from './workspace-templates';
import { filterTemplates, orderedBuiltinTemplates, previewTableContent, templateDocumentPath, templateFolderPath, templateInfo, templatePreview } from './template-catalog';

it('keeps workspace templates in their own category even when their names match builtins', () => {
  const custom = { ...builtinTemplates.find(item => item.id === 'meeting')!, id: 'custom-meeting', path: '.tano/templates/custom.md' };
  expect(filterTemplates([...builtinTemplates, custom], 'custom', '会议')).toEqual([custom]);
  expect(filterTemplates([...builtinTemplates, custom], 'life', '会议')).toEqual([]);
  // Sub-page content is searchable too.
  expect(filterTemplates(builtinTemplates, 'all', '启动会').map(item => item.id)).toEqual(['project']);
});

it('previews missing variables without allowing sample values to be written', () => {
  const template = builtinTemplates.find(item => item.id === 'meeting')!;
  const values = { title: '保留标题', date: '2026-10-11', owner: '' };
  expect(templatePreview(template, values)).toContain('**参与人** 待补充');
  expect(templatePreview(template, values)).toContain('title: "保留标题"');
  expect(values.owner).toBe('');
  expect(() => renderTemplate(template.content, values)).toThrow('owner');
});

it('ships valid, categorized built-ins: YAML properties render and tables parse', () => {
  expect(orderedBuiltinTemplates()).toHaveLength(builtinTemplates.length);
  const shapes = new Set(builtinTemplates.map(templateShape));
  expect([...shapes].sort()).toEqual(['folder', 'page', 'pages']);
  const values = { title: '标题 "引号"', date: '2026-12-11', owner: '张三', project: '同页' };
  for (const template of builtinTemplates) {
    expect(templateInfo(template).description, template.id).not.toBe('从模板开始，写下新的一页。');
    const files = templateFiles(template);
    if (templateShape(template) === 'pages') expect(files.some(file => file.path === 'README.md'), template.id).toBe(true);
    for (const file of files) {
      if (isDataTableFilePath(file.path)) {
        const parsed = parseDataTable(previewTableContent(file.content, values));
        expect(parsed.views.length, file.path).toBeGreaterThan(0);
        continue;
      }
      expect(isTemplatePage(file)).toBe(true);
      // renderTemplate parses the YAML header, so invalid properties would throw here.
      const rendered = renderTemplate(file.content, values);
      const header = /^---\n([\s\S]*?)\n---/.exec(rendered)?.[1];
      if (header) expect(parse(header), file.path).toBeTypeOf('object');
      expect(rendered, file.path).not.toContain('{{');
    }
    expect(allTemplateVariables(template).every(key => key in values), template.id).toBe(true);
  }
});

it('suggests a portable unused filename with workspace path equivalence', () => {
  expect(templateDocumentPath('项目/计划', ['项目-计划.md', '项目-计划 2.md'])).toBe('项目-计划 3.md');
  expect(templateDocumentPath('Report', ['ＲＥＰＯＲＴ.md'])).toBe('Report 2.md');
  expect(templateFolderPath('项目空间', ['项目空间', '项目空间/README.md'])).toBe('项目空间 2');
});

it('only links embeds and buttons to tables that ship with the template, and to views that exist', () => {
  for (const template of builtinTemplates) {
    const files = templateFiles(template);
    for (const file of files.filter(isTemplatePage)) {
      for (const match of file.content.matchAll(/^:{3,}(embed|button)\n\n\[[^\]]*\]\(([^)]+)\)/gm)) {
        const url = match[2]!;
        const [reference, view = ''] = url.split('#');
        const [relative, query = ''] = reference!.split('?');
        const base = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/') + 1) : '';
        const target = files.find(item => item.path === base + relative || item.path === relative.replace(/^\.\.\//, ''));
        expect(target, `${template.id}/${file.path} → ${url}`).toBeDefined();
        const table = parseDataTable(previewTableContent(target!.content));
        if (view) expect(table.views.some(item => item.name === view || item.id === view), `${template.id} view ${view}`).toBe(true);
        for (const pair of query.split('&').filter(Boolean)) {
          const [key, value] = pair.split('=');
          const field = table.fields.find(item => item.name === key || item.id === key);
          expect(field, `${template.id} button field ${key}`).toBeDefined();
          if (field!.options) expect(field!.options, `${template.id} ${key}=${value}`).toContain(value);
        }
      }
    }
  }
});
