// SPDX-License-Identifier: Apache-2.0
import { Settings2 } from 'lucide-vue-next';
import { t } from '../../i18n/i18n';
import type { WorkbenchViewTab } from '../../runtime';
import { SETTINGS_TAB_ID } from '../../settings/settings-tab';
import { createSidebarFilesProvider } from '../../ui-tree/providers/sidebar-files-provider';
import SearchHeaderItem from './SearchHeaderItem.vue';
import SettingsPane from './SettingsPane.vue';
import { createShellCommands } from './shell-commands';
import type { FactoryContributionDefinition } from './types';

export const settingsTabView: WorkbenchViewTab = {
  id: SETTINGS_TAB_ID,
  get label() { return t('设置'); },
  icon: Settings2,
  scope: 'account',
  detachable: true,
};

export const shellContribution: FactoryContributionDefinition = {
  id: 'shell',
  create: () => ({
    tabViews: [{ id: SETTINGS_TAB_ID, component: SettingsPane, tab: settingsTabView }],
    resources: [
      { id: 'view', scheme: 'view', label: '视图' },
      { id: 'blank', scheme: 'blank', label: '空白标签页' },
    ],
    headerItems: [
      { id: 'search', get label() { return t('查找文档'); }, component: SearchHeaderItem },
    ],
    topbarItems: [{ id: 'breadcrumb', get label() { return t('面包屑'); } }],
    uiTreeProviders: [{
      id: 'sidebar-files',
      create: deps => createSidebarFilesProvider({
        getFiles: () => deps.store.workspace?.files ?? [],
        openFile: file => deps.store.openFile(file),
      }),
    }],
    commandSources: [{ id: 'shell', setup: createShellCommands }],
  }),
};
