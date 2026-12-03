import { computed, ref, watch, type Ref } from 'vue';
import type { AttachmentService } from '../files/attachments';
import { t } from '../i18n/i18n';
import { MAIL_TAB_ID } from '../mail/types';
import type { WorkbenchExtensions } from '../runtime';
import type { SettingsPageId } from '../settings/settings-window';
import {
  resolvePluginSidebar,
  useWorkbenchNavigation,
  type WorkspaceSidebarView,
} from '../shell/navigation/workbench-navigation';
import type { usePlanStore } from '../stores/plans';
import type { useWorkspaceStore } from '../stores/workspace';
import { useWorkbenchCalendar } from './use-workbench-calendar';
import { useWorkbenchContributions } from '../shell/contributions/registry';
import { settingsTabView } from '../shell/contributions/shell-contribution';
import { mailTabView } from '../mail/distro/contribution';
import type { NavigationItem } from '../shell/contributions/types';

export interface WorkbenchViewsDeps {
  store: ReturnType<typeof useWorkspaceStore>;
  plans: ReturnType<typeof usePlanStore>;
  extensions: WorkbenchExtensions;
  attachments?: AttachmentService;
  isAuxiliaryWindow: boolean;
  compactPanes: Ref<boolean>;
  sidebar: Ref<boolean>;
  workspaceMenu: Ref<boolean>;
  openSettings: (page?: SettingsPageId) => void;
}

