// SPDX-License-Identifier: Apache-2.0
import { Mail } from 'lucide-vue-next';
import { isFeatureEnabled } from '@tano.page/workbench/features';
import { t } from '@tano.page/workbench/i18n/i18n';
import type { WorkbenchViewTab } from '@tano.page/workbench/runtime';
import type { FactoryContributionDefinition } from '@tano.page/workbench/shell/contributions/types';
import { useMailStore } from '../store';
import { MAIL_TAB_ID } from '../types';
import MailNavigation from './MailNavigation.vue';
import MailPane from './MailPane.vue';
import MailSidebar from './MailSidebar.vue';

export const mailTabView: WorkbenchViewTab = {
  id: MAIL_TAB_ID,
  get label() { return t('邮箱'); },
  icon: Mail,
  scope: 'account',
  detachable: false,
};

export const mailContribution: FactoryContributionDefinition = {
  id: 'mail',
  create: ({ native, mobile }) => {
    if (!native || mobile || !isFeatureEnabled('desktopMailClient')) return;
    return {
      tabViews: [{ id: MAIL_TAB_ID, component: MailPane, tab: mailTabView, home: true }],
      sidebarItems: [{
        id: MAIL_TAB_ID,
        get label() { return t('邮箱'); },
        component: MailNavigation,
        sidebar: MailSidebar,
      }],
    };
  },
  activate: ({ pinia }) => {
    const mail = useMailStore(pinia);
    void mail.init();
    return () => {
      mail.dispose();
    };
  },
};
