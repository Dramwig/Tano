import { isDataTableFilePath, isTemplatePath, newShortId, parentPath, pathKey, templateDirectory, validatePath } from '@tano.page/protocol';
import type { FileSnapshot, Workspace, WorkspaceAdapter } from '@tano.page/protocol';
import { headings, mergeMarkdown } from '@tano.page/markdown';
import { Document, isMap, parseDocument, visit } from 'yaml';

/**
 * - page: one Markdown document.
 * - pages: a page with nested sub-pages (folder whose home page is `README.md`).
 * - folder: a directory structure; the entry file is opened after creation.
 */
export type TemplateShape = 'page' | 'pages' | 'folder';
/** Paths are relative to the template root. `README.md` is mapped to the workspace's folder home name. */
export interface TemplateFile { path: string; content: string }
export interface DocumentTemplate {
  id: string; name: string;
  /** Entry page; for multi-file templates this is also the first preview and the search body. */
  content: string;
  path?: string; snapshot?: FileSnapshot;
  shape?: TemplateShape;
  /** All files of a multi-file template, including the entry page. */
  files?: TemplateFile[];
  /** Path of the entry page inside `files`. */
  entry?: string;
}
export { builtinTemplates } from './builtin-templates';

export const templateShape = (template: DocumentTemplate): TemplateShape =>
  template.files?.length ? template.shape ?? 'folder' : 'page';
export function templateFiles(template: DocumentTemplate): TemplateFile[] {
  return template.files?.length ? template.files : [{ path: '', content: template.content }];
}
export const isTemplatePage = (file: TemplateFile) => !file.path || /\.md$/i.test(file.path);
/** Variables used anywhere in the template, so one form fills every page. */
export function allTemplateVariables(template: DocumentTemplate) {
  return [...new Set(templateFiles(template).filter(isTemplatePage).flatMap(file => templateVariables(file.content)))];
}
const homeTemplateName = 'README.md';
function mapHome(path: string, home: string) {
  const parts = path.split('/');
  if (home && parts.at(-1) === homeTemplateName) parts[parts.length - 1] = home;
  return parts.join('/');
}
/**
 * Render every file of a multi-file template. Folder home pages follow the workspace setting and
 * relative links are rewritten to match. Table identities are assigned when written.
 */
