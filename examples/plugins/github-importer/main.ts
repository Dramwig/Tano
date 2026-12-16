import { importSource, issuePreview, validateTarget } from './model';
import type { PluginViewNode, TanoPluginApi } from '@tano.page/workbench/plugin-sdk';

export default async function activate(tano: TanoPluginApi) {
  let repository = '', number = '', status = '浏览器演示请在工作区导入向导中选择 GitHub 议题文件。桌面或在线工作区请先在插件中心为 api.github.com 配置服务连接，允许 GET 和 /repos/ 路径。';
  let preview: { title: string; content: string; path: string } | undefined;
  let busy = false;
  async function render() {
    const children: PluginViewNode[] = [
      { type: 'heading', text: 'GitHub 议题导入' },
      { type: 'text', text: status },
      { type: 'input', key: 'repository', label: '仓库（owner/repository）', value: repository },
      { type: 'input', key: 'number', label: '议题编号', value: number },
    ];
    if (!busy) children.push({ type: 'button', label: '读取并预览', action: 'preview' });
    if (preview) {
      children.push({ type: 'heading', text: preview.title }, { type: 'text', text: `将创建：${preview.path}` },
        { type: 'code', text: preview.content.slice(0, 5000) + (preview.content.length > 5000 ? '\n…预览已截断，保存时保留完整正文。' : '') });
      if (!busy) children.push({ type: 'button', label: '确认创建 Markdown', action: 'import' });
    }
    await tano.views.render('import', { type: 'stack', children });
  }
  async function handle({ action, values }: { action: string; values: Record<string, string> }) {
    if (busy) return;
    busy = true;
    try {
      if (action === 'preview') {
        preview = undefined;
        repository = (values.repository ?? '').trim(); number = (values.number ?? '').trim();
        validateTarget(repository, number);
        status = '正在读取议题…'; await render();
        const response = await tano.connections.request('https://api.github.com', { path: `/repos/${repository}/issues/${number}` });
        if (response.status !== 200) throw new Error(`GitHub 返回 HTTP ${response.status}，请检查连接权限、仓库和议题编号`);
        preview = issuePreview(repository, number, JSON.parse(response.body));
        status = '请核对预览，再确认创建文档。已有同名文档会保留。';
      } else if (action === 'import' && preview) {
        if ((values.repository ?? repository).trim() !== repository || (values.number ?? number).trim() !== number) {
          preview = undefined;
          throw new Error('仓库或编号已变化，请重新预览');
        }
        status = '正在创建文档…'; await render();
        const document = await tano.documents.create(preview.path, preview.content);
        status = `已创建 ${document.path}`; preview = undefined;
        await tano.documents.open(document.id);
      } else throw new Error('请先读取并预览议题');
    } catch (error) { status = error instanceof Error ? error.message : '操作失败，请检查服务连接'; }
    finally { busy = false; await render(); }
  }
  const off = tano.views.onAction('import', handle);
  tano.lifecycle.onDeactivate(() => { off(); preview = undefined; });
  await tano.services.register('import.source', input => importSource(tano, input));
  await tano.assistant.registerContextProvider('issue', () => preview ? preview.title + ' → ' + preview.path : '尚未预览议题');
  await tano.assistant.registerTool('preview_issue', async args => {
    if (busy || typeof args.repository !== 'string' || typeof args.number !== 'string') throw new Error('请检查参数或稍后再试');
    await handle({ action: 'preview', values: { repository: args.repository, number: args.number } });
    await tano.views.open('import');
    if (!preview) throw new Error(status);
    return { title: preview.title, path: preview.path };
  });
  await tano.commands.register('open', () => tano.views.open('import'));
  await render();
}
