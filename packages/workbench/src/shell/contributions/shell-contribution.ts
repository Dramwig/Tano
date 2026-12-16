// SPDX-License-Identifier: Apache-2.0
import { Settings2 } from 'lucide-vue-next';
import { t } from '../../i18n/i18n';
import type { WorkbenchViewTab } from '../../runtime';
import { SETTINGS_TAB_ID } from '../../settings/settings-tab';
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
    commandSources: [{ id: 'shell', setup: createShellCommands }],
  }),
};
