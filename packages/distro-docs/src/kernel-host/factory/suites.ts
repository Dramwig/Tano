// SPDX-License-Identifier: Apache-2.0
import type { DistroSuite } from '@tano.page/protocol/distro';
import { isFeatureEnabled } from '@tano.page/workbench/features';
import type { DistroManifest } from '@tano.page/workbench/kernel-host/factory/distro-manifest-schema';
import { composeDistro } from '@tano.page/workbench/kernel-host/factory/distro-overlay';

/** A product decision. Factory copies of the model and the harness are separately protected. */
export const documentBaseModules = ['tano.plugins', 'tano.updates'] as const;

export function composeDocumentSuites(product: DistroManifest): DistroManifest {
  const installed = new Set(product.modules.map(entry => entry.id));
  const suites: DistroSuite[] = [
    {
      id: 'tano.suite.writing', name: '写作', description: '编辑 Markdown，预览附件并排版导出。',
      modules: ['tano.workspace', 'tano.editor.markdown', 'tano.attachments', 'tano.editor.chinese-input',
        'tano.suggestions', 'typeset', 'word-preview', 'presentation-preview'],
    },
    {
      id: 'tano.suite.knowledge', name: '知识库', description: '组织笔记、对象、资料与数据表。',
      modules: ['tano.workspace', 'tano.editor.markdown', 'tano.attachments', 'tano.folder-home', 'tano.objects',
        'tano.graph', 'tano.templates', 'tano.data-tables', 'tano.import', 'import-source-markdown',
        'import-source-evernote', 'import-source-documents', 'import-source-accounts', 'import-source-siyuan',
        'periodic-notes', 'zotero-citations', 'charts', 'mind-map', 'excalidraw'],
    },
    {
      id: 'tano.suite.personal', name: '个人事务', description: '用日历、看板和日报安排任务，桌面端可收发邮件。',
      modules: ['tano.plans', 'kanban', 'task-insights'],
      platformModules: { desktop: ['tano.mail', 'tano.mail-rules', 'daily-report'], web: ['daily-report'] },
    },
    {
      id: 'tano.suite.agent', name: 'Agent 工作台', description: '打开同页助手与可替换的对话视图。',
      modules: ['tano.assistant', ...['tano.session', 'tano.agent-harness', 'tano.models-extensions'].filter(id => installed.has(id))],
      platformModules: { desktop: ['agent.chat', ...(installed.has('tano.agent-gateway') ? ['tano.agent-gateway'] : [])],
        web: ['agent.chat'] },
    },
    {
      id: 'tano.suite.developer', name: '开发者', description: '浏览文件，桌面端支持 SSH、Git 和 AUTP 检查器。',
      modules: ['tano.workspace', ...(isFeatureEnabled('executionService') ? ['tano.execution'] : [])],
      platformModules: { desktop: ['tano.ssh', 'tano.git', 'tano.ui-tree-inspector', 'github-importer'], web: ['github-importer'] },
    },
  ];
  if (isFeatureEnabled('modelGateway') && installed.has('tano.model-gateway')) {
    suites.push({
      id: 'tano.suite.model-gateway', name: '模型网关', description: '管理独立的本机推理端口和客户端连接。',
      platforms: ['desktop'], modules: ['tano.model-gateway', 'tano.model-gateway-panel'],
    });
  }
  return composeDistro(product, [{
    overlayVersion: 1, layer: 'product', id: product.id, extends: product.id,
    suites: suites.map(entry => ({ op: 'add', entry })),
    seedModules: ['tano.models'].filter(id => installed.has(id)),
    operations: product.modules.map(entry => ({
      op: 'set', id: entry.id,
      patch: {
        enabledByDefault: entry.id === 'tano.models' || documentBaseModules.some(id => entry.id === id),
        ...(entry.id === 'tano.mail' && { activationHints: { schemes: ['mail'], extensions: ['.eml'], commands: ['workbench.mail'] } }),
        ...(entry.id === 'tano.data-tables' && { activationHints: { extensions: ['.table.json'] } }),
      },
    })),
  }]).manifest;
}
