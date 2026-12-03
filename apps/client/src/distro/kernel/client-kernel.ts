// SPDX-License-Identifier: MIT
import { createKernel, type RecoveryCopy } from '@tano/kernel';
import type { WorkspaceAdapter } from '@tano/protocol';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { Pinia } from 'pinia';
import type { WorkbenchKernelBridge } from '@tano/workbench/runtime';
import { useWorkspaceStore } from '@tano/workbench/stores/workspace';
import { createApprovalPresenter } from './approval';
import { checkSandboxModule } from './preflight';
import { createKernelRepository } from './repository';
import { clientSandboxExecutor } from './sandbox-executor';
import { createKernelHostChrome, createTakeoverBar } from './window-bar';

export function createClientKernel(native: boolean, recoveryCopy: Partial<RecoveryCopy>) {
  const chrome = createKernelHostChrome();
  const kernel = createKernel({
    recoveryCopy,
    sandboxExecutor: clientSandboxExecutor,
    ...createKernelRepository(),
    approve: createApprovalPresenter(),
    stageCheck: checkSandboxModule,
    renderTakeover: createTakeoverBar(native ? getCurrentWindow() : undefined),
    onTakeover: manifest => chrome.onTakeover(Boolean(manifest)),
    onNotice: chrome.onNotice,
  });
  const { inspect, stage, install, rollback, exitTakeover } = kernel;
  const bridge: WorkbenchKernelBridge = { inspect, stage, install, rollback, exitTakeover };
  return {
    kernel, bridge,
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
