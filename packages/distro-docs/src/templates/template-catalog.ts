import { t } from '@tano.page/workbench/i18n/i18n';
import { localDayKey } from '@tano.page/protocol/assistant-tasks';
import { builtinTemplates, renderTemplate, renderTemplateTable, templateFiles, templateShape, templateVariables } from './workspace-templates';
import type { DocumentTemplate } from './workspace-templates';
import { pathKey } from '@tano.page/protocol';

export type TemplateCategory = 'all' | 'work' | 'study' | 'life' | 'custom';
export const templateCategories: { id: TemplateCategory; label: string }[] = [
  { id: 'all', get label() { return t('推荐'); } }, { id: 'work', get label() { return t('工作'); } },
  { id: 'study', get label() { return t('学习'); } }, { id: 'life', get label() { return t('生活'); } }, { id: 'custom', get label() { return t('我的模板'); } },
];
const catalog: Record<string, { category: TemplateCategory; description: string; tone: string }> = {
  finance: { category: 'life', get description() { return t('钱包、收支和预算在一个看板上：一键记账，资产分布与支出构成自动成图。'); }, tone: 'sand' },
  project: { category: 'work', get description() { return t('任务看板、进度图和快捷按钮嵌在首页，需求、会议和复盘作为子页面。'); }, tone: 'blue' },
  meeting: { category: 'work', get description() { return t('记录讨论、沉淀决定，让每次会议都有下一步。'); }, tone: 'mint' },
  weekly: { category: 'work', get description() { return t('梳理本周进展，明确下周计划。'); }, tone: 'blue' },
  prd: { category: 'work', get description() { return t('用标签页和流程图讲清楚背景、方案与范围。'); }, tone: 'lavender' },
  course: { category: 'study', get description() { return t('课程表、作业看板和掌握程度图表，每一讲一页笔记。'); }, tone: 'mint' },
  paper: { category: 'study', get description() { return t('一句话总结、分标签精读，读完一篇就留下一篇。'); }, tone: 'mint' },
  research: { category: 'study', get description() { return t('文献看板、实验台账和阅读进度图，按文件夹组织一个课题。'); }, tone: 'lavender' },
  knowledge: { category: 'study', get description() { return t('按项目、领域、资源、归档整理你的知识与资料。'); }, tone: 'sand' },
  reading: { category: 'life', get description() { return t('按状态排好的书架、阅读统计和读书笔记，一键加入想读。'); }, tone: 'mint' },
  travel: { category: 'life', get description() { return t('行程、行李清单和自动汇总的预算图，出发前都准备好。'); }, tone: 'blue' },
  journal: { category: 'life', get description() { return t('感谢、收获与晚间回顾，每天几分钟。'); }, tone: 'sand' },
};
/** Display order shared by the template library and the marketplace. */
export const templateOrder = ['finance', 'project', 'meeting', 'course', 'research', 'reading', 'weekly', 'prd', 'travel', 'paper', 'knowledge', 'journal'];
export const orderedBuiltinTemplates = () =>
  [...builtinTemplates].sort((a, b) => templateOrder.indexOf(a.id) - templateOrder.indexOf(b.id));
/** Short structure label shown on cards, e.g. "4 个页面" or "6 个文件". */
export function templateStructureLabel(template: DocumentTemplate) {
  const shape = templateShape(template);
  if (shape === 'page') return template.path ? t('工作区') : t('单页');
  const count = templateFiles(template).length;
  return shape === 'pages' ? t('{0} 个页面', [count]) : t('{0} 个文件', [count]);
}
export function templateInfo(template: DocumentTemplate) {
  return template.path ? { category: 'custom' as const, get description() { return t('保存在当前工作区，可重复使用和编辑。'); }, tone: 'lavender' }
    : catalog[template.id] ?? { category: 'work' as const, get description() { return t('从模板开始，写下新的一页。'); }, tone: 'mint' };
}
export function filterTemplates(templates: DocumentTemplate[], category: TemplateCategory, query: string) {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return templates.filter(template => {
    const info = templateInfo(template);
    const files = templateFiles(template).map(file => `${file.path} ${file.path.endsWith('.json') ? '' : file.content}`).join(' ');
    const haystack = `${template.name} ${t(template.name)} ${info.description} ${files}`.toLocaleLowerCase();
    return (category === 'all' || info.category === category) && terms.every(term => haystack.includes(term));
  });
}
/** Preview fills missing fields without changing the values that will be written. */
export function templatePreview(template: DocumentTemplate, values: Record<string, string> = {}, content = template.content) {
  const defaults: Record<string, string> = { title: template.name, date: localDayKey(new Date()), owner: '待补充', project: '项目名称' };
  const resolved = Object.fromEntries(templateVariables(content).map(key => [key, values[key]?.trim() ? values[key]! : defaults[key] ?? '待补充']));
  return renderTemplate(content, resolved);
}

/** Table JSON as it will be written, with sample dates filled in for previews. */
export const previewTableContent = (content: string, values: Record<string, string> = {}) =>
  renderTemplateTable(content, { date: localDayKey(new Date()), ...Object.fromEntries(Object.entries(values).filter(([, value]) => value.trim())) });

/** Suggest an unused folder for multi-file templates; creation still adds a suffix on races. */
export function templateFolderPath(name: string, paths: readonly string[]) {
  const stem = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/[. ]+$/, '').trim() || '新建文件夹';
  const occupied = new Set(paths.map(pathKey));
  let path = stem;
  for (let index = 2; occupied.has(pathKey(path)); index++) path = `${stem} ${index}`;
  return path;
}

/** Pick an unused suggestion; the adapter still checks collisions atomically on create. */
export function templateDocumentPath(name: string, paths: readonly string[]) {
  const stem = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/[. ]+$/, '').trim() || '新建文档';
  const occupied = new Set(paths.map(pathKey));
  let path = `${stem}.md`;
  for (let index = 2; occupied.has(pathKey(path)); index++) path = `${stem} ${index}.md`;
  return path;
}
