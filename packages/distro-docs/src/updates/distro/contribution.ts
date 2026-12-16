// SPDX-License-Identifier: Apache-2.0
import { defineAsyncComponent } from 'vue';
import { t } from '@tano.page/workbench/i18n/i18n';
import type { FactoryContributionDefinition } from '@tano.page/workbench/shell/contributions/types';
import { useUpdatesStore } from '../store';
import SidebarUpdateHost from './SidebarUpdateHost.vue';

const UpdatePanel = defineAsyncComponent(() => import('../components/UpdatePanel.vue'));

export const updatesContribution: FactoryContributionDefinition = {
  id: 'updates',
  create: ({ pinia, native, mobile }) => {
    if (!native || mobile) {
      return {
        regions: [{ id: 'settings-update-panel', component: UpdatePanel }],
      };
    }
    const updates = useUpdatesStore(pinia);
    return {
      regions: [
        { id: 'sidebar-update-button', component: SidebarUpdateHost },
        { id: 'settings-update-panel', component: UpdatePanel },
      ],
      services: [{
        id: 'updates',
        get state() { return updates.state; },
        check: () => updates.check(),
        download: () => updates.download(),
        install: () => updates.install(),
      }],
      commands: [{
        id: 'workbench.check-updates',
        resolve: ({ updateLock, openSettings }) => ({
          id: 'workbench.check-updates',
          category: t('设置'),
          get label() { return t('检查更新'); },
          available: !updateLock.value && !updates.state.busy,
          run: () => {
            openSettings('about');
            return updates.check();
          },
        }),
      }],
    };
  },
  activate: ({ pinia, native, mobile }) => {
    if (!native || mobile) return;
    const updates = useUpdatesStore(pinia);
    void updates.initialize();
    return () => {
      updates.dispose();
    };
  },
};
