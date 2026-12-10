// SPDX-License-Identifier: Apache-2.0
import { computed } from 'vue';
import { storeToRefs, type Pinia } from 'pinia';
import { isFeatureEnabled } from '../../features';
import { t } from '../../i18n/i18n';
import { mobile } from '../../platform/platform';
import { native } from '../../workspace/adapter';
import type { WorkbenchCommand } from '../navigation/command-palette';
import type { WorkbenchCommandsDeps } from '../navigation/use-workbench-commands';
import type { WorkbenchContributionRegistry } from './registry';

export function createShellCommands(
  deps: WorkbenchCommandsDeps,
  _pinia: Pinia,
  contributions: WorkbenchContributionRegistry,
) {
  const {
    store,
    assistant,
    extensions,
    editing,
    isAuxiliaryWindow,
    sidebar,
    sidebarView,
    navigationContext,
    shortcuts,
    updateLock,
    editorReadonly,
    pageLocked,
    workspaceLocked,
    limitPageWidth,
    pageWidthWritable,
    showDocumentProperties,
    documentUndoAvailable,
    documentRedoAvailable,
    exportBusy,
    printBusy,
    historyPanel,
    historyPage,
    showModal,
    createNewDocument,
    createNewEntry,
    detachTab,
    openImport,
    openTemplateLibrary,
    exportDocument,
    printActiveDocument,
    openPaneSearch,
    undoDocument,
    redoDocument,
    togglePageLock,
    setLimitPageWidth,
    openDocumentDiscussion,
    toggleSidebar,
    selectContext,
    toggleWorkspaceMenu,
    openSettings,
  } = deps;
  const { workspace, active, busy } = storeToRefs(store);
  const fileCommands = computed(() => registeredCommands('file'));
  const editorCommands = computed(() => registeredCommands('editor'));
  const otherCommands = computed(() => registeredCommands());
  function registeredCommands(placement?: 'file' | 'editor' | 'extension') {
    return contributions.entries('commands')
      .filter(item => item.placement === placement)
      .map(item => 'resolve' in item ? item.resolve(deps) : item);
  }

  const workbenchCommands = computed<WorkbenchCommand[]>(() => {
    const hasDocument = !!active.value && !!contributions.get('fileHandlers', 'editor.markdown');
    const writableWorkspace =
      !!workspace.value && !workspace.value.readOnly && !busy.value && !updateLock.value;
    const standardEditor = hasDocument && !editing.active && !editing.activeBusy;
    const editable = standardEditor && !editorReadonly.value && !active.value?.missing;
    return [
      {
        id: 'workbench.search',
        category: t('文档'),
        get label() {
          return t('查找文档');
        },
        shortcut: shortcuts.value.findDocument,
        available: !busy.value,
        run: () => showModal('search'),
      },
      {
        id: 'workbench.open',
        category: t('文档'),
        get label() {
          return t('打开文档');
        },
        shortcut: shortcuts.value.openDocument,
        available: !busy.value,
        run: () => showModal('newTab'),
      },
      {
        id: 'workbench.new',
        category: t('文档'),
        get label() {
          return t('新建文档');
        },
        shortcut: shortcuts.value.newDocument,
        available: writableWorkspace,
        run: createNewDocument,
      },
      {
        id: 'workbench.new-window',
        category: t('文档'),
        get label() {
          return t('新建窗口');
        },
        available:
          native &&
          !mobile &&
          !isAuxiliaryWindow &&
          !!workspace.value &&
          !busy.value &&
          !updateLock.value,
        run: () => {
          const id = store.createBlankTab();
          if (id) return detachTab(id);
        },
      },
      {
        id: 'workbench.reveal',
        category: t('文档'),
        get label() {
          return t('在资源管理器中显示');
        },
        available: native && !mobile && !isAuxiliaryWindow && !!workspace.value && !store.isWeb,
        run: () => store.reveal(),
      },
      {
        id: 'workbench.open-folder',
        category: t('文档'),
        get label() {
          return t('打开文件夹');
        },
        available: !isAuxiliaryWindow && !busy.value && !updateLock.value,
        run: () => store.openWorkspace(),
      },
      {
        id: 'workbench.save',
        category: t('文档'),
        get label() {
          return t('立即保存');
        },
        shortcut: shortcuts.value.save,
        available: hasDocument && !busy.value && !updateLock.value,
        run: () => store.flush(),
      },
      {
        id: 'workbench.saveAs',
        category: t('文档'),
        get label() {
          return t('另存副本');
        },
        available: standardEditor && writableWorkspace,
        run: () => showModal('saveAs'),
      },
      {
        id: 'workbench.folder',
        category: t('文档'),
        get label() {
          return t('新建文件夹');
        },
        available: writableWorkspace,
        run: () => createNewEntry('folder'),
      },
      ...fileCommands.value,
      {
        id: 'workbench.import',
        category: t('文档'),
        get label() {
          return t('导入文档');
        },
        available: writableWorkspace,
        run: openImport,
      },
      {
        id: 'workbench.templates',
        category: t('文档'),
        get label() {
          return t('文档模板');
        },
        available: writableWorkspace,
        run: openTemplateLibrary,
      },
      ...(['markdown', 'docx', 'pdf', 'html', 'png'] as const).map((format) => ({
        id: `workbench.export.${format}`,
        category: t('导出'),
        label: { markdown: 'Markdown', docx: 'Word', pdf: 'PDF', html: 'HTML', png: t('图片') }[
          format
        ],
        keywords: format,
        available: hasDocument && !exportBusy.value,
        run: () => exportDocument(format),
      })),
      {
        id: 'workbench.print',
        category: t('文档'),
        get label() {
          return t('打印文档');
        },
        shortcut: shortcuts.value.print,
        available: hasDocument && !printBusy.value,
        run: printActiveDocument,
      },
      {
        id: 'workbench.find',
        category: t('编辑'),
        get label() {
          return t('页内搜索');
        },
        shortcut: shortcuts.value.pageSearch,
        available: standardEditor,
        run: () => openPaneSearch(),
      },
      {
        id: 'workbench.replace',
        category: t('编辑'),
        get label() {
          return t('查找与替换');
        },
        shortcut: shortcuts.value.pageReplace,
        available: editable,
        run: () => openPaneSearch(store.activePaneId, true),
      },
      {
        id: 'workbench.undo',
        category: t('编辑'),
        get label() {
          return t('撤销');
        },
        available: editable && documentUndoAvailable.value,
        run: undoDocument,
      },
      {
        id: 'workbench.redo',
        category: t('编辑'),
        get label() {
          return t('重做');
        },
        available: editable && documentRedoAvailable.value,
        run: redoDocument,
      },
      ...editorCommands.value,
      {
        id: 'workbench.reading',
        category: t('视图'),
        label: pageLocked.value ? t('退出阅读模式') : t('进入阅读模式'),
        available: hasDocument && !workspaceLocked.value,
        keywords: t('锁定页面 解锁'),
        run: togglePageLock,
      },
      {
        id: 'workbench.width',
        category: t('视图'),
        label: limitPageWidth.value ? t('展开页面全宽') : t('限制页面宽度'),
        available: hasDocument && pageWidthWritable.value,
        run: () => setLimitPageWidth(!limitPageWidth.value),
      },
      {
        id: 'workbench.properties',
        category: t('视图'),
        label: showDocumentProperties.value ? t('隐藏文档属性') : t('显示文档属性'),
        available: hasDocument,
        run: () => {
          showDocumentProperties.value = !showDocumentProperties.value;
        },
      },
      {
        id: 'workbench.discussion',
        category: t('文档'),
        get label() {
          return t('发起讨论');
        },
        keywords: t('文档讨论 评论'),
        available: editable,
        run: openDocumentDiscussion,
      },
      {
        id: 'workbench.sidebar',
        category: t('视图'),
        label: sidebar.value ? t('收起侧栏') : t('展开侧栏'),
        shortcut: shortcuts.value.toggleSidebar,
        available: !isAuxiliaryWindow,
        run: toggleSidebar,
      },
      {
        id: 'workbench.home',
        category: t('导航'),
        get label() {
          return t('切换到主页');
        },
        available: !isAuxiliaryWindow,
        run: () => {
          selectContext('home');
          sidebar.value = true;
        },
      },
      {
        id: 'workbench.switch-workspace',
        category: t('导航'),
        get label() {
          return t('切换工作区');
        },
        available: !isAuxiliaryWindow,
        run: () => {
          sidebar.value = true;
          toggleWorkspaceMenu();
        },
      },
      ...registeredCommands('extension'),
      {
        id: 'workbench.repository',
        category: t('工作区'),
        get label() {
          return t('打开仓库');
        },
        available: !isAuxiliaryWindow,
        run: () => {
          sidebar.value = true;
          sidebarView.value = 'repository';
        },
      },
      ...otherCommands.value,
      {
        id: 'workbench.updates',
        category: t('历史'),
        get label() {
          return t('文档更新历史');
        },
        available: hasDocument,
        run: () => {
          historyPage.value = 'updates';
          historyPanel.value = true;
        },
      },
      {
        id: 'workbench.versions',
        category: t('历史'),
        get label() {
          return t('文档版本历史');
        },
        available: hasDocument && !!extensions.historyEnabled && !!extensions.historyView,
        run: () => {
          historyPage.value = 'versions';
          historyPanel.value = true;
        },
      },
      {
        id: 'workbench.settings',
        category: t('设置'),
        get label() {
          return t('外观设置');
        },
        keywords: t('打开设置'),
        run: () => openSettings('appearance'),
      },
      {
        id: 'workbench.settings.editing',
        category: t('设置'),
        get label() {
          return t('编辑设置');
        },
        run: () => openSettings('editing'),
      },
      {
        id: 'workbench.settings.shortcuts',
        category: t('设置'),
        get label() {
          return t('快捷键');
        },
        run: () => openSettings('shortcuts'),
      },
      {
        id: 'workbench.settings.workspace',
        category: t('设置'),
        get label() {
          return t('工作区设置');
        },
        available: navigationContext.value === 'workspace' && !!workspace.value,
        run: () => openSettings('workspace'),
      },
      {
        id: 'workbench.settings.about',
        category: t('设置'),
        get label() {
          return t('关于同页');
        },
        run: () => openSettings('about'),
      },
      ...(isFeatureEnabled('workbenchUiTree') && native && !mobile && deps.openUiTreeInspector
        ? [
            {
              id: 'workbench.ui-tree-inspector',
              category: t('开发者'),
              get label() {
                return t('打开语义化 UI 树检查器 (AUTP DevTools)');
              },
              keywords: 'autp ui tree devtools inspector 语义树 工作台树',
              run: () => deps.openUiTreeInspector?.(),
            },
          ]
        : []),
    ];
  });

  return workbenchCommands;
}