export function materializeTemplate(template: DocumentTemplate, values: Record<string, string>, folderHome = homeTemplateName) {
  const home = folderHome || homeTemplateName;
  return templateFiles(template).map(file => {
    const path = mapHome(file.path, home);
    if (!isTemplatePage(file)) return { path, content: renderTemplateTable(file.content, values) };
    const rendered = renderTemplate(file.content, values);
    // Built-in templates link home pages as `](README.md)` or `](dir/README.md#x)`; keep other links readable as authored.
    return { path, content: home === homeTemplateName ? rendered
      : rendered.replace(/\]\(((?:[^()\s]*\/)?)README\.md((?:#[^()\s]*)?)\)/g, (_, dir: string, hash: string) => `](${dir}${home}${hash})`) };
  });
}
/** Fill `{{field}}` placeholders inside a table template's JSON strings (e.g. sample dates). */
export function renderTemplateTable(content: string, values: Record<string, string>) {
  return content.replace(/\{\{([a-zA-Z][a-zA-Z0-9_]{0,39})\}\}/g, (match, key: string) =>
    values[key] === undefined ? match : JSON.stringify(values[key]).slice(1, -1));
}
export const templateEntryPath = (template: DocumentTemplate, folderHome = homeTemplateName) =>
  mapHome(template.entry ?? templateFiles(template)[0]!.path, folderHome || homeTemplateName);

export interface TemplateReceipt { folder: string; paths: string[]; entry: string }
/**
 * Create a multi-file template below a new, unoccupied folder. Never overwrites existing entries;
 * a numeric suffix is added to the folder name instead.
 */
export async function writeTemplateFiles(
  adapter: WorkspaceAdapter, folderPath: string, files: TemplateFile[], entry: string, expectedWorkspaceId: string,
): Promise<TemplateReceipt> {
  const requested = folderPath.trim().replace(/^\/+|\/+$/g, '');
  if (!requested || validatePath(requested)) throw new Error('请输入有效的文件夹路径');
  const workspace = await adapter.refresh();
  if (workspace.id !== expectedWorkspaceId) throw new Error('工作区已切换，请重新选择模板');
  if (workspace.readOnly) throw new Error('你在此工作区只有阅读权限');
  const occupied = new Set(workspace.files.map(file => pathKey(file.path)));
  let folder = requested;
  for (let index = 2; occupied.has(pathKey(folder)); index++) folder = `${requested} ${index}`;
  const paths = files.map(file => `${folder}/${file.path}`);
  if (paths.some(path => validatePath(path))) throw new Error('模板路径无效，请缩短文件夹名称');
  const ids = new Set(workspace.files.map(file => file.id));
  const virtualFolders = adapter.mode === 'web';
  const directories = new Set<string>();
  async function ensureFolder(path: string) {
    if (virtualFolders || !path) return;
    const parts = path.split('/');
    for (let index = 1; index <= parts.length; index++) {
      const directory = parts.slice(0, index).join('/');
      if (directories.has(directory)) continue;
      if (!workspace.files.some(file => file.kind === 'directory' && pathKey(file.path) === pathKey(directory)))
        await adapter.createFolder(directory);
      directories.add(directory);
    }
  }
  await ensureFolder(folder);
  const written: string[] = [];
  for (const [index, file] of files.entries()) {
    const path = paths[index]!;
    let content = file.content;
    if (isDataTableFilePath(path)) {
      const id = adapter.reserveObjectId ? await adapter.reserveObjectId([...ids]) : newShortId(ids);
      ids.add(id);
      content = JSON.stringify({ ...JSON.parse(content), id, name: path.split('/').at(-1)!.replace(/\.table\.json$/i, '') }, null, 2) + '\n';
    }
    await ensureFolder(parentPath(path));
    await adapter.create(path, content);
    written.push(path);
  }
  return { folder, paths: written, entry: `${folder}/${entry}` };
}
function header(content: string) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
  if (!match) return { document: new Document(), body: content };
  const document = parseDocument(match[1]!);
  if (document.errors.length || !isMap(document.contents)) throw new Error('模板 YAML 属性无效，原文件已保留');
  return { document, body: content.slice(match[0].length) };
}
export function nameTemplate(content: string, name: string) {
  if (!name.trim() || name.trim().length > 100 || /[\u0000-\u001f]/.test(name)) throw new Error('请填写有效的模板名称');
  const parsed = header(content);
  parsed.document.set('tanoTemplate', { version: 1, name: name.trim() });
  return `---\n${parsed.document.toString()}---\n${parsed.body}`;
}
function templateBody(content: string) {
  const parsed = header(content);
  if (!parsed.document.has('tanoTemplate')) return content;
  parsed.document.delete('tanoTemplate');
  return isMap(parsed.document.contents) && parsed.document.contents.items.length
    ? `---\n${parsed.document.toString()}---\n${parsed.body}` : parsed.body;
}
function templateName(content: string) {
  const metadata = header(content).document.get('tanoTemplate') as unknown;
  if (metadata !== undefined) {
    const value = isMap(metadata) ? metadata.toJSON() : metadata;
    if (!value || typeof value !== 'object' || value.version !== 1 || typeof value.name !== 'string' || !value.name.trim() || value.name.length > 100)
      throw new Error('模板名称属性无效');
    return value.name;
  }
  return headings(content)[0]?.text;
}
export function templateVariables(content: string): string[] {
  return [...new Set([...templateBody(content).matchAll(/\{\{([a-zA-Z][a-zA-Z0-9_]{0,39})\}\}/g)].map(match => match[1]!))];
}
export function renderTemplate(content: string, values: Record<string, string>): string {
  const missing = templateVariables(content).filter(key => !values[key]?.trim());
  if (missing.length) throw new Error(`请填写模板字段：${missing.join('、')}`);
  const replace = (text: string) => text.replace(/\{\{([a-zA-Z][a-zA-Z0-9_]{0,39})\}\}/g, (_, key: string) => values[key]!);
  const body = templateBody(content), parsed = header(body);
  if (!parsed.document.contents) return replace(body);
  visit(parsed.document, { Scalar(_key, node) { if (typeof node.value === 'string') node.value = replace(node.value); } });
  return `---\n${parsed.document.toString()}---\n${replace(parsed.body)}`;
}
export async function loadTemplates(adapter: WorkspaceAdapter, workspace: Workspace) {
  const templates: DocumentTemplate[] = [], errors: string[] = [];
  for (const file of workspace.files.filter(file => file.kind === 'file' && isTemplatePath(file.path))) {
    try {
      const snapshot = await adapter.read(file.path);
      templates.push({ id: file.id, path: file.path, snapshot, content: snapshot.content,
        name: templateName(snapshot.content) ?? file.path.split('/').at(-1)! });
    } catch (error) { errors.push(`${file.path}：${String(error)}`); }
  }
  return { templates, errors };
}
export async function saveTemplate(adapter: WorkspaceAdapter, content: string, base?: DocumentTemplate, occupied = new Set<string>()) {
  if (!content.trim() || content.length > 100_000) throw new Error('模板正文不能为空或超过 100 KB');
  if (!base?.path || !base.snapshot) {
    const path = `${templateDirectory}/${newShortId(occupied)}.md`;
    await adapter.create(path, content); return path;
  }
  const current = await adapter.read(base.path);
  const merged = mergeMarkdown(base.snapshot.content, content, current.content);
  if (!merged.clean) throw new Error('模板已被外部修改，当前草稿已保留，请重新读取或另存模板');
  const result = await adapter.write(base.path, merged.content, current.hash);
  if (result.status !== 'saved') throw new Error('模板保存期间再次变化，当前草稿已保留');
  return base.path;
}
