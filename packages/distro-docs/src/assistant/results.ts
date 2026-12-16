export {
  assistantAnswerText,
  assistantDisplayParts,
  assistantHistory,
  assistantMessageParts,
  type AssistantDisplayPart,
} from '@tano.page/protocol/assistant-history';
import { t, uiLocale } from '@tano.page/workbench/i18n/i18n';
import { kernelToolLabel } from '../kernel/assistant-tools';
import { resolveAssistantExtension, useWorkbenchRuntime } from '@tano.page/workbench/runtime';
import { resolveTrustedAssistantTools } from '@tano.page/workbench/shell/contributions/assistant-tools';
import { assistantCopy } from './language';

export function assistantToolLabel(name: string) {
  const copy = assistantCopy(uiLocale.value);
  const toolLabels: Record<string, string> = copy.tools;
  if (Object.prototype.hasOwnProperty.call(toolLabels, name)) return toolLabels[name];
  if (name === 'inspect_plugins') return t('查看已启用插件');
  if (name === 'inspect_plugin_logs') return t('查看插件运行日志');
  if (name === 'open_plugin_view') return t('打开插件视图');
  if (name === 'load_tools') return t('按需加载工具能力');
  if (name === 'read_skill') return t('读取技能说明');
  if (name === 'find') return t('检索工作区文件');
  if (name === 'grep') return t('搜索文件内容');
  if (name === 'read') return t('读取文件');
  if (name === 'edit') return t('局部修改文件');
  if (name === 'write') return t('写入文件');
  if (name === 'shell') return t('执行终端命令');
  if (name === 'web_fetch') return t('抓取网页内容');
  if (name === 'memory_recall') return t('检索长期记忆');
  if (name === 'memory_store') return t('写入长期记忆');
  if (name === 'memory_trace') return t('回溯记忆证据链');
  if (name === 'memory_forget') return t('移除长期记忆');
  if (name === 'ui_inspect') return t('读取工作台语义树');
  if (name === 'ui_query') return t('检索工作台界面节点');
  if (name === 'ui_act') return t('执行工作台界面操作');
  if (name === 'settings_search') return t('搜索工作台设置');
  if (name === 'settings_set') return t('修改工作台设置');
  if (name === 'ui_capture') return t('截取工作台节点视觉快照');
  if (name === 'goal_complete') return t('目标完成核验');
  const kernelLabel = kernelToolLabel(name);
  if (kernelLabel) return t(kernelLabel);
  if (name.startsWith('mcp__')) return t('调用外部 MCP 工具');
  try {
    const trustedLabel = resolveTrustedAssistantTools()?.resolveToolLabel(name);
    if (trustedLabel) return t(trustedLabel);
    const customLabel = resolveAssistantExtension(useWorkbenchRuntime())?.toolLabel?.(name);
    if (customLabel) return customLabel;
  } catch {
    /* outside Pinia runtime */
  }
  return name;
}
