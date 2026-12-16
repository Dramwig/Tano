import type { TanoPluginApi } from '@tano.page/workbench/plugin-sdk';
import { formatReport, generateReport } from './model';

export default async function activate(tano: TanoPluginApi) {
  const generate = async () => {
    const { markdown } = await generateReport(tano, new Date().toISOString());
    return { markdown };
  };
  const hint = '只读预览。后台定时保存仅限在线工作区，由所有者另行授权。本地桌面和浏览器演示不运行后台任务。';
  let busy = false;
  async function refresh() {
    if (busy) return;
    busy = true;
    try {
      await tano.views.render('report', { type: 'text', text: '正在生成日报…' });
      const { markdown } = await generate();
      await tano.views.render('report', { type: 'stack', children: [
        { type: 'text', text: hint }, { type: 'button', label: '刷新日报预览', action: 'refresh' },
        { type: 'code', text: markdown },
      ] });
    } catch (error) {
      await tano.views.render('report', { type: 'stack', children: [
        { type: 'text', text: hint }, { type: 'text', text: error instanceof Error ? error.message : '读取失败' },
        { type: 'button', label: '刷新日报预览', action: 'refresh' },
      ] });
    } finally { busy = false; }
  }
  await tano.services.register('format', formatReport);
  await tano.assistant.registerTool('generate_report', generate);
  await tano.assistant.registerContextProvider('daily', async () => (await generate()).markdown);
  const off = tano.views.onAction('report', ({ action }) => { if (action === 'refresh') return refresh(); });
  tano.lifecycle.onDeactivate(off);
  await tano.commands.register('open', async () => { await refresh(); await tano.views.open('report'); });
  await refresh();
}
