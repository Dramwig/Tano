// SPDX-License-Identifier: Apache-2.0
import { AGENT_SUITE_ID, createKernel, type ModuleApproval, type ModuleContext, type RecoveryCopy, type SandboxExecutor, type SandboxedModulePackage } from '@tano.page/kernel';
import type { WindowControls } from '@tano.page/kernel/dom';
import type { Workspace, WorkspaceAdapter } from '@tano.page/protocol';
import { t } from '../../i18n/i18n';
import type { Pinia } from 'pinia';
import type { WorkbenchKernelBridge } from '../../runtime';
import type { OpenDocument } from '../../shell/contracts/workbench-session';
import { useWorkbenchStore } from '../../shell/contracts/workbench-store';
import { factoryAgentSuite } from '../agent-suite';
import { createSandboxWorkbench } from '../sandbox-workbench';

export interface ClientConversationHost {
  wrapExecutor(executor: SandboxExecutor): SandboxExecutor;
  provide(ctx: ModuleContext, pinia: Pinia): void;
  dispose?(): void;
}

export type ClientConversationFactory = (
  doc: Document,
  enable: () => Promise<void>,
  restore: () => Promise<void>,
) => ClientConversationHost;

let defaultConversationFactory: ClientConversationFactory | undefined;

export function registerDefaultConversationFactory(factory: ClientConversationFactory): void {
  defaultConversationFactory = factory;
}

function createNoopConversation(): ClientConversationHost {
  return {
    wrapExecutor: (executor) => executor,
    provide: () => {},
    dispose: () => {},
  };
}
import { createApprovalPresenter } from './approval';
import { checkSandboxModule } from './preflight';
import { createKernelRepository } from './repository';
import { createFactoryAgentRestore } from './restore-agent';
import { clientSandboxExecutor } from './sandbox-executor';
import { createKernelHostChrome, createTakeoverBar } from './window-bar';
import { presentTrustedDecision } from '../trust-surface/decision-dialog';

export function createClientKernel(
  native: boolean,
  recoveryCopy: Partial<RecoveryCopy>,
  desktopWindow?: WindowControls,
  factorySeeds: readonly SandboxedModulePackage[] = [],
  mayRestore?: (id: string) => boolean,
) {
  const restoreAgent = createFactoryAgentRestore(() => kernel.restoreFactoryAgent(), (message, succeeded) => {
    chrome.onNotice({ kind: succeeded ? 'factory-agent-restored' : 'sandbox-failure', id: AGENT_SUITE_ID, message });
  });
  const chrome = createKernelHostChrome(document, restoreAgent);
  const workbenchContributions = createSandboxWorkbench(document);
  const conversation = (defaultConversationFactory ?? createNoopConversation)(document, async () => {
    const result = await kernel.enableFactorySeed('agent.chat');
    if (!result.ok) throw new Error(result.error);
  }, () => kernel.disableFactorySeed('agent.chat'));
  let workspaceApprovalGate: ((request: ModuleApproval) => boolean) | undefined;
  const presentApproval = createApprovalPresenter();
  const repository = createKernelRepository();
  if (mayRestore) {
    const storedIds = repository.moduleStore.ids;
    repository.moduleStore.ids = () => storedIds().filter(mayRestore);
  }
  const kernel = createKernel({
    recoveryCopy,
    protectedModuleIds: ['tano.workbench'],
    sandboxExecutor: conversation.wrapExecutor(workbenchContributions.wrapExecutor(clientSandboxExecutor)),
    factoryAgentSuite, factorySeeds,
    ...repository,
    approve: async (request, signal) => {
      if (request.operation !== 'reapprove' && workspaceApprovalGate?.(request)) return true;
      return presentApproval(request, signal);
    },
    stageCheck: pkg => checkSandboxModule(pkg, pkg.manifest.origin),
    renderTakeover: createTakeoverBar(native ? desktopWindow : undefined, restoreAgent),
    recoveryActions: [{ label: t('恢复出厂对话界面'), async run() {
      const confirmed = await presentTrustedDecision(document, {
        title: t('恢复出厂对话界面'),
        summary: t('卸载当前对话视图，保留会话与模块版本历史。'),
        rejectLabel: t('取消'),
        approveLabel: t('确认恢复'),
        kind: 'factory-restore',
        chromeTag: 'restore-chat',
      });
      if (!confirmed) return;
      try { await kernel.disableFactorySeed('agent.chat'); window.location.reload(); }
      catch (error) { chrome.onNotice({ kind: 'sandbox-failure', id: 'agent.chat', message: String(error) }); }
    } }],
    onRestoreFactoryAgent: restoreAgent,
    onTakeover: manifest => chrome.onTakeover(Boolean(manifest)),
    onNotice: chrome.onNotice,
  });
  const {
    inspect,
    inspectSummary,
    stage,
    install,
    rollback,
    reapprove,
    exitTakeover,
    harness,
    rollbackAgentSuite,
    enableFactorySeed,
    disableFactorySeed,
  } = kernel;
  const bridge: WorkbenchKernelBridge = {
    inspect,
    inspectSummary,
    stage,
    install,
    rollback,
    reapprove,
    async unload(id: string) {
      await kernel.unload(id, { reason: 'disable' });
      if (repository.moduleStore.ids().includes(id)) {
        repository.moduleStore.save(id, repository.moduleStore.history(id), 'disabled');
      }
    },
    exitTakeover,
    harness,
    rollbackAgentSuite,
    enableFactorySeed,
    disableFactorySeed,
  };
  return {
    kernel, bridge, workbenchContributions, conversation, chrome,
    setWorkspaceApprovalGate(gate: ((request: ModuleApproval) => boolean) | undefined) {
      workspaceApprovalGate = gate;
    },
    workspaceSource(pinia: Pinia, adapter: WorkspaceAdapter) {
      return {
        adapter,
        workspace: () => useWorkbenchStore<{ workspace: Workspace | null }>(pinia).workspace,
        hasUnsavedChanges(id: string) {
          const doc = useWorkbenchStore<{ documents: readonly OpenDocument[] }>(pinia).documents.find(
            document => document.id === id,
          );
          return Boolean(doc && (doc.content !== doc.base.content || doc.conflict || doc.missing));
        },
      };
    },
    selectedReplacement(id: string) {
      if (repository.moduleStore.selectsFactory?.(id) || repository.moduleStore.isDisabled?.(id)) return;
      return repository.moduleStore.history(id)[0];
    },
    hasPersistedModuleState(id: string): boolean {
      return Boolean(
        repository.moduleStore.isDisabled?.(id) ||
          repository.moduleStore.selectsFactory?.(id) ||
          repository.moduleStore.history(id).length > 0,
      );
    },
    isFactorySeedDisabled(id: string): boolean {
      return Boolean(repository.moduleStore.isDisabled?.(id));
    },
    restore(factoryOnly = false, onRestored?: () => void | Promise<void>) {
      void kernel
        .restoreAfterBoot(factoryOnly)
        .then(() => onRestored?.())
        .catch(error => chrome.onNotice({
          kind: 'sandbox-failure', id: 'kernel', message: error instanceof Error ? error.message : String(error),
        }));
    },
  };
}
