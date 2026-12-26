import { computed, ref, watch, type Ref } from 'vue';
import type { AttachmentService } from '../shell/contracts/attachments';
import { t } from '../i18n/i18n';
import type { WorkbenchExtensions } from '../runtime';
import type { SettingsPageId } from '../settings/settings-window';
import {
  resolvePluginSidebar,
  useWorkbenchNavigation,
  type WorkspaceSidebarView,
} from '../shells/workbench/navigation/workbench-navigation';
import type { WorkbenchPlansService } from '../shell/contributions/types';
import type { WorkbenchViewsStorePort } from '../shell/contracts/workbench-store';
import { useWorkbenchCalendar } from './use-workbench-calendar';
import { useWorkbenchContributions } from '../shell/contributions/registry';
import { paneTopbarToggles, sidebarHeaderNavigation, sidebarNavigation } from '../shells/workbench/navigation/placement';
import { settingsTabView } from '../shell/contributions/shell-contribution';
import type { NavigationContribution } from '../shell/contributions/types';

export interface WorkbenchViewsDeps {
  store: WorkbenchViewsStorePort;
  plans: WorkbenchPlansService;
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

  watch(
    () => contributions.entries('views'),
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
    () => sidebarNavigation(contributions),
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
  watch(navigationContext, () => {
    plans.view = personalPlanScope;
  });

  function selectWorkspaceView(id: string) {
    calendar.rememberCalendar();
    if (navigationContext.value === 'home') personalPlanScope = plans.view;
    navigation.selectWorkspaceView(id as WorkspaceSidebarView);
    calendar.restoreCalendar();
    if (id === 'events') plans.view = personalPlanScope;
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

  function openHomeView(id: string) {
    const tabView = contributions.get('views', id);
    const extView = extensionViews.find((view) => view.id === id);
    if (!tabView?.home && !extView) return;
    if (navigationContext.value === 'home') personalPlanScope = plans.view;
    calendar.rememberCalendar();
    const hasSidebar = Boolean(
      extView?.sidebar || sidebarNavigation(contributions).some(item => item.id === id && item.sidebar),
    );
    if (hasSidebar) navigation.openInHome(id);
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
          openHomeView(view.id);
        },
        showSidebar: () => {
          selectModule(view.id);
          sidebar.value = true;
        },
      },
    ]),
  );

  watch(
    [navigation.homeModule, () => contributions.entries('views')],
    ([mod, views]) => {
      if (mod === 'plan' || mod === 'workspace') return;
      const available = views.some(view => view.id === mod)
        || extensionViews.some(view => view.id === mod);
      if (!available) navigation.homeModule.value = 'plan';
    },
    { immediate: true },
  );

  const sidebarNavigationItems = computed(() => [
    ...sidebarNavigation(contributions).filter(item => item.component && item.available !== false),
    ...extensionViews
      .filter((view) => view.sidebar)
      .map((view) => ({ id: view.id, label: view.label })),
  ]);

  const sidebarHeaderItems = computed<NavigationContribution[]>(() => [
    ...(navigationModule.value === 'workspace'
      ? [
          ...sidebarHeaderNavigation(contributions).filter(item => item.available !== false),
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

  const documentToolItems = computed(() => contributions.viewToolbarItems());

  function topbarVisibilityItems(tabId: string, hasDocument: boolean, activePane: boolean) {
    const view = contributions.resolveTabView({ tabId });
    const viewTopbar = view?.topbar;
    const hideBreadcrumb =
      (view ? !viewTopbar || viewTopbar.hidden || viewTopbar.hideBreadcrumb : false) ||
      !tabId ||
      tabId.startsWith('blank:');
    return [
      ...contributions.entries('viewStatusItems').filter(item => item.id === 'breadcrumb' && !hideBreadcrumb)
        .map(item => ({ id: item.id, label: item.label! })),
      ...(hasDocument || tabId.startsWith('attachment:')
        ? [{ id: 'document-status', get label() { return t('文章状态'); } }]
        : []),
      ...(activePane && extensions.regions['editing-status']
        ? [{ id: 'editing-status', get label() { return t('同步状态'); } }]
        : []),
      ...paneTopbarToggles(contributions, { tabId }),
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
    openHomeView,
    sidebarNavigationItems,
    sidebarHeaderItems,
    repositoryActionItems,
    documentToolItems,
    topbarVisibilityItems,
  };
}
