// SPDX-License-Identifier: Apache-2.0
/**
 * AUTP Tier 1 Shell Skeleton Provider for Tano Workbench.
 *
 * ARCHITECTURAL BOUNDARY (FROZEN):
 * This provider is intentionally scoped ONLY to top-level workbench skeleton
 * landmarks (`workbench`, `sidebar`, `window:*`, `pane:*`, `tab:*`, `modals`,
 * `commands`) and core compound shell actions (split/dock/resize/dirty-close).
 *
 * DO NOT add per-page buttons, switches, or form fields here. New UI surfaces
 * should rely on AUTP Tier 0 (standard HTML/ARIA + `data-autp-*` attributes +
 * automatic portal discovery) or Tier 1 co-located `v-ui-node` / `useUiNode`.
 */
import type { FileEntry, WorkspaceLayout } from '@tano.page/protocol';
import {
  UiTreeError,
  type UiActionDescriptor,
  type UiTreeNode,
} from '@tano.page/protocol/ui-tree';
import type { WorkbenchCommand } from '../shells/workbench/navigation/command-palette';
import type { DockSide } from '../shells/workbench/layout/pane-layout';
import type { UiTreeRootProvider } from './registry';

export type WorkbenchUiTabKind =
  | 'document'
  | 'table'
  | 'plugin'
  | 'calendar'
  | 'mail'
  | 'graph'
  | 'folder'
  | 'attachment'
  | 'settings'
  | 'assistant'
  | 'blank'
  | 'view'
  | 'other';

export interface WorkbenchUiTabSnapshot {
  id: string;
  label: string;
  kind: WorkbenchUiTabKind;
  path?: string;
  dirty?: boolean;
  sourceMode?: boolean;
  active?: boolean;
}

export interface WorkbenchUiModalSnapshot {
  id: string;
  label: string;
}

export interface WorkbenchUiSidebarAction {
  id: string;
  label: string;
  active?: boolean;
}

export interface WorkbenchUiAuxWindowSnapshot {
  id: string;
  kind: 'tab' | 'settings' | 'assistant';
  title: string;
  layout?: WorkspaceLayout;
  activePaneId?: string;
}

export interface WorkbenchUiAssistantPanelSnapshot {
  available: boolean;
  opened: boolean;
  displayMode: string;
  busy: boolean;
  sessionTitle?: string;
}

export interface WorkbenchUiStatusBarSnapshot {
  safeMode?: boolean;
  items: readonly { id: string; pluginId: string; text: string; tooltip?: string }[];
  pinnedCommands: readonly { id: string; label: string; command: string }[];
}

export interface WorkbenchUiHomePageSnapshot {
  id: string;
  label: string;
  kind: 'calendar' | 'mail' | 'extension';
}

export interface WorkbenchUiTreeAdapter {
  readonly hostVersion?: string;
  readonly supportsVisualFallback?: boolean;
  getState(): {
    context: 'home' | 'workspace';
    theme?: string;
    sidebarOpen: boolean;
    sidebarSection?: string;
    sidebarHeaderButtons?: readonly WorkbenchUiSidebarAction[];
    sidebarNavItems?: readonly WorkbenchUiSidebarAction[];
    sidebarFooterButtons?: readonly WorkbenchUiSidebarAction[];
    workspaceId?: string;
    workspaceName?: string;
    workspaceReadOnly?: boolean;
    activePaneId: string;
    activeTabId: string;
    layout: WorkspaceLayout;
    tabs: Map<string, WorkbenchUiTabSnapshot>;
    homePage?: WorkbenchUiHomePageSnapshot | null;
    planAvailable?: boolean;
    calendarMode?: string;
    auxiliaryWindows?: readonly WorkbenchUiAuxWindowSnapshot[];
    assistantPanel?: WorkbenchUiAssistantPanelSnapshot;
    statusBar?: WorkbenchUiStatusBarSnapshot;
    modals: WorkbenchUiModalSnapshot[];
    commands: WorkbenchCommand[];
    files: readonly FileEntry[];
  };
  selectContext(context: 'home' | 'workspace'): void;
  toggleSidebar(open?: boolean): void;
  selectSidebarSection(section: string): void;
  openSettings(page?: string): void;
  openCalendar(): void;
  openMarketplace(): void;
  openSearch?(): void;
  openGraph?(): void;
  openMail?(): void;
  toggleWorkspaceMenu?(): void;
  createNewDocument?(): Promise<void> | void;
  createNewFolder?(): Promise<void> | void;
  setCalendarMode?(mode: string): void;
  setAssistantPanel?(action: 'open' | 'close' | 'new_session', displayMode?: string): void;
  closeAuxiliaryWindow?(windowId: string): Promise<void> | void;
  exitSafeMode?(): void;
  runPinnedCommand?(commandId: string): Promise<void> | void;
  focusPane(paneId: string): void;
  activateTab(tabId: string): void;
  closeTab(tabId: string): Promise<void> | void;
  saveTab(tabId: string): Promise<void> | void;
  setTabSourceMode(tabId: string, source: boolean): void;
  dockTab(tabId: string, paneId: string, side: DockSide): void;
  resizeSplit(splitId: string, ratio: number): void;
  openFile(file: FileEntry): Promise<void> | void;
  createBlankTab(): string | undefined;
  closeModal(modalId: string): void;
}

