import type { PluginJson, TanoPluginApi } from '@tano.page/workbench/plugin-sdk';

export function validateTarget(repository: string, number: string) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_.-]{1,100}$/.test(repository)
    || /^\.{1,2}$/.test(repository.split('/')[1]!) || !/^[1-9][0-9]{0,8}$/.test(number)) {
    throw new Error('请输入有效仓库名称和正整数议题编号');
  }
}

export function issuePreview(repository: string, number: string, issue: unknown) {
  validateTarget(repository, number);
  if (!issue || typeof issue !== 'object' || 'pull_request' in issue
    || !('number' in issue) || issue.number !== Number(number)
    || !('title' in issue) || typeof issue.title !== 'string' || !issue.title.trim() || issue.title.length > 1000
    || !('body' in issue) || !(issue.body === null || typeof issue.body === 'string' && issue.body.length <= 100000)) {
    throw new Error('议题内容无效或超过导入限制');
  }
  const title = issue.title.replace(/[\r\n]/g, ' ');
  const url = `https://github.com/${repository}/issues/${number}`;
  return { title, path: `GitHub-${repository.replace('/', '-')}-${number}.md`, content: `# ${title}\n\n来源：${url}\n\n${issue.body ?? ''}\n` };
}

const source = { id: 'github-issue', label: 'GitHub 议题文件', category: 'extension',
  detail: '单个议题 · .github-issue.json', inputs: { extensions: ['.github-issue.json'] } };
const limit = 24 * 1024;
const record = (value: PluginJson): value is Record<string, PluginJson> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

// The source service never borrows a user's connection or writes to the workspace.
export async function importSource(tano: Pick<TanoPluginApi, 'services'>, request: PluginJson): Promise<PluginJson> {
  if (!record(request)) throw new Error('导入请求无效');
  if (request.action === 'describe') return { sources: [source] };
  const input = request.input;
  if (request.action !== 'convert' || request.sourceId !== source.id || !record(input)
    || !Array.isArray(input.files) || input.files.length !== 1 || !record(input.files[0])) {
    throw new Error('请选择一个 GitHub 议题文件');
  }
  const file = input.files[0];
  if (typeof file.path !== 'string' || !file.path.toLowerCase().endsWith('.github-issue.json')) throw new Error('文件扩展名无效');
  let text = file.inlineText;
  if (typeof text !== 'string') {
    if (typeof input.sessionId !== 'string' || !input.sessionId || typeof file.handle !== 'string') throw new Error('缺少导入文件');
    const chunk = await tano.services.call<{ data: string; eof: boolean }>('import', 'pipeline', {
      action: 'blob.read', sessionId: input.sessionId, handle: file.handle, offset: 0, length: limit, encoding: 'utf8',
    });
    if (!chunk.eof) throw new Error('议题文件不能超过 24 KiB');
    text = chunk.data;
  }
  if (new TextEncoder().encode(text).length > limit) throw new Error('议题文件不能超过 24 KiB');
  const issue = JSON.parse(text);
  const target = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)$/.exec(issue?.html_url);
  if (!target) throw new Error('请提供含 html_url 的 GitHub 议题响应');
  const { path, content } = issuePreview(target[1]!, target[2]!, issue);
  return { documents: [{ path, sourcePath: file.path, markdown: content }], attachments: [], warnings: [] };
}
