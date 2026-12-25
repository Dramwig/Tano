// SPDX-License-Identifier: Apache-2.0
import { watch } from 'vue';
import { Terminal } from 'lucide-vue-next';
import { t } from '@tano.page/workbench/i18n';
import { claimNativeActivation } from '@tano.page/workbench/platform/native-bridge';
import { useWorkbenchStore } from '@tano.page/workbench/protocol-registry';
import type { FactoryContributionDefinition } from '@tano.page/workbench/protocol-registry';
import { createNativeTerminalBackend } from '../client';
import TerminalTabView from '../components/TerminalTabView.vue';
import { useTerminalStore } from '../store';
import {
  isTerminalTab,
  parseTerminalSessionId,
  TERMINAL_SCHEME,
  TERMINAL_VIEW_ID,
  terminalTabId,
} from '../types';

export interface TerminalSessionsCapability {
  list(): ReturnType<ReturnType<typeof useTerminalStore>['listSummaries']>;
  create(options?: { cwd?: string; shell?: string; title?: string }): Promise<{ id: string; tabId: string }>;
  write(id: string, data: string): Promise<void>;
  readOutput(id: string, maxLines?: number): string;
  close(id: string): Promise<void>;
}

export const terminalContribution: FactoryContributionDefinition = {
  id: 'terminal',
  provides: ['terminal.sessions'],
  requires: [{ name: 'workspace.session', optional: true }],
  create: ({ pinia, native, mobile }) => {
    if (!native || mobile) return;
    const terminalStore = useTerminalStore(pinia);
    const openNewTerminal = async () => {
      const store = useWorkbenchStore<{
        readonly workspace: { readonly path?: string; readonly remote?: unknown } | null;
        openResourceTab?: (uri: string) => void;
      }>(pinia);
      const cwd = store.workspace && !store.workspace.remote ? store.workspace.path : undefined;
      const created = await terminalStore.createSession({ cwd });
      store.openResourceTab?.(terminalTabId(created.id));
    };

    return {
      resources: [
        {
          id: TERMINAL_SCHEME,
          scheme: TERMINAL_SCHEME,
          label: t('集成终端'),
          restorable: true,
        },
      ],
      views: [
        {
          id: TERMINAL_VIEW_ID,
          component: TerminalTabView,
          multiInstance: true,
          lifetime: 'open',
          topbar: { hidden: true },
          matches: ({ tabId }) => isTerminalTab(tabId),
          resolveTab: (tabId) => {
            const id = parseTerminalSessionId(tabId);
            const session = id ? terminalStore.sessions[id] : undefined;
            return {
              label: session?.title || t('终端'),
              icon: Terminal,
              scope: 'account',
              detachable: true,
            };
          },
          tab: {
            get label() {
              return t('终端');
            },
            icon: Terminal,
            scope: 'account',
            detachable: true,
          },
        },
      ],
      commands: [
        {
          id: 'terminal.new',
          get label() {
            return t('新建终端');
          },
          get group() {
            return t('工作台');
          },
          keywords: 'terminal shell cli console 终端 命令行 powershell bash zsh',
          icon: Terminal,
          placement: 'new-tab',
          run: openNewTerminal,
        },
      ],
      agentTools: [
        {
          id: 'terminal.list',
          name: 'terminal_list_sessions',
          description: '列出当前打开的集成终端会话及状态。',
          parameters: { type: 'object', properties: {} },
          execute: () => ({ sessions: terminalStore.listSummaries() }),
        },
        {
          id: 'terminal.read',
          name: 'terminal_read_output',
          description: '读取指定集成终端会话最近的纯文本输出。',
          parameters: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '终端会话 ID' },
              maxLines: { type: 'number', description: '最多返回的行数，默认 120' },
            },
            required: ['id'],
          },
          execute: (input) => {
            const id = String(input.id ?? '');
            const maxLines = typeof input.maxLines === 'number' ? input.maxLines : 120;
            return { id, output: terminalStore.readOutput(id, maxLines) };
          },
        },
        {
          id: 'terminal.create',
          name: 'terminal_create_session',
          description: '在桌面端新建一个交互式终端标签页。',
          parameters: {
            type: 'object',
            properties: {
              cwd: { type: 'string', description: '可选工作目录路径' },
              title: { type: 'string', description: '可选标签标题' },
            },
          },
          execute: async (input) => {
            const store = useWorkbenchStore<{
              readonly workspace: { readonly path?: string; readonly remote?: unknown } | null;
              openResourceTab?: (uri: string) => void;
            }>(pinia);
            const fallbackCwd =
              store.workspace && !store.workspace.remote ? store.workspace.path : undefined;
            const created = await terminalStore.createSession({
              cwd: typeof input.cwd === 'string' && input.cwd.trim() ? input.cwd : fallbackCwd,
              title: typeof input.title === 'string' ? input.title : undefined,
            });
            store.openResourceTab?.(terminalTabId(created.id));
            return { id: created.id, tabId: created.tabId, cwd: created.cwd, shell: created.shell };
          },
        },
        {
          id: 'terminal.write',
          name: 'terminal_send_input',
          description: '向指定集成终端会话发送文本或控制序列输入。',
          parameters: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '终端会话 ID' },
              data: { type: 'string', description: '写入终端的字符串（执行命令需包含换行符）' },
            },
            required: ['id', 'data'],
          },
          execute: async (input) => {
            const id = String(input.id ?? '');
            const data = String(input.data ?? '');
            await terminalStore.write(id, data);
            return { ok: true, id };
          },
        },
      ],
    };
  },
  activate: ({ pinia, native, mobile }, moduleCtx) => {
    if (!native || mobile) return;
    const terminalStore = useTerminalStore(pinia);
    const activation = claimNativeActivation('tano.terminal', () => {
      void terminalStore.disposeAll();
      terminalStore.error = t('终端原生授权已失效，请重新启用模块');
      moduleCtx?.reportFailure(new Error(terminalStore.error));
    });
    terminalStore.bind(createNativeTerminalBackend(activation.invoke));
    moduleCtx?.waitUntilReady?.(activation.ready);
    void activation.ready.catch(() => {
      void terminalStore.disposeAll();
      terminalStore.error = t('终端原生授权不可用，请重新启用模块');
    });

    const capability: TerminalSessionsCapability = {
      list: () => terminalStore.listSummaries(),
      create: async (options) => {
        const created = await terminalStore.createSession(options);
        return { id: created.id, tabId: created.tabId };
      },
      write: (id, data) => terminalStore.write(id, data),
      readOutput: (id, maxLines) => terminalStore.readOutput(id, maxLines),
      close: (id) => terminalStore.closeSession(id),
    };
    moduleCtx?.provide('terminal.sessions', capability);

    // Clean up underlying PTY processes when their tabs are closed by the user.
    const workbenchStore = useWorkbenchStore<{ readonly tabs?: readonly { id: string }[] }>(pinia);
    let knownOpenTerminalIds = new Set<string>();
    const stopWatch = watch(
      () =>
        (workbenchStore.tabs ?? [])
          .map((tab) => parseTerminalSessionId(tab.id))
          .filter((id): id is string => !!id),
      (currentIds) => {
        const currentSet = new Set(currentIds);
        for (const previousId of knownOpenTerminalIds) {
          if (!currentSet.has(previousId) && terminalStore.sessions[previousId]) {
            void terminalStore.closeSession(previousId);
          }
        }
        knownOpenTerminalIds = currentSet;
      },
      { immediate: true },
    );

    return async () => {
      stopWatch();
      await terminalStore.disposeAll();
      terminalStore.$dispose();
      await activation.release();
    };
  },
};
