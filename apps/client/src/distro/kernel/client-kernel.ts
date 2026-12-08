// SPDX-License-Identifier: Apache-2.0
import { AGENT_SUITE_ID, createKernel, type RecoveryCopy } from '@tano/kernel';
import type { WorkspaceAdapter } from '@tano/protocol';
import { t } from '@tano/workbench/i18n';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { Pinia } from 'pinia';
import type { WorkbenchKernelBridge } from '@tano/workbench/runtime';
import { useWorkspaceStore } from '@tano/workbench/stores/workspace';
import { factoryAgentChat } from '../agent-chat';
import { factoryAgentSuite } from '../agent-suite';
import { createClientConversation } from '../sandbox-workbench/conversation';
import { createSandboxWorkbench } from '../sandbox-workbench';
import { createApprovalPresenter } from './approval';
import { checkSandboxModule } from './preflight';
import { createKernelRepository } from './repository';
import { createFactoryAgentRestore } from './restore-agent';
import { clientSandboxExecutor } from './sandbox-executor';
import { createKernelHostChrome, createTakeoverBar } from './window-bar';

export function createClientKernel(native: boolean, recoveryCopy: Partial<RecoveryCopy>) {
  const restoreAgent = createFactoryAgentRestore(() => kernel.restoreFactoryAgent(), (message, succeeded) => {
    chrome.onNotice({ kind: succeeded ? 'factory-agent-restored' : 'sandbox-failure', id: AGENT_SUITE_ID, message });
  });
  const chrome = createKernelHostChrome(document, restoreAgent);
  const workbenchContributions = createSandboxWorkbench(document);
  const conversation = createClientConversation(document, async () => {
    const result = await kernel.enableFactorySeed('agent.chat');
    if (!result.ok) throw new Error(result.error);
  }, () => kernel.disableFactorySeed('agent.chat'));
  const kernel = createKernel({
    recoveryCopy,
    sandboxExecutor: conversation.wrapExecutor(workbenchContributions.wrapExecutor(clientSandboxExecutor)),
    factoryAgentSuite, factorySeeds: [factoryAgentChat],
    ...createKernelRepository(),
    approve: createApprovalPresenter(),
    stageCheck: pkg => checkSandboxModule(pkg, pkg.manifest.origin === 'factory' ? 'factory' : 'user'),
    renderTakeover: createTakeoverBar(native ? getCurrentWindow() : undefined, restoreAgent),
    recoveryActions: [{ label: t('恢复出厂对话界面'), async run() {
      if (!window.confirm(t('卸载当前对话视图，保留会话与模块版本历史。'))) return;
      try { await kernel.disableFactorySeed('agent.chat'); window.location.reload(); }
      catch (error) { chrome.onNotice({ kind: 'sandbox-failure', id: 'agent.chat', message: String(error) }); }
    } }],
    onRestoreFactoryAgent: restoreAgent,
    onTakeover: manifest => chrome.onTakeover(Boolean(manifest)),
    onNotice: chrome.onNotice,
  });
  const { inspect, inspectSummary, stage, install, rollback, exitTakeover, harness, rollbackAgentSuite } = kernel;
  const bridge: WorkbenchKernelBridge = { inspect, inspectSummary, stage, install, rollback, exitTakeover, harness, rollbackAgentSuite };
  return {
    kernel, bridge, workbenchContributions, conversation,
    workspaceSource(pinia: Pinia, adapter: WorkspaceAdapter) {
      return {
        adapter,
        workspace: () => useWorkspaceStore(pinia).workspace,
        hasUnsavedChanges(id: string) {
          const doc = useWorkspaceStore(pinia).documents.find(document => document.id === id);
          return Boolean(doc && (doc.content !== doc.base.content || doc.conflict || doc.missing));
        },
      };
    },
    restore(factoryOnly = false) {
      void kernel.restoreAfterBoot(factoryOnly).catch(error => chrome.onNotice({
        kind: 'sandbox-failure', id: 'kernel', message: error instanceof Error ? error.message : String(error),
      }));
    },
  };
}