function navigationItems(adapter: WorkbenchUiTreeAdapter, state: ReturnType<WorkbenchUiTreeAdapter['getState']>) {
  return state.sidebarNavItems ?? [
    ...(state.context === 'workspace' && state.workspaceId
      ? [
          { id: 'repository', label: '文件', active: state.sidebarSection === 'repository' || state.sidebarSection === 'files' },
          { id: 'events', label: '计划', active: state.sidebarSection === 'events' },
          { id: 'assistant', label: '助手', active: state.sidebarSection === 'assistant' },
          { id: 'plugin-views', label: '插件', active: state.sidebarSection === 'plugin-views' },
        ]
      : state.context === 'home'
        ? [
            { id: 'plan', label: '计划', active: state.sidebarSection === 'plan' || !state.sidebarSection },
            ...(adapter.openMail ? [{ id: 'view:mail', label: '邮箱', active: state.sidebarSection === 'view:mail' }] : []),
          ]
        : []),
  ];
}

function safeSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._:/-]/g, '_');
}

function tabNodeId(tabId: string): string {
  return `tab:${safeSegment(tabId)}`;
}

function paneNodeId(paneId: string): string {
  return `pane:${safeSegment(paneId)}`;
}

function splitNodeId(splitId: string): string {
  return `split:${safeSegment(splitId)}`;
}

function tabKindToUiKind(kind: WorkbenchUiTabKind): string {
  if (kind === 'document') return 'document_tab';
  if (kind === 'table') return 'table_tab';
  if (kind === 'plugin') return 'plugin_tab';
  return 'view_tab';
}

