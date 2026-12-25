// SPDX-License-Identifier: Apache-2.0
import { defineAsyncComponent, watch } from 'vue';
import { EDITOR_INPUT_RULES_CAPABILITY, parsePluginInputRules } from '@tano.page/protocol';
import { appearanceText } from '@tano.page/workbench/appearance/frontmatter-text';
import { t } from '@tano.page/workbench/i18n';
import { useWorkbenchContributions, type FactoryContributionDefinition } from '@tano.page/workbench/distro';
import { loadingComponent } from '@tano.page/workbench/loading-component';
import { createDocumentOutlineProvider } from './document-provider';
import DocumentComments from '../components/review/DocumentComments.vue';
import DocumentInspector from '../components/DocumentInspector.vue';
import DocumentLoading from '../components/DocumentLoading.vue';
import DocumentStatus from '@tano.page/workspace/documents/components/DocumentStatus.vue';
import EmptyEditor from '../components/EmptyEditor.vue';
import DocumentActionMenu from '../components/menus/DocumentActionMenu.vue';
import { createDocumentFavicon } from '../document-favicon';
import { createMarkdownEditorCommands } from './commands';
import {
  buildInputRuleSettingsContributions,
  createEditorInputRulesRegistry,
  describeEditorInputRulesConfig,
  EDITOR_INPUT_RULES_CONFIG_SCHEMA,
  migrateLegacyChineseInputPreferences,
  parseEditorInputRulesConfig,
  registerEditorInputRulesRegistry,
  resolveEditorInputRulesRegistry,
  validateEditorInputRulesConfig,
} from './input-rules';
import MarkdownEditorTopbarTools from './MarkdownEditorTopbarTools.vue';
import MarkdownPane from './MarkdownPane.vue';
import { createMarkdownSettingsContributions } from './settings';

const CapabilityExample = defineAsyncComponent(() => import('../../workspace/components/CapabilityExample.vue'));
const BlockExample = defineAsyncComponent(() => import('../../settings/components/examples/BlockExample.vue'));
const SettingExample = defineAsyncComponent(() => import('../../settings/components/examples/SettingExample.vue'));
const DiffDialog = defineAsyncComponent(() => import('../components/review/DiffDialog.vue'));
const DocumentHistoryPanel = loadingComponent(
  () => import('../components/review/DocumentHistoryPanel.vue'),
  'document',
);