export function useWorkbenchViews(deps: WorkbenchViewsDeps) {
  const {
    store,
    plans,
    extensions,
    attachments,
    isAuxiliaryWindow,
    compactPanes,
    sidebar,
    workspaceMenu,
    openSettings,
  } = deps;

  const extensionViews = extensions.views ?? [];
  const contributions = useWorkbenchContributions();
  const mailEnabled = computed(() => contributions.entries('tabViews').some(view => view.id === MAIL_TAB_ID));

  watch(
    () => contributions.entries('tabViews'),
    (registered) => {
      const views = registered.flatMap(({ id, tab }) => tab ? [{ ...tab, id }] : []);
      store.registerViews(views, { preserveOpen: true });
    },
    { immediate: true, flush: 'sync' },
  );

  const activeExtensionView = computed(() =>
    extensionViews.find((view) => view.id === store.activeId),
  );
  watch(
    activeExtensionView,
    (view) => {
      if (view?.collapseSidebarOnOpen) sidebar.value = false;
    },
    { immediate: true },
  );

  const navigation = useWorkbenchNavigation(
    () => store.workspace?.id,
    isAuxiliaryWindow
      ? undefined
      : {
          getItem: (key) => localStorage.getItem(key),
          setItem: (key, value) => localStorage.setItem(key, value),
        },
  );
  const { context: navigationContext, module: navigationModule, workspaceView, sidebarView } =
    navigation;
  let personalPlanScope: typeof plans.view = 'all';

  watch(
    () => contributions.entries('sidebarItems'),
    (items, previous) => {
      if (navigationContext.value !== 'workspace') return;
      const current = sidebarView.value;
      const removed = previous.some(item => !items.includes(item) &&
        (item.id === current || item.sidebarMatches?.(current)));
      if (removed) navigation.selectWorkspaceView('repository');
    },
  );

  watch(
    [navigationContext, navigationModule],
    ([context, module]) => {
      if (context === 'workspace' && module === 'plan') navigation.selectWorkspaceView('events');
    },
    { immediate: true },
  );

  const homeContent = ref<string>();
  const homeExtension = computed(() =>
    extensionViews.find((view) => view.id === homeContent.value),
  );

  const calendar = useWorkbenchCalendar({
    store,
    plans,
    navigationContext,
    navigationModule,
    sidebarView,
    homeContent,
    compactPanes,
    sidebar,
    selectModule: (id) => selectModule(id),
  });

  function selectContext(context: 'home' | 'workspace') {
    calendar.rememberCalendar();
    if (navigationContext.value === 'home') personalPlanScope = plans.view;
    navigation.selectContext(context);
    plans.view = navigationContext.value === 'home' ? personalPlanScope : 'workspace';
    calendar.restoreCalendar();
    workspaceMenu.value = false;
  }
  watch(navigationContext, (context) => {
    plans.view = context === 'home' ? personalPlanScope : 'workspace';
  });

  function selectWorkspaceView(id: string) {
    calendar.rememberCalendar();
    if (navigationContext.value === 'home') personalPlanScope = plans.view;
    navigation.selectWorkspaceView(id as WorkspaceSidebarView);
    calendar.restoreCalendar();
    if (id === 'events') plans.view = 'workspace';
  }

  function selectModule(id: string) {
    calendar.rememberCalendar();
    if (navigationContext.value === 'home') personalPlanScope = plans.view;
    if (id === 'plan' && navigationContext.value === 'workspace')
      navigation.selectWorkspaceView('events');
    else navigation.selectModule(id);
    calendar.restoreCalendar();
    plans.view = navigationContext.value === 'home' ? personalPlanScope : 'workspace';
    sidebar.value = true;
  }

  watch(
    () => store.activePluginSidebar,
    (key) => {
      if (key) {
        sidebarView.value = `plugin-sidebar:${key}`;
        sidebar.value = true;
      }
    },
  );
  watch(
    [
      () => store.workspaceLoading.plugins || store.installedPluginWorkspace !== store.workspace?.id,
      () => store.pluginViews,
      sidebarView,
    ],
    ([loading, views, current]) => {
      const resolved = resolvePluginSidebar(current, loading, views);
      if (resolved !== current) sidebarView.value = resolved;
    },
  );
  watch(sidebarView, (current) => {
    if (store.activePluginSidebar && current !== `plugin-sidebar:${store.activePluginSidebar}`)
      store.activePluginSidebar = '';
  });
  watch(
    () => store.pluginSettingsRequest,
    (request) => {
      if (request) openSettings(request.key);
    },
  );

  function openExtensionView(id: string) {
    if (navigationContext.value === 'home') personalPlanScope = plans.view;
    calendar.rememberCalendar();
    if (extensionViews.find((view) => view.id === id)?.sidebar) navigation.openInHome(id);
    else navigation.selectContext('home');
    calendar.restoreCalendar();
    if (!store.workspace) homeContent.value = id;
    else store.openViewTab(id);
    if (compactPanes.value) sidebar.value = false;
  }

  const viewActions = Object.fromEntries(
    extensionViews.map((view) => [
      view.id,
      {
        open: () => {
          openExtensionView(view.id);
          if (compactPanes.value) sidebar.value = false;
        },
        showSidebar: () => {
          selectModule(view.id);
          sidebar.value = true;
        },
      },
    ]),
  );

  function openMail() {
    if (!mailEnabled.value) return;
    if (navigationContext.value === 'home') personalPlanScope = plans.view;
    calendar.rememberCalendar();
    navigation.openInHome(MAIL_TAB_ID);
    calendar.restoreCalendar();
    if (!store.workspace) homeContent.value = MAIL_TAB_ID;
    else store.openViewTab(MAIL_TAB_ID);
    if (compactPanes.value) sidebar.value = false;
  }
  watch(
    [navigation.homeModule, mailEnabled],
    ([mod, enabled]) => {
      if (!enabled && mod === MAIL_TAB_ID) navigation.homeModule.value = 'plan';
    },
    { immediate: true },
  );

  const sidebarNavigationItems = computed(() => [
    ...contributions.entries('sidebarItems').filter(item => item.component && item.available !== false),
    ...extensionViews
      .filter((view) => view.sidebar)
      .map((view) => ({ id: view.id, label: view.label })),
  ]);

  const sidebarHeaderItems = computed<NavigationItem[]>(() => [
    ...(navigationModule.value === 'workspace'
      ? [
          ...contributions.entries('headerItems').filter(item => item.available !== false),
        ]
      : []),
    ...extensionViews
      .filter((view) => view.header)
      .map((view) => ({ id: view.id, label: view.label })),
  ]);

  const repositoryActionItems = computed(() => [
    { id: 'create', get label() { return t('新建文档'); } },
    { id: 'folder', get label() { return t('新建文件夹'); } },
  ]);

  const documentToolItems = computed(() => contributions.entries('documentToolItems'));

  const topbarItems = computed(() => contributions.entries('topbarItems'));

  function topbarVisibilityItems(tabId: string, hasDocument: boolean, activePane: boolean) {
    return [
      ...topbarItems.value.filter(item => item.id === 'breadcrumb' && !contributions.resolveTabView({ tabId })?.topbar?.hideBreadcrumb)
        .map(item => ({ id: item.id, label: item.label! })),
      ...(hasDocument || tabId.startsWith('attachment:')
        ? [{ id: 'document-status', get label() { return t('文章状态'); } }]
        : []),
      ...(activePane && extensions.regions['editing-status']
        ? [{ id: 'editing-status', get label() { return t('同步状态'); } }]
        : []),
      ...topbarItems.value.filter(item => item.id !== 'breadcrumb' && item.label && (item.matches?.({ tabId }) ?? true))
        .map(item => ({ id: item.id, label: item.label! })),
      ...(tabId.startsWith('attachment:') && attachments
        ? [{ id: 'attachment-export', get label() { return t('导出附件'); } }]
        : []),
      ...(hasDocument ? documentToolItems.value : []),
    ].map((item, index, items) => ({
      ...item,
      separatorBefore: items[index - 1]?.id === 'document-status',
    }));
  }

  return {
    extensionViews,
    settingsTabView,
    mailEnabled,
    mailTabView,
    activeExtensionView,
    navigation,
    navigationContext,
    navigationModule,
    workspaceView,
    sidebarView,
    getPersonalPlanScope: () => personalPlanScope,
    homeContent,
    homeExtension,
    calendar,
    selectContext,
    selectWorkspaceView,
    selectModule,
    viewActions,
    openMail,
    sidebarNavigationItems,
    sidebarHeaderItems,
    repositoryActionItems,
    documentToolItems,
    topbarVisibilityItems,
  };
}
