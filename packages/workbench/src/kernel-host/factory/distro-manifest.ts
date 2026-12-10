// SPDX-License-Identifier: Apache-2.0
import {
  DISTRO_MANIFEST_VERSION,
  validateDistroManifest,
  type DistroManifest,
  type DistroPlatform,
} from './distro-manifest-schema';
export {
  DISTRO_MANIFEST_VERSION,
  resolveDistroModules,
  validateDistroManifest,
  type DistroManifest,
  type DistroModuleEntry,
  type DistroPlatform,
  type DistroResolutionEnv,
} from './distro-manifest-schema';
import { version } from '../../../package.json';
import { featureChannel } from '../../features';
import type {
  FactoryContributionDefinition,
  WorkbenchContributions,
} from '../../shell/contributions/types';

export const FACTORY_CAPABILITY_NAMES = {
  tabViews: 'workbench.factory.tab-views',
  fileHandlers: 'workbench.factory.file-handlers',
  sidebarItems: 'workbench.factory.sidebar-items',
  headerItems: 'workbench.factory.header-items',
  topbarItems: 'workbench.factory.topbar-items',
  documentToolItems: 'workbench.factory.document-tools',
  commands: 'workbench.factory.commands',
  commandSources: 'workbench.factory.command-sources',
  settingsPages: 'workbench.factory.settings-pages',
  settingSections: 'workbench.factory.setting-sections',
  settings: 'workbench.factory.settings',
  regions: 'workbench.factory.regions',
  services: 'workbench.factory.services',
  uiTreeProviders: 'workbench.factory.ui-tree',
} as const satisfies Record<keyof WorkbenchContributions, string>;

export function resolveDistroPlatform(native: boolean, mobile: boolean): DistroPlatform {
  if (mobile) return 'mobile';
  return native ? 'desktop' : 'web';
}

const cap = FACTORY_CAPABILITY_NAMES;

/**
 * Official Tano document workbench distribution manifest delivered with Core.
 * Removing any non-shell entry prevents that module from loading without breaking the shell.
 */
export const tanoWorkbenchDistroManifest: DistroManifest = validateDistroManifest({
  manifestVersion: DISTRO_MANIFEST_VERSION,
  id: 'tano.document-workbench',
  name: 'Tano Document Workbench',
  version,
  shell: ['tano.workbench'],
  modules: [
    {
      id: 'tano.editor.markdown',
      groupId: 'editor.markdown',
      order: 10,
      requires: [
        cap.fileHandlers,
        cap.regions,
        cap.documentToolItems,
        cap.commandSources,
        cap.uiTreeProviders,
        cap.settingSections,
        cap.settings,
      ],
    },
    {
      id: 'tano.plans',
      groupId: 'plans',
      order: 20,
      requires: [
        cap.tabViews,
        cap.topbarItems,
        cap.sidebarItems,
        cap.regions,
        cap.services,
        cap.commands,
        cap.settingSections,
        cap.settings,
      ],
    },
    {
      id: 'tano.mail',
      groupId: 'mail',
      order: 30,
      platforms: ['desktop'],
      feature: 'desktopMailClient',
      requires: [cap.tabViews, cap.sidebarItems],
    },
    {
      id: 'tano.graph',
      groupId: 'graph',
      order: 40,
      requires: [cap.tabViews, cap.topbarItems, cap.headerItems, cap.commands],
    },
    {
      id: 'tano.assistant',
      groupId: 'assistant',
      order: 50,
      requires: [cap.tabViews, cap.sidebarItems, cap.regions, cap.services, cap.commands],
    },
    {
      id: 'tano.plugins',
      groupId: 'plugins',
      order: 60,
      requires: [cap.tabViews, cap.sidebarItems, cap.regions, cap.services, cap.commands, cap.uiTreeProviders],
    },
    {
      id: 'tano.data-tables',
      groupId: 'data-tables',
      order: 70,
      requires: [cap.fileHandlers, cap.topbarItems, cap.commands, cap.uiTreeProviders],
    },
    {
      id: 'tano.folder-home',
      groupId: 'folder-home',
      order: 80,
      requires: [cap.fileHandlers],
    },
    {
      id: 'tano.attachments',
      groupId: 'attachments',
      order: 90,
      requires: [cap.fileHandlers],
    },
    {
      id: 'tano.objects',
      groupId: 'objects',
      order: 100,
      requires: [cap.regions],
    },
    {
      id: 'tano.ssh',
      groupId: 'ssh',
      order: 110,
      platforms: ['desktop'],
      feature: 'sshRemoteWorkspace',
      requires: [cap.topbarItems, cap.regions, cap.commands],
    },
    {
      id: 'tano.updates',
      groupId: 'updates',
      order: 120,
      platforms: ['desktop'],
      requires: [cap.regions, cap.services, cap.commands],
    },
    {
      id: 'tano.suggestions',
      groupId: 'suggestions',
      order: 130,
      requires: [cap.services, cap.topbarItems],
    },
  ],
});

