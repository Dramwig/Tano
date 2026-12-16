import type { PluginAutomationExecution, TanoAutomationApi } from '@tano.page/workbench/plugin-sdk';
import { generateReport } from './model';

export default async function run(tano: TanoAutomationApi, execution: PluginAutomationExecution) {
  if (execution.automationId !== 'daily' || !/^[a-zA-Z0-9_-]+$/.test(execution.runId)) throw new Error('未知日报入口或运行 ID');
  const { folder, markdown, tasks, truncated } = await generateReport(tano, execution.scheduledAt);
  const path = `${folder}/${execution.scheduledAt.slice(0, 10)}-${execution.runId}.md`;
  const created = await tano.documents.create(path, markdown, { createParents: true });
  return { ...created, tasks, truncated };
}
