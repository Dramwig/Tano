// SPDX-License-Identifier: Apache-2.0
import { watch } from 'vue';
import { Globe } from 'lucide-vue-next';
import { t } from '@tano.page/workbench/i18n';
import { claimNativeActivation } from '@tano.page/workbench/platform/native-bridge';
import { useWorkbenchStore } from '@tano.page/workbench/protocol-registry';
import type { FactoryContributionDefinition } from '@tano.page/workbench/protocol-registry';
import { createNativeBrowserBackend } from '../client';
import BrowserTabView from '../components/BrowserTabView.vue';
import { useBrowserStore } from '../store';
import {
  BROWSER_SCHEME,
  BROWSER_VIEW_ID,
  browserTabId,
  isBrowserBlankUrl,
  isBrowserTab,
  parseBrowserSessionId,
  resolveBrowserTabFavicon,
} from '../types';

export interface BrowserTabsCapability {
  list(): ReturnType<ReturnType<typeof useBrowserStore>['listSummaries']>;
  open(url?: string, title?: string): { id: string; tabId: string; url: string };
  navigate(id: string, url: string): Promise<{ id: string; url: string; title: string }>;
  close(id: string): Promise<void>;
}

export const browserContribution: FactoryContributionDefinition = {
  id: 'browser',
  provides: ['browser.tabs'],
  create: ({ pinia, native, mobile }) => {
    if (!native || mobile) return;
    const browserStore = useBrowserStore(pinia);
    const openNewBrowserTab = (url?: string, title?: string) => {
      const store = useWorkbenchStore<{ openResourceTab?: (uri: string) => void }>(pinia);
      const created = browserStore.prepareSession({ url, title });
      store.openResourceTab?.(browserTabId(created.id));
      return created;
    };

    return {
      resources: [
        {
          id: BROWSER_SCHEME,
          scheme: BROWSER_SCHEME,
          label: t('内置浏览器'),
          restorable: true,
        },
      ],
      views: [
        {
          id: BROWSER_VIEW_ID,
          component: BrowserTabView,
          multiInstance: true,
          lifetime: 'open',
          matches: ({ tabId }) => isBrowserTab(tabId),
          async refresh({ tabId }) {
            const id = parseBrowserSessionId(tabId);
            const session = id ? browserStore.sessions[id] : undefined;
            if (id && session?.mounted && !isBrowserBlankUrl(session.url)) {
              await browserStore.reload(id);
              return 'handled';
            }
          },
          resolveTab: (tabId) => {
            const id = parseBrowserSessionId(tabId);
            const session = id ? browserStore.sessions[id] : undefined;
            return {
              label: session?.title || t('网页'),
              icon: Globe,
              iconUrl: resolveBrowserTabFavicon(session),
              scope: 'account',
              detachable: false,
              detachBlockedMessage: t('内置浏览器标签页暂不支持拆分到独立窗口。'),
            };
          },
          tab: {
            get label() {
              return t('网页');
            },
            icon: Globe,
            scope: 'account',
            detachable: false,
            detachBlockedMessage: t('内置浏览器标签页暂不支持拆分到独立窗口。'),
          },
        },
      ],
      commands: [
        {
          id: 'browser.new',
          get label() {
            return t('新建网页');
          },
          get group() {
            return t('工作台');
          },
          keywords: 'browser web url webpage 浏览器 网页 打开网址',
          icon: Globe,
          placement: 'new-tab',
          run: () => {
            openNewBrowserTab();
          },
        },
      ],
      agentTools: [
        {
          id: 'browser.list',
          name: 'browser_list_tabs',
          description: '列出当前打开的内置浏览器标签页及其网址与标题。',
          parameters: { type: 'object', properties: {} },
          execute: () => ({ tabs: browserStore.listSummaries() }),
        },
        {
          id: 'browser.open',
          name: 'browser_open_url',
          description: '在桌面端内置浏览器标签页中打开指定 http/https 网址。',
          parameters: {
            type: 'object',
            properties: {
              url: { type: 'string', description: '要访问的网址（仅允许 http/https）' },
              title: { type: 'string', description: '可选初始标签标题' },
            },
            required: ['url'],
          },
          execute: (input) => {
            const url = typeof input.url === 'string' ? input.url : undefined;
            const title = typeof input.title === 'string' ? input.title : undefined;
            const created = openNewBrowserTab(url, title);
            return { id: created.id, tabId: created.tabId, url: created.url, title: created.title };
          },
        },
        {
          id: 'browser.navigate',
          name: 'browser_navigate',
          description: '将已打开的内置浏览器标签页跳转到新网址。',
          parameters: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '浏览器标签会话 ID' },
              url: { type: 'string', description: '目标网址（仅允许 http/https）' },
            },
            required: ['id', 'url'],
          },
          execute: async (input) => {
            const id = String(input.id ?? '');
            const url = String(input.url ?? '');
            const updated = await browserStore.navigate(id, url);
            return { id: updated.id, url: updated.url, title: updated.title };
          },
        },
        {
          id: 'browser.close',
          name: 'browser_close_tab',
          description: '关闭指定的内置浏览器会话。',
          parameters: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '浏览器标签会话 ID' },
            },
            required: ['id'],
          },
          execute: async (input) => {
            const id = String(input.id ?? '');
            await browserStore.closeSession(id);
            return { ok: true, id };
          },
        },
      ],
    };
  },
  activate: ({ pinia, native, mobile }, moduleCtx) => {
    if (!native || mobile) return;
    const browserStore = useBrowserStore(pinia);
    const activation = claimNativeActivation('tano.browser', () => {
      void browserStore.disposeAll();
      browserStore.error = t('内置浏览器原生授权已失效，请重新启用模块');
      moduleCtx?.reportFailure(new Error(browserStore.error));
    });
    browserStore.bind(createNativeBrowserBackend(activation.invoke));
    moduleCtx?.waitUntilReady?.(activation.ready);
    void activation.ready.catch(() => {
      void browserStore.disposeAll();
      browserStore.error = t('内置浏览器原生授权不可用，请重新启用模块');
    });

    const capability: BrowserTabsCapability = {
      list: () => browserStore.listSummaries(),
      open: (url, title) => {
        const store = useWorkbenchStore<{ openResourceTab?: (uri: string) => void }>(pinia);
        const created = browserStore.prepareSession({ url, title });
        store.openResourceTab?.(browserTabId(created.id));
        return { id: created.id, tabId: created.tabId, url: created.url };
      },
      navigate: async (id, url) => {
        const updated = await browserStore.navigate(id, url);
        return { id: updated.id, url: updated.url, title: updated.title };
      },
      close: (id) => browserStore.closeSession(id),
    };
    moduleCtx?.provide('browser.tabs', capability);

    const workbenchStore = useWorkbenchStore<{ readonly tabs?: readonly { id: string }[] }>(pinia);
    let knownOpenBrowserIds = new Set<string>();
    const stopWatch = watch(
      () =>
        (workbenchStore.tabs ?? [])
          .map((tab) => parseBrowserSessionId(tab.id))
          .filter((id): id is string => !!id),
      (currentIds) => {
        const currentSet = new Set(currentIds);
        for (const previousId of knownOpenBrowserIds) {
          if (!currentSet.has(previousId) && browserStore.sessions[previousId]) {
            void browserStore.closeSession(previousId).catch(() => {});
          }
        }
        knownOpenBrowserIds = currentSet;
      },
      { immediate: true },
    );

    return async () => {
      stopWatch();
      await browserStore.disposeAll();
      browserStore.$dispose();
      await activation.release();
    };
  },
};