/**
 * Minimal dev-channel distribution: loads only the workbench shell and Markdown editor
 * to verify shell business-domain independence.
 */
export const tanoMinimalDistroManifest: DistroManifest = validateDistroManifest({
  manifestVersion: DISTRO_MANIFEST_VERSION,
  id: 'tano.minimal-workbench',
  name: 'Tano Minimal Workbench (Shell + Editor)',
  version,
  shell: ['tano.workbench'],
  modules: [
    tanoWorkbenchDistroManifest.modules.find((entry) => entry.id === 'tano.editor.markdown')!,
  ],
});

/**
 * On-demand dynamic module loaders indexed by kernel module ID.
 * Modules omitted from a distribution manifest or gated by platform/feature are never imported.
 */
export const tanoFactoryModuleLoaders: Readonly<
  Record<string, () => Promise<FactoryContributionDefinition>>
> = Object.freeze({
  'tano.editor.markdown': () =>
    import('../../documents/editor/contribution').then((m) => m.markdownEditorContribution),
  'tano.plans': () =>
    import('../../plans/distro/contribution').then((m) => m.plansContribution),
  'tano.mail': () =>
    import('../../mail/distro/contribution').then((m) => m.mailContribution),
  'tano.graph': () =>
    import('../../objects/graph/contribution').then((m) => m.graphContribution),
  'tano.assistant': () =>
    import('../../assistant/distro/contribution').then((m) => m.assistantContribution),
  'tano.plugins': () =>
    import('../../plugins/distro/contribution').then((m) => m.pluginsContribution),
  'tano.data-tables': () =>
    import('../../data-tables/contribution').then((m) => m.dataTablesContribution),
  'tano.folder-home': () =>
    import('../../files/folder-home/contribution').then((m) => m.folderHomeContribution),
  'tano.attachments': () =>
    import('../../files/preview/contribution').then((m) => m.attachmentsContribution),
  'tano.objects': () =>
    import('../../objects/distro/contribution').then((m) => m.objectsContribution),
  'tano.ssh': () =>
    import('../../ssh/distro/contribution').then((m) => m.sshContribution),
  'tano.updates': () =>
    import('../../updates/distro/contribution').then((m) => m.updatesContribution),
  'tano.suggestions': () =>
    import('../../suggestions/distro/contribution').then((m) => m.suggestionsContribution),
});

export function resolveDefaultDistroManifest(): DistroManifest {
  if (featureChannel === 'dev') {
    const queryDistro =
      typeof window !== 'undefined'
        ? new URLSearchParams(window.location.search).get('distro')
        : null;
    const envDistro = (import.meta.env as Record<string, string | undefined> | undefined)?.VITE_TANO_DISTRO;
    if (queryDistro === 'minimal' || envDistro === 'minimal') {
      return tanoMinimalDistroManifest;
    }
  }
  return tanoWorkbenchDistroManifest;
}