export function createWorkbenchShellProvider(adapter: WorkbenchUiTreeAdapter): UiTreeRootProvider {
  const paneIdByNodeId = new Map<string, string>();
  const splitIdByNodeId = new Map<string, string>();
  const tabIdByNodeId = new Map<string, string>();
  const paneIdByTabId = new Map<string, string>();
  const auxWindowIdByNodeId = new Map<string, string>();
  const pinnedCommandByNodeId = new Map<string, string>();

  function buildLayoutNode(
    layout: WorkspaceLayout,
    state: ReturnType<WorkbenchUiTreeAdapter['getState']>,
    windowActivePaneId: string,
  ): UiTreeNode {
    if (layout.kind === 'split') {
      const id = splitNodeId(layout.id);
      splitIdByNodeId.set(id, layout.id);
      return {
        id,
        kind: 'split',
        state: {
          axis: layout.axis,
          ratio: Number(layout.ratio.toFixed(2)),
        },
        actions: [
          {
            name: 'resize',
            description: '调整分屏比例（0.15 至 0.85）',
            risk: 'reversible',
            paramsSchema: {
              type: 'object',
              additionalProperties: false,
              required: ['ratio'],
              properties: { ratio: { type: 'number' } },
            },
          },
        ],
        children: [
          buildLayoutNode(layout.first, state, windowActivePaneId),
          buildLayoutNode(layout.second, state, windowActivePaneId),
        ],
      };
    }

    const pId = paneNodeId(layout.id);
    paneIdByNodeId.set(pId, layout.id);
    const isFocusedPane = layout.id === windowActivePaneId;
    const tabNodes: UiTreeNode[] = layout.tabs.map(rawTabId => {
      const tNodeId = tabNodeId(rawTabId);
      tabIdByNodeId.set(tNodeId, rawTabId);
      paneIdByTabId.set(rawTabId, layout.id);

      const info = state.tabs.get(rawTabId);
      const tabKind = info?.kind ?? 'other';
      const isActive = rawTabId === state.activeTabId;
      const isPaneActive = rawTabId === layout.activeId;
      const isDirty = !!info?.dirty;

      const actions: UiActionDescriptor[] = [];
      if (!isActive) {
        actions.push({ name: 'activate', description: '切换到此标签页', risk: 'reversible' });
      }
      if (tabKind === 'document' && isDirty && !state.workspaceReadOnly) {
        actions.push({ name: 'save', description: '保存当前文档草稿', risk: 'reversible' });
      }
      if (tabKind === 'document') {
        actions.push({
          name: 'toggle_source_mode',
          description: '切换源码模式与所见即所得模式',
          risk: 'reversible',
        });
      }
      if (tabKind === 'calendar' && state.planAvailable !== false && adapter.setCalendarMode) {
        actions.push({
          name: 'set_calendar_mode',
          description: '切换日历视图模式（month / week / day / year / timeline）',
          risk: 'reversible',
          paramsSchema: {
            type: 'object',
            additionalProperties: false,
            required: ['mode'],
            properties: {
              mode: { type: 'string', enum: ['month', 'week', 'day', 'year', 'timeline'] },
            },
          },
        });
      }
      if (layout.tabs.length > 1) {
        actions.push(
          { name: 'split_right', description: '将此标签页向右分屏', risk: 'reversible' },
          { name: 'split_bottom', description: '将此标签页向下分屏', risk: 'reversible' },
        );
      }
      actions.push({
        name: 'move_to_pane',
        description: '将此标签页移动到目标分屏面板',
        risk: 'reversible',
        paramsSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['targetPaneId'],
          properties: {
            targetPaneId: { type: 'string' },
            side: { type: 'string', enum: ['center', 'left', 'right', 'bottom'] },
          },
        },
      });
      actions.push({
        name: 'close',
        description: isDirty ? '关闭含未保存草稿的标签页（可能丢失未保存内容）' : '关闭此标签页',
        risk: isDirty ? 'confirm' : 'reversible',
      });

      return {
        id: tNodeId,
        kind: tabKindToUiKind(tabKind),
        label: info?.label ?? rawTabId,
        state: {
          active: isActive,
          paneActive: isPaneActive,
          ...(!['document', 'table', 'plugin'].includes(tabKind) ? { viewKind: tabKind } : {}),
          ...(info?.path ? { path: info.path } : {}),
          ...(isDirty ? { dirty: true } : {}),
          ...(tabKind === 'document' ? { mode: info?.sourceMode ? 'source' : 'wysiwyg' } : {}),
          ...(tabKind === 'calendar' && state.planAvailable !== false && state.calendarMode ? { calendarMode: state.calendarMode } : {}),
        },
        visualFallback: !!adapter.supportsVisualFallback,
        actions,
      };
    });

    const paneActions: UiActionDescriptor[] = [];
    if (!isFocusedPane) {
      paneActions.push({ name: 'focus', description: '聚焦此分屏面板', risk: 'reversible' });
    }
    if (state.workspaceId) {
      paneActions.push(
        {
          name: 'open_file',
          description: '在当前面板打开工作区文件（按相对路径匹配）',
          risk: 'reversible',
          paramsSchema: {
            type: 'object',
            additionalProperties: false,
            required: ['path'],
            properties: { path: { type: 'string' } },
          },
        },
        { name: 'create_blank_tab', description: '新建空白标签页', risk: 'reversible' },
      );
    }

    return {
      id: pId,
      kind: 'pane',
      state: {
        focused: isFocusedPane,
        tabCount: layout.tabs.length,
        ...(layout.activeId ? { activeTab: tabNodeId(layout.activeId) } : {}),
      },
      actions: paneActions,
      children: tabNodes,
    };
  }

  return {
    hostName: 'Tano Workbench',
    hostVersion: adapter.hostVersion,
    supportsVisualFallback: adapter.supportsVisualFallback,
    buildRoot() {
      paneIdByNodeId.clear();
      splitIdByNodeId.clear();
      tabIdByNodeId.clear();
      paneIdByTabId.clear();
      auxWindowIdByNodeId.clear();
      pinnedCommandByNodeId.clear();

      const state = adapter.getState();
      const mainLayoutNode = buildLayoutNode(state.layout, state, state.activePaneId);
      const modalNodes: UiTreeNode[] = state.modals.map(modal => ({
        id: `modal:${safeSegment(modal.id)}`,
        kind: 'modal',
        label: modal.label,
        visualFallback: !!adapter.supportsVisualFallback,
        actions: [{ name: 'close', description: `关闭弹窗「${modal.label}」`, risk: 'reversible' }],
      }));

      const availableCommands = state.commands.filter(cmd => cmd.available !== false);
      const commandChildren: UiTreeNode[] = availableCommands.slice(0, 40).map(cmd => ({
        id: `cmd:${safeSegment(cmd.id)}`,
        kind: 'command',
        label: cmd.label,
        state: {
          ...(cmd.category ? { category: cmd.category } : {}),
          commandId: cmd.id,
        },
        actions: [{ name: 'run', description: `执行工作台命令「${cmd.label}」`, risk: 'reversible' }],
      }));

      const headerButtons = state.sidebarHeaderButtons ?? [
        ...(state.workspaceId && adapter.openSearch ? [{ id: 'search', label: '查找文档' }] : []),
        ...(state.workspaceId && adapter.openGraph ? [{ id: 'graph', label: '关系图谱' }] : []),
        ...(adapter.openMail ? [{ id: 'mail', label: '邮箱' }] : []),
      ];
      const navItems = navigationItems(adapter, state);
      const visibleFiles = state.files.filter(f => !f.path.startsWith('.tano/'));
      const selected = state.sidebarSection || (state.context === 'home' ? 'plan' : 'repository');
      const activeSection = !state.sidebarNavItems || navItems.some(item => item.id === selected)
        || (selected === 'events' && state.planAvailable === true && state.context === 'workspace' && state.workspaceId)
        || (selected === 'files' && navItems.some(item => item.id === 'repository'))
        ? selected : '';

      const sidebarChildren: UiTreeNode[] = [];
      if (headerButtons.length) {
        sidebarChildren.push({
          id: 'sidebar:header',
          kind: 'section',
          label: '顶部快捷栏',
          children: headerButtons.map(btn => ({
            id: `sidebar:btn:${safeSegment(btn.id)}`,
            kind: 'item',
            label: btn.label,
            state: { ...(btn.active ? { active: true } : {}), buttonId: btn.id },
            actions: [{ name: 'activate', description: `点击侧栏按钮「${btn.label}」`, risk: 'reversible' }],
          })),
        });
      }
      if (navItems.length) {
        sidebarChildren.push({
          id: 'sidebar:nav',
          kind: 'section',
          label: state.context === 'home' ? '主页侧栏导航' : '侧栏分区导航',
          children: navItems.map(item => ({
            id: `sidebar:nav:${safeSegment(item.id)}`,
            kind: 'nav_item',
            label: item.label,
            state: { active: !!item.active, sectionId: item.id },
            actions: item.active
              ? []
              : [{ name: 'activate', description: `切换到侧栏「${item.label}」分区`, risk: 'reversible' }],
          })),
        });
      }

      // Active sidebar body content node for every sidebar view
      if (state.context === 'workspace' && state.workspaceId && (activeSection === 'repository' || activeSection === 'files')) {
        sidebarChildren.push({
          id: 'sidebar:files',
          kind: 'section',
          label: '工作区文件树',
          state: { entries: visibleFiles.length },
          hasMore: visibleFiles.length > 0,
          actions: [
            ...(!state.workspaceReadOnly && adapter.createNewDocument
              ? [{ name: 'new_document', description: '在当前工作区新建文档', risk: 'reversible' as const }]
              : []),
            ...(!state.workspaceReadOnly && adapter.createNewFolder
              ? [{ name: 'new_folder', description: '在当前工作区新建文件夹', risk: 'reversible' as const }]
              : []),
          ],
        });
      } else if (activeSection === 'events' || activeSection === 'plan') {
        sidebarChildren.push({
          id: 'sidebar:plan',
          kind: 'section',
          label: '计划与日历侧栏',
          state: { scope: state.context },
          actions: [{ name: 'open_calendar', description: '打开完整日历与计划视图', risk: 'reversible' }],
        });
      } else if (activeSection === 'assistant') {
        sidebarChildren.push({
          id: 'sidebar:assistant',
          kind: 'section',
          label: '同页助手侧栏',
          state: {
            opened: !!state.assistantPanel?.opened,
            busy: !!state.assistantPanel?.busy,
          },
          actions: [
            ...(adapter.setAssistantPanel
              ? [
                  { name: 'open_assistant', description: '打开同页助手面板', risk: 'reversible' as const },
                  { name: 'new_session', description: '新建同页助手会话', risk: 'reversible' as const },
                ]
              : []),
          ],
        });
      } else if (activeSection === 'plugin-views') {
        sidebarChildren.push({
          id: 'sidebar:plugins',
          kind: 'section',
          label: '插件侧栏',
          actions: [{ name: 'open_marketplace', description: '打开插件中心', risk: 'reversible' }],
        });
      } else if (activeSection === 'view:mail') {
        sidebarChildren.push({
          id: 'sidebar:mail',
          kind: 'section',
          label: '邮箱侧栏',
          actions: adapter.openMail
            ? [{ name: 'open_mail', description: '打开完整邮箱视图', risk: 'reversible' }]
            : [],
        });
      } else if (activeSection.startsWith('plugin-sidebar:')) {
        sidebarChildren.push({
          id: `sidebar:plugin:${safeSegment(activeSection.slice('plugin-sidebar:'.length))}`,
          kind: 'section',
          label: `插件自定义侧栏`,
          state: { viewKey: activeSection.slice('plugin-sidebar:'.length) },
        });
      } else if (activeSection) {
        sidebarChildren.push({
          id: `sidebar:ext:${safeSegment(activeSection)}`,
          kind: 'section',
          label: `扩展侧栏 (${activeSection})`,
          state: { viewId: activeSection },
        });
      }

      const footerButtons = state.sidebarFooterButtons ?? [
        ...(state.workspaceId && adapter.toggleWorkspaceMenu
          ? [{ id: 'workspace-switcher', label: state.workspaceName || '切换工作区' }]
          : []),
        { id: 'settings', label: '设置' },
      ];
      sidebarChildren.push({
        id: 'sidebar:footer',
        kind: 'section',
        label: '侧栏底部栏',
        ...(footerButtons.length
          ? {
              children: footerButtons.map(btn => ({
                id: `sidebar:btn:${safeSegment(btn.id)}`,
                kind: 'item',
                label: btn.label,
                actions: [{ name: 'activate', description: `点击侧栏底部按钮「${btn.label}」`, risk: 'reversible' as const }],
              })),
            }
          : {}),
      });

      const mainWindowChildren: UiTreeNode[] = [];
      if (state.context === 'home' && state.homePage && state.tabs.size === 0) {
        mainWindowChildren.push({
          id: `home:${safeSegment(state.homePage.id)}`,
          kind: 'section',
          label: state.homePage.label,
          state: {
            homeKind: state.homePage.kind,
            ...(state.homePage.kind === 'calendar' && state.calendarMode
              ? { calendarMode: state.calendarMode }
              : {}),
          },
          visualFallback: !!adapter.supportsVisualFallback,
          actions:
            state.homePage.kind === 'calendar' && adapter.setCalendarMode
              ? [
                  {
                    name: 'set_calendar_mode',
                    description: '切换主页日历视图模式（month / week / day / year / timeline）',
                    risk: 'reversible',
                    paramsSchema: {
                      type: 'object',
                      additionalProperties: false,
                      required: ['mode'],
                      properties: {
                        mode: { type: 'string', enum: ['month', 'week', 'day', 'year', 'timeline'] },
                      },
                    },
                  },
                ]
              : [],
        });
      } else {
        mainWindowChildren.push(mainLayoutNode);
      }

      const auxWindowNodes: UiTreeNode[] = (state.auxiliaryWindows ?? []).map(aux => {
        const wNodeId = `window:${safeSegment(aux.id)}`;
        auxWindowIdByNodeId.set(wNodeId, aux.id);
        return {
          id: wNodeId,
          kind: 'window',
          label: aux.title,
          state: { auxiliary: true, windowKind: aux.kind },
          actions: adapter.closeAuxiliaryWindow
            ? [{ name: 'close', description: `关闭独立窗口「${aux.title}」`, risk: 'confirm' }]
            : [],
          ...(aux.layout
            ? { children: [buildLayoutNode(aux.layout, state, aux.activePaneId ?? '')] }
            : {}),
        };
      });

      const rootChildren: UiTreeNode[] = [
        {
          id: 'sidebar',
          kind: 'sidebar',
          state: {
            open: state.sidebarOpen,
            context: state.context,
            section: activeSection,
          },
          visualFallback: !!adapter.supportsVisualFallback,
          actions: [
            {
              name: state.sidebarOpen ? 'collapse' : 'expand',
              description: state.sidebarOpen ? '收起侧边栏' : '展开侧边栏',
              risk: 'reversible',
            },
            ...(navItems.length ? [{
              name: 'switch_section',
              description: '切换至当前可用的侧边栏分区',
              risk: 'reversible' as const,
              paramsSchema: {
                type: 'object',
                additionalProperties: false,
                required: ['section'],
                properties: { section: { type: 'string', enum: navItems.map(item => item.id) } },
              },
            }] : []),
          ],
          ...(state.sidebarOpen ? { children: sidebarChildren } : {}),
        },
        {
          id: 'window:main',
          kind: 'window',
          label: '主窗口',
          visualFallback: !!adapter.supportsVisualFallback,
          children: mainWindowChildren,
        },
        ...auxWindowNodes,
      ];

      if (state.assistantPanel?.available) {
        const panel = state.assistantPanel;
        const panelActions: UiActionDescriptor[] = [];
        if (adapter.setAssistantPanel) {
          panelActions.push(
            panel.opened
              ? { name: 'close', description: '关闭同页助手面板', risk: 'reversible' }
              : { name: 'open', description: '打开同页助手面板', risk: 'reversible' },
            {
              name: 'set_display_mode',
              description: '切换同页助手显示模式（floating / sidebar / fullscreen / window）',
              risk: 'reversible',
              paramsSchema: {
                type: 'object',
                additionalProperties: false,
                required: ['mode'],
                properties: {
                  mode: { type: 'string', enum: ['floating', 'sidebar', 'fullscreen', 'window'] },
                },
              },
            },
            { name: 'new_session', description: '新建同页助手会话', risk: 'reversible' },
          );
        }
        rootChildren.push({
          id: 'assistant_panel',
          kind: 'section',
          label: '同页助手面板',
          state: {
            open: panel.opened,
            displayMode: panel.displayMode,
            busy: panel.busy,
            ...(panel.sessionTitle ? { sessionTitle: panel.sessionTitle } : {}),
          },
          visualFallback: !!adapter.supportsVisualFallback && panel.opened,
          actions: panelActions,
        });
      }

      if (
        state.statusBar &&
        (state.statusBar.safeMode ||
          state.statusBar.items.length > 0 ||
          state.statusBar.pinnedCommands.length > 0)
      ) {
        const sbChildren: UiTreeNode[] = [];
        if (state.statusBar.safeMode) {
          sbChildren.push({
            id: 'status_bar:safe-mode',
            kind: 'status',
            label: '安全模式已启用',
            state: { active: true },
            actions: adapter.exitSafeMode
              ? [{ name: 'exit_safe_mode', description: '退出安全模式', risk: 'confirm' }]
              : [],
          });
        }
        for (const pinned of state.statusBar.pinnedCommands) {
          const pId = `status_bar:cmd:${safeSegment(pinned.id)}`;
          pinnedCommandByNodeId.set(pId, pinned.command);
          sbChildren.push({
            id: pId,
            kind: 'item',
            label: pinned.label,
            state: { command: pinned.command },
            actions: adapter.runPinnedCommand
              ? [{ name: 'run', description: `执行状态栏固定命令「${pinned.label}」`, risk: 'reversible' }]
              : [],
          });
        }
        for (const item of state.statusBar.items) {
          sbChildren.push({
            id: `status_bar:plugin:${safeSegment(item.pluginId)}:${safeSegment(item.id)}`,
            kind: 'status',
            label: item.text,
            state: { pluginId: item.pluginId, ...(item.tooltip ? { tooltip: item.tooltip } : {}) },
            untrustedSource: item.pluginId,
          });
        }
        rootChildren.push({
          id: 'status_bar',
          kind: 'section',
          label: '底部状态栏',
          state: {
            safeMode: !!state.statusBar.safeMode,
            items: sbChildren.length,
          },
          children: sbChildren,
        });
      }

      rootChildren.push(
        {
          id: 'modals',
          kind: 'modal_layer',
          state: { count: modalNodes.length },
          children: modalNodes,
        },
        {
          id: 'commands',
          kind: 'commands',
          label: '命令面板',
          state: { available: availableCommands.length },
          hasMore: availableCommands.length > commandChildren.length,
          children: commandChildren,
        },
      );

      const root: UiTreeNode = {
        id: 'workbench',
        kind: 'app',
        label: state.workspaceName ? `Tano — ${state.workspaceName}` : 'Tano',
        state: {
          context: state.context,
          ...(state.theme ? { theme: state.theme } : {}),
          sidebar: state.sidebarOpen ? 'open' : 'collapsed',
          ...(state.workspaceId ? { workspaceId: state.workspaceId } : {}),
          ...(state.workspaceReadOnly ? { readOnly: true } : {}),
        },
        visualFallback: !!adapter.supportsVisualFallback,
        actions: [
          {
            name: 'switch_context',
            description: '切换工作台上下文（home 主页 / workspace 工作区）',
            risk: 'reversible',
            paramsSchema: {
              type: 'object',
              additionalProperties: false,
              required: ['context'],
              properties: { context: { type: 'string', enum: ['home', 'workspace'] } },
            },
          },
          { name: 'toggle_sidebar', description: '展开或收起侧边栏', risk: 'reversible' },
          {
            name: 'open_settings',
            description: '打开应用设置面板（可选指定设置页 ID）',
            risk: 'reversible',
            paramsSchema: {
              type: 'object',
              additionalProperties: false,
              properties: { page: { type: 'string' } },
            },
          },
          ...(state.workspaceId
            ? [
                ...(state.planAvailable !== false ? [{ name: 'open_calendar', description: '打开工作区计划/日历视图', risk: 'reversible' as const }] : []),
                { name: 'open_marketplace', description: '打开插件中心', risk: 'reversible' as const },
              ]
            : []),
        ],
        children: rootChildren,
      };

      const focusedNodeId = state.modals.length
        ? `modal:${safeSegment(state.modals[state.modals.length - 1]!.id)}`
        : state.activeTabId
          ? tabNodeId(state.activeTabId)
          : state.context === 'home' && state.homePage
            ? `home:${safeSegment(state.homePage.id)}`
            : 'workbench';

      return { root, focusedNodeId };
    },

    async executeAction(nodeId, action, args) {
      const state = adapter.getState();

      if (nodeId === 'workbench') {
        if (action === 'switch_context') {
          const ctx = args.context === 'home' ? 'home' : 'workspace';
          adapter.selectContext(ctx);
          return { message: `已切换至${ctx === 'home' ? '主页' : '工作区'}` };
        }
        if (action === 'toggle_sidebar') {
          adapter.toggleSidebar();
          return { message: state.sidebarOpen ? '已收起侧边栏' : '已展开侧边栏' };
        }
        if (action === 'open_settings') {
          adapter.openSettings(typeof args.page === 'string' ? args.page : undefined);
          return { message: '已打开设置' };
        }
        if (state.workspaceId && state.planAvailable !== false && action === 'open_calendar') {
          adapter.openCalendar();
          return { message: '已打开计划/日历视图' };
        }
        if (action === 'open_marketplace') {
          adapter.openMarketplace();
          return { message: '已打开插件中心' };
        }
      }

      if (nodeId === 'sidebar') {
        if (action === 'collapse') {
          adapter.toggleSidebar(false);
          return { message: '已收起侧边栏' };
        }
        if (action === 'expand') {
          adapter.toggleSidebar(true);
          return { message: '已展开侧边栏' };
        }
        if (action === 'switch_section' && typeof args.section === 'string') {
          if (!navigationItems(adapter, state).some(item => item.id === args.section)) throw new Error('侧栏分区不可用');
          adapter.selectSidebarSection(args.section);
          return { message: `已切换侧边栏分区：${args.section}` };
        }
      }

      if (nodeId.startsWith('sidebar:nav:') && action === 'activate') {
        const matches = navigationItems(adapter, state).filter(item => 'sidebar:nav:' + safeSegment(item.id) === nodeId);
        if (matches.length !== 1) throw new Error('侧栏分区不可用');
        const sectionId = matches[0]!.id;
        adapter.selectSidebarSection(sectionId);
        return { message: `已切换侧栏分区：${sectionId}` };
      }

      if (nodeId.startsWith('sidebar:btn:') && action === 'activate') {
        const btnId = nodeId.slice('sidebar:btn:'.length);
        if (btnId === 'search' && adapter.openSearch) {
          adapter.openSearch();
          return { message: '已打开查找文档弹窗' };
        }
        if (btnId === 'graph' && adapter.openGraph) {
          await adapter.openGraph();
          return { message: '已打开关系图谱' };
        }
        if (btnId === 'mail' && adapter.openMail) {
          adapter.openMail();
          return { message: '已打开邮箱' };
        }
        if (btnId === 'workspace-switcher' && adapter.toggleWorkspaceMenu) {
          adapter.toggleWorkspaceMenu();
          return { message: '已切换工作区菜单' };
        }
        if (btnId === 'settings') {
          adapter.openSettings();
          return { message: '已打开应用设置' };
        }
      }

      if (nodeId === 'sidebar:files') {
        if (action === 'new_document' && adapter.createNewDocument) {
          await adapter.createNewDocument();
          return { message: '已新建文档' };
        }
        if (action === 'new_folder' && adapter.createNewFolder) {
          await adapter.createNewFolder();
          return { message: '已新建文件夹' };
        }
      }

      if (state.planAvailable !== false && nodeId === 'sidebar:plan' && action === 'open_calendar') {
        adapter.openCalendar();
        return { message: '已打开计划/日历视图' };
      }

      if (nodeId === 'sidebar:plugins' && action === 'open_marketplace') {
        adapter.openMarketplace();
        return { message: '已打开插件中心' };
      }

      if (nodeId === 'sidebar:mail' && action === 'open_mail' && adapter.openMail) {
        adapter.openMail();
        return { message: '已打开邮箱' };
      }

      if (nodeId === 'sidebar:assistant' && adapter.setAssistantPanel) {
        if (action === 'open_assistant') {
          adapter.setAssistantPanel('open');
          return { message: '已打开同页助手面板' };
        }
        if (action === 'new_session') {
          adapter.setAssistantPanel('new_session');
          return { message: '已新建同页助手会话' };
        }
      }

      if (nodeId === 'assistant_panel' && adapter.setAssistantPanel) {
        if (action === 'open') {
          adapter.setAssistantPanel('open');
          return { message: '已打开同页助手面板' };
        }
        if (action === 'close') {
          adapter.setAssistantPanel('close');
          return { message: '已关闭同页助手面板' };
        }
        if (action === 'new_session') {
          adapter.setAssistantPanel('new_session');
          return { message: '已新建同页助手会话' };
        }
        if (action === 'set_display_mode' && typeof args.mode === 'string') {
          adapter.setAssistantPanel('open', args.mode);
          return { message: `已切换同页助手显示模式为 ${args.mode}` };
        }
      }

      if (state.planAvailable !== false && nodeId.startsWith('home:') && action === 'set_calendar_mode' && typeof args.mode === 'string' && adapter.setCalendarMode) {
        adapter.setCalendarMode(args.mode);
        return { message: `已切换主页日历模式为 ${args.mode}` };
      }

      if (nodeId === 'status_bar:safe-mode' && action === 'exit_safe_mode' && adapter.exitSafeMode) {
        adapter.exitSafeMode();
        return { message: '已退出安全模式' };
      }

      const pinnedCmd = pinnedCommandByNodeId.get(nodeId);
      if (pinnedCmd && action === 'run' && adapter.runPinnedCommand) {
        await adapter.runPinnedCommand(pinnedCmd);
        return { message: `已执行固定命令 ${pinnedCmd}` };
      }

      const auxWinId = auxWindowIdByNodeId.get(nodeId);
      if (auxWinId && action === 'close' && adapter.closeAuxiliaryWindow) {
        await adapter.closeAuxiliaryWindow(auxWinId);
        return { message: `已关闭独立窗口 ${auxWinId}` };
      }

      const rawSplitId = splitIdByNodeId.get(nodeId);
      if (rawSplitId && action === 'resize') {
        const ratio = Number(args.ratio);
        if (!Number.isFinite(ratio) || ratio < 0.15 || ratio > 0.85) {
          throw new UiTreeError('invalid_args', '分屏比例 ratio 必须在 0.15 到 0.85 之间');
        }
        adapter.resizeSplit(rawSplitId, ratio);
        return { message: `已调整分屏比例为 ${ratio.toFixed(2)}` };
      }

      const rawPaneId = paneIdByNodeId.get(nodeId);
      if (rawPaneId) {
        if (action === 'focus') {
          adapter.focusPane(rawPaneId);
          return { message: `已聚焦面板 ${rawPaneId}` };
        }
        if (action === 'create_blank_tab') {
          adapter.focusPane(rawPaneId);
          adapter.createBlankTab();
          return { message: '已新建空白标签页' };
        }
        if (action === 'open_file' && typeof args.path === 'string') {
          const needle = args.path.trim().replace(/\\/g, '/').replace(/^\/+/, '');
          const match = state.files.find(
            f => f.kind === 'file' && f.path.replace(/\\/g, '/') === needle,
          );
          if (!match) {
            throw new UiTreeError('node_not_found', `工作区中未找到文件：${needle}`);
          }
          adapter.focusPane(rawPaneId);
          await adapter.openFile(match);
          return { message: `已打开文件 ${match.path}` };
        }
      }

      const rawTabId = tabIdByNodeId.get(nodeId);
      if (rawTabId) {
        const currentPaneId = paneIdByTabId.get(rawTabId) ?? state.activePaneId;
        if (action === 'activate') {
          adapter.activateTab(rawTabId);
          return { message: `已切换到标签页 ${state.tabs.get(rawTabId)?.label ?? rawTabId}` };
        }
        if (action === 'close') {
          await adapter.closeTab(rawTabId);
          return { message: `已关闭标签页 ${state.tabs.get(rawTabId)?.label ?? rawTabId}` };
        }
        if (action === 'save') {
          await adapter.saveTab(rawTabId);
          return { message: `已保存标签页 ${state.tabs.get(rawTabId)?.label ?? rawTabId}` };
        }
        if (action === 'toggle_source_mode') {
          const current = !!state.tabs.get(rawTabId)?.sourceMode;
          adapter.setTabSourceMode(rawTabId, !current);
          return { message: !current ? '已切换至源码模式' : '已切换至所见即所得模式' };
        }
        if (state.planAvailable !== false && action === 'set_calendar_mode' && typeof args.mode === 'string' && adapter.setCalendarMode) {
          adapter.activateTab(rawTabId);
          adapter.setCalendarMode(args.mode);
          return { message: `已切换日历模式为 ${args.mode}` };
        }
        if (action === 'split_right') {
          adapter.dockTab(rawTabId, currentPaneId, 'right');
          return { message: '已将标签页向右分屏' };
        }
        if (action === 'split_bottom') {
          adapter.dockTab(rawTabId, currentPaneId, 'bottom');
          return { message: '已将标签页向下分屏' };
        }
        if (action === 'move_to_pane' && typeof args.targetPaneId === 'string') {
          const targetRaw =
            paneIdByNodeId.get(args.targetPaneId) ??
            args.targetPaneId.replace(/^pane:/, '');
          const side = (typeof args.side === 'string' ? args.side : 'center') as DockSide;
          adapter.dockTab(rawTabId, targetRaw, side);
          return { message: `已将标签页移动到面板 ${targetRaw}` };
        }
      }

      if (nodeId.startsWith('modal:') && action === 'close') {
        const modalId = nodeId.slice('modal:'.length);
        adapter.closeModal(modalId);
        return { message: `已关闭弹窗 ${modalId}` };
      }

      if (nodeId.startsWith('cmd:') && action === 'run') {
        const cmdId = nodeId.slice('cmd:'.length);
        const cmd = state.commands.find(
          item => item.available !== false && safeSegment(item.id) === cmdId,
        );
        if (!cmd) {
          throw new UiTreeError('node_not_found', `未找到可用命令：${cmdId}`);
        }
        await cmd.run();
        return { message: `已执行命令「${cmd.label}」` };
      }

      throw new UiTreeError('action_not_supported', `节点 ${nodeId} 不支持动作 ${action}`);
    },
  };
}
