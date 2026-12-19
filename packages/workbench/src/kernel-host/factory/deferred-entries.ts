// SPDX-License-Identifier: Apache-2.0
import { defineComponent, h, watch } from 'vue';
import type { DocumentTab } from '../../shell/contracts/workbench-session';
import { t } from '../../i18n/i18n';
import LoadingSkeleton from '../../shells/workbench/components/LoadingSkeleton.vue';
import type {
  FactoryContributionContext, WorkbenchContributionGroup,
} from '../../shell/contributions/types';
import type { WorkbenchContributionRegistry } from '../../shell/contributions/registry';
import type { DistroModuleEntry } from './distro-manifest-schema';

/** Static factory declarations only. No module create/activate outside kernel.load. */
export function deferredEntries(
  entry: DistroModuleEntry,
  { store }: FactoryContributionContext,
  registry: WorkbenchContributionRegistry,
  activate: () => Promise<void>,
): WorkbenchContributionGroup | undefined {
  const preview = entry.preview;
  if (!preview) return;
  const id = entry.groupId ?? entry.id.replace(/^tano\./, '');
  const component = defineComponent({
    inheritAttrs: false,
    setup() {
      void activate().catch(() => {}); // Loader reports failure and publishes recovery ownership.
      return () => h(LoadingSkeleton, { variant: 'document' });
    },
  });
  if (entry.id === 'tano.graph' && 'tabId' in preview) {
    return { id, contributions: {
      views: [{
        // KeepAlive keys are tab IDs. Caching the transient skeleton would
        // reuse that key with a different component when the graph arrives.
        id: preview.tabId, component,
        topbar: {
          hideBreadcrumb: true, className: 'graph-topbar', surfaceRole: 'card',
          get label() { return t('图谱顶部栏'); },
          get navigationLabel() { return t('图谱导航'); },
        },
      }],
      viewActionItems: [{ id: 'graph-controls', component: preview.toolbar }],
      navigation: [{
        id: preview.headerId, component: preview.header, hints: { priority: 'secondary' },
        get label() { return t('关系图谱'); },
        get available() { return store.workspaceSettings.showGraph; },
      }],
      commands: [{
        id: preview.commandId,
        get category() { return t('工作区'); },
        get label() { return t('打开关系图谱'); },
        get available() { return store.workspaceSettings.showGraph; },
        async run() {
          await activate();
          const command = registry.get('commands', preview.commandId);
          if (command && 'run' in command && command.available !== false) return command.run();
        },
      }],
    } };
  }
  if ('handlerId' in preview && (entry.id === 'tano.folder-home' || entry.id === 'tano.attachments')) {
    return { id, contributions: { fileHandlers: [{
      id: preview.handlerId, component, renderWhileLoading: preview.renderWhileLoading,
      matches: ({ tab, tabId }) => tabId.startsWith(preview.tabPrefix)
        || (entry.id === 'tano.folder-home' ? !!tab?.directory : !!tab?.attachmentPreview),
    }] } };
  }
}

export function watchRestoredTabs(
  { store }: FactoryContributionContext,
  group: WorkbenchContributionGroup,
  activate: () => Promise<void>,
) {
  // Include inactive tabs and handle both synchronous and async session restore.
  return watch(() => store?.tabs?.some((tab: DocumentTab) => {
    const context = { tabId: tab.id, tab };
    const views = [...(group.contributions.views ?? []), ...(group.contributions.tabViews ?? [])];
    return views.some(view => view.id === tab.id || view.matches?.(context))
      || group.contributions.fileHandlers?.some(handler => handler.matches(context));
  }), restored => {
    if (restored) void activate().catch(() => {});
  }, { immediate: true });
}