export const markdownEditorContribution: FactoryContributionDefinition = {
  id: 'editor.markdown',
  provides: [EDITOR_INPUT_RULES_CAPABILITY],
  create: ({ pinia, store }) => ({
    ...createMarkdownSettingsContributions(store),
    services: [{
      id: 'editor-input-rules',
      bindDeclarativeRules(moduleId, moduleName, origin, rawRules) {
        const inputRegistry = resolveEditorInputRulesRegistry(pinia);
        if (!inputRegistry || inputRegistry.getProvider(moduleId)) return;
        return inputRegistry.registerProvider({
          moduleId,
          moduleName,
          origin,
          rules: parsePluginInputRules(rawRules),
        });
      },
      async bindFallbackChineseInput() {
        const {
          CHINESE_INPUT_MODULE_ID,
          CHINESE_INPUT_MODULE_NAME,
          factoryChineseInputRules,
        } = await import('./chinese-input-module');
        const inputRegistry = resolveEditorInputRulesRegistry(pinia);
        if (!inputRegistry || inputRegistry.getProvider(CHINESE_INPUT_MODULE_ID)) return;
        return inputRegistry.registerProvider({
          moduleId: CHINESE_INPUT_MODULE_ID,
          moduleName: CHINESE_INPUT_MODULE_NAME,
          origin: 'factory',
          rules: factoryChineseInputRules,
        });
      },
    }],
    fileHandlers: [{
      id: 'editor.markdown',
      component: MarkdownPane,
      matches: ({ document }) => !!document,
      async refresh({ document }) {
        if (document) await store.refreshDocument?.(document.id);
      },
    }],
    regions: [
      { id: 'document-comments', component: DocumentComments },
      { id: 'document-inspector', component: DocumentInspector },
      { id: 'document-loading', component: DocumentLoading },
      { id: 'empty-editor', component: EmptyEditor },
      { id: 'editor-tools', component: MarkdownEditorTopbarTools },
      { id: 'capability-example', component: CapabilityExample },
      { id: 'block-example', component: BlockExample },
      { id: 'setting-example', component: SettingExample },
      { id: 'diff-dialog', component: DiffDialog },
      { id: 'document-history-panel', component: DocumentHistoryPanel },
    ],
    viewStatusItems: [
      { id: 'document-status', component: DocumentStatus },
    ],
    viewActionItems: [
      // Label-only entries name toggles rendered by the markdown editor tools.
      { id: 'markdown-reveal', get label() { return t('光标展开源码'); }, matches: ({ document }) => !!document },
      { id: 'source-mode', get label() { return t('源码模式'); }, matches: ({ document }) => !!document },
      {
        id: 'document-actions',
        component: DocumentActionMenu,
        // Low-frequency overflow menu: sorts after the other view actions.
        order: 100,
        matches: ({ document }) => !!document,
      },
    ],
    commandSources: [{ id: 'editor.markdown', setup: createMarkdownEditorCommands }],
    uiTreeProviders: [{
      id: 'document-outline',
      create: deps => createDocumentOutlineProvider({
        getDocumentContent: tabId => deps.store.tabs.find(tab => tab.id === tabId)?.document?.content,
        isActiveTab: tabId => deps.store.activeId === tabId,
        activateTab: tabId => { deps.store.activeId = tabId; },
        jumpToHeading: index => { deps.jumpToHeading?.(index); },
      }),
    }],
  }),
  activate: ({ pinia, store, native }, moduleCtx) => {
    let stopFavicon: (() => void) | undefined;
    if (!native && typeof document !== 'undefined') {
      const favicon = createDocumentFavicon();
      const stopWatch = watch(
        () => (store.workspace && store.active ? appearanceText(store.active.content, 'icon') : ''),
        (value) => { void favicon.update(value); },
        { immediate: true },
      );
      stopFavicon = () => {
        stopWatch();
        favicon.dispose();
      };
    }
    const inputRulesRegistry = createEditorInputRulesRegistry();
    migrateLegacyChineseInputPreferences(inputRulesRegistry);
    const detachRegistry = registerEditorInputRulesRegistry(pinia, inputRulesRegistry);

    const contributions = useWorkbenchContributions(pinia);
    let withdrawRuleSettings: (() => Promise<void>) | undefined;
    const syncRuleSettings = () => {
      void withdrawRuleSettings?.().catch(() => {});
      withdrawRuleSettings = undefined;
      const { sections, settings } = buildInputRuleSettingsContributions(inputRulesRegistry);
      if (!sections.length && !settings.length) return;
      withdrawRuleSettings = contributions.register(
        {
          id: 'editor.input-rules.settings',
          contributions: {
            settingSections: sections,
            settings,
          },
        },
        true,
      );
    };
    const unsubscribeRegistry = inputRulesRegistry.onDidChange(syncRuleSettings);
    syncRuleSettings();

    moduleCtx?.provide(
      EDITOR_INPUT_RULES_CAPABILITY,
      {
        listRules: () => inputRulesRegistry.resolveRules().active,
        listConflicts: () => inputRulesRegistry.resolveRules().conflicts,
      },
      {
        reads: ['listRules', 'listConflicts'],
        sandbox: {
          enabled: true,
          approvalSummary: '只读查询已启用的编辑器输入规则与冲突列表',
          invoke: () => {
            const resolved = inputRulesRegistry.resolveRules();
            return {
              active: resolved.active.map((rule) => ({ ...rule })),
              conflicts: resolved.conflicts.map((conflict) => ({
                input: conflict.input,
                reason: conflict.reason,
                rules: conflict.rules.map((p) => ({ ...p, editors: [...p.editors] })),
              })),
            };
          },
        },
        documentation: {
          description: '声明式编辑器输入规则注册与只读查询（纯数据，由编辑器同步执行）',
          configSchema: EDITOR_INPUT_RULES_CONFIG_SCHEMA,
        },
        binding: {
          validate: (config) => validateEditorInputRulesConfig(config),
          describe: (config) => describeEditorInputRulesConfig(config),
          bind: (moduleId, config) => {
            const parsed = parseEditorInputRulesConfig(config);
            return inputRulesRegistry.registerProvider({
              moduleId,
              moduleName: parsed.moduleName ?? moduleId,
              origin: 'user',
              rules: parsed.rules,
            });
          },
        },
      },
    );

    return () => {
      stopFavicon?.();
      unsubscribeRegistry();
      void withdrawRuleSettings?.().catch(() => {});
      detachRegistry();
    };
  },
};
