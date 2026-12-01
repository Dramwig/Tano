import { defineAsyncComponent } from 'vue';
import MarkdownEditorSkeleton from '../documents/components/MarkdownEditorSkeleton.vue';
import { preloadableAsyncComponent, preloadSettingsPage } from '../settings/settings-pages';
import { readSettingsPage } from '../settings/settings-preference';
import { loadingComponent } from './loading-component';

// Keep the document layout mounted while only the editor implementation loads.
export const MarkdownEditor = defineAsyncComponent({
  loader: () => import('@tano/editor'),
  delay: 0,
  loadingComponent: MarkdownEditorSkeleton,
});
export const CalloutIconPicker = defineAsyncComponent(
  () => import('../documents/components/menus/CalloutIconPicker.vue'),
);
export const SourceEditor = loadingComponent(() => import('@tano/editor/source-editor'), 'editor');
export const CodeEditor = loadingComponent(() => import('@tano/editor/code-editor'), 'editor');
export const ImportPanel = defineAsyncComponent(() => import('../workspace/components/ImportPanel.vue'));
export const TemplateLibrary = loadingComponent(
  () => import('../workspace/components/TemplateLibrary.vue'),
  'document',
);
// Discussion and annotation surfaces decide their own visibility and loading state.
export const DocumentComments = defineAsyncComponent(
  () => import('../documents/components/review/DocumentComments.vue'),
);
export const SelectionTodoDialog = defineAsyncComponent(
  () => import('../plans/components/SelectionTodoDialog.vue'),
);
export const RelationGraph = loadingComponent(
  () => import('../objects/components/RelationGraph.vue'),
  'document',
);
export const EditorTools = defineAsyncComponent(() => import('./components/toolbar/EditorTools.vue'));
export const DocumentHistoryPanel = loadingComponent(
  () => import('../documents/components/review/DocumentHistoryPanel.vue'),
  'document',
);
export const AgentPanel = loadingComponent(() => import('../assistant/components/AgentPanel.vue'));
// The panel owns its placement (Teleport for floating/fullscreen). A generic
// loading skeleton here would enter the pane's flex row and shrink the editor
// on the first open, then disappear when the panel teleports out.
const assistantMarkdownEditorEntry = preloadableAsyncComponent(() => import('@tano/editor'));
export const AssistantMarkdownEditor = assistantMarkdownEditorEntry.component;
export function preloadAssistantMarkdownEditor(): Promise<void> {
  return assistantMarkdownEditorEntry.preload().then(
    () => undefined,
    () => undefined,
  );
}
const assistantPanelEntry = preloadableAsyncComponent(
  () => import('../assistant/components/AssistantPanel.vue'),
);
export const AssistantPanel = assistantPanelEntry.component;
export function preloadAssistantPanel(): Promise<void> {
  return Promise.all([
    assistantPanelEntry.preload().then(
      () => undefined,
      () => undefined,
    ),
    preloadAssistantMarkdownEditor(),
  ]).then(() => undefined);
}
export const DiffDialog = defineAsyncComponent(() => import('../documents/components/review/DiffDialog.vue'));
export const MobileRecycle = defineAsyncComponent(() => import('./components/MobileRecycle.vue'));
const settingsPanelEntry = preloadableAsyncComponent(
  () => import('../settings/components/SettingsPanel.vue'),
);
export const SettingsPanel = settingsPanelEntry.component;
export function preloadSettingsPanel(pageId?: string): Promise<void> {
  return Promise.all([
    settingsPanelEntry.preload().then(
      () => undefined,
      () => undefined,
    ),
    preloadSettingsPage(pageId ?? readSettingsPage()),
  ]).then(() => undefined);
}
export const ObjectDetailModal = defineAsyncComponent(
  () => import('../objects/components/ObjectDetailModal.vue'),
);
export const PlanArchiveDialog = defineAsyncComponent(
  () => import('../plans/components/PlanArchiveDialog.vue'),
);
export const PlanConnectionsDialog = defineAsyncComponent(
  () => import('../plans/components/PlanConnectionsDialog.vue'),
);
export const PlanDetailPanel = defineAsyncComponent(
  () => import('../plans/components/PlanDetailPanel.vue'),
);
export const SidebarPlan = loadingComponent(() => import('../plans/components/SidebarPlan.vue'), 'tree');
export const SidebarAssistant = loadingComponent(
  () => import('../assistant/components/SidebarAssistant.vue'),
);
export const InlineAssistantInput = defineAsyncComponent(
  () => import('../assistant/components/InlineAssistantInput.vue'),
);
export const CalendarView = loadingComponent(
  () => import('../plans/components/calendar/CalendarView.vue'),
  'document',
);
export const MailWorkspaceView = loadingComponent(
  () => import('../mail/components/MailWorkspaceView.vue'),
  'document',
);
export const SidebarMail = loadingComponent(
  () => import('../mail/components/SidebarMail.vue'),
  'tree',
);
export const DataTablePage = loadingComponent(
  () => import('../data-tables/components/DataTablePage.vue'),
  'spreadsheet',
);
export const PluginInstaller = defineAsyncComponent(
  () => import('../plugins/components/center/PluginInstaller.vue'),
);
export const SshConnectModal = defineAsyncComponent(
  () => import('../ssh/components/SshConnectModal.vue'),
);
export const SshAuthPromptModal = defineAsyncComponent(
  () => import('../ssh/components/SshAuthPromptModal.vue'),
);
export const SettingsSshPage = defineAsyncComponent(
  () => import('../ssh/components/SettingsSshPage.vue'),
);
