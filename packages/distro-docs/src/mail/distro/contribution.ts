// SPDX-License-Identifier: Apache-2.0
import { bindCalendar } from './calendar';
import { bindMailRules } from '../rules/consumer';
import { Mail } from 'lucide-vue-next';
import { t } from '@tano.page/workbench/i18n';
import { claimNativeActivation } from '@tano.page/workbench/platform/native-bridge';
import type { WorkbenchViewTab } from '@tano.page/workbench/runtime';
import type { FactoryContributionDefinition } from '@tano.page/workbench/protocol-registry';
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
  requires: [{ name: 'plans.calendar', optional: true }, { name: 'mail.rule', optional: true }],
  create: ({ native, mobile, pinia }, signal) => {
    if (!native || mobile) return;
    // Edits and pending attachments belong to the composer component. The
    // shell may see that it is open, but cannot serialize or send its contents.
    const uri = 'mail:composer';
    const open = (target?: string) => !signal?.aborted && (!target || target === uri) &&
      pinia.state.value.mail?.composerOpen === true;
    return {
      buffers: [{
        id: 'mail.composer',
        schemes: ['mail'],
        list: () => open() ? [{ id: 'mail.composer', uri, title: t('写信窗口'), dirty: true }] : [],
        isDirty: open,
        flush: target => open(target)
          ? { status: 'failed', reason: t('请先处理写信窗口中的内容并关闭窗口，再停用邮箱。') }
          : { status: 'saved' },
      }],
      views: [{
        id: MAIL_TAB_ID,
        component: MailPane,
        tab: mailTabView,
        home: true,
        async refresh() {
          const mail = useMailStore(pinia);
          if (mail.selectedFolderId) await mail.syncSelectedFolder();
          else await mail.refreshAccounts();
          if (open()) return 'handled';
        },
      }],
      navigation: [{
        id: MAIL_TAB_ID,
        get label() { return t('邮箱'); },
        component: MailNavigation,
        sidebar: MailSidebar,
        workspaceIcon: Mail,
      }],
    };
  },
  activate: ({ pinia, native, mobile }, moduleCtx) => {
    if (!native || mobile) return;
    if (moduleCtx) bindCalendar(pinia, moduleCtx);
    if (moduleCtx) bindMailRules(pinia, moduleCtx);
    const mail = useMailStore(pinia);
    let released = false;
    const retire = () => mail.dispose();
    moduleCtx?.signal.addEventListener('abort', retire, { once: true });
    const activation = claimNativeActivation('tano.mail', () => {
      if (released || moduleCtx?.signal.aborted) return;
      mail.revokeAccess();
      mail.error = t('邮箱原生授权已失效，请重新启用模块');
      moduleCtx?.reportFailure(new Error(mail.error));
      moduleCtx?.requestDeactivation?.();
    });
    mail.bind(activation.invoke);
    moduleCtx?.waitUntilReady?.(activation.ready);
    void activation.ready.catch(() => {
      if (released || moduleCtx?.signal.aborted) return;
      mail.dispose();
      mail.error = t('邮箱原生授权不可用，请重新启用模块');
    });
    void mail.init();
    return () => {
      if (released) return;
      released = true;
      moduleCtx?.signal.removeEventListener('abort', retire);
      const state = mail.$state;
      mail.dispose();
      mail.$dispose();
      // Pinia retains state after $dispose. A later activation must not
      // hydrate account or message data from a retired instance.
      if (pinia.state.value[mail.$id] === state) delete pinia.state.value[mail.$id];
      return activation.release();
    };
  },
};
