// SPDX-License-Identifier: Apache-2.0
import { EDITOR_INPUT_RULES_CAPABILITY } from '@tano/protocol';
import { isFeatureEnabled } from '../../features';
import { t } from '../../i18n/i18n';
import { useWorkbenchContributions, type FactoryContributionDefinition } from '../../shell/contributions';
import { createDocumentOutlineProvider } from '../../ui-tree/providers/document-provider';
import DocumentInspector from '../components/DocumentInspector.vue';
import { createMarkdownEditorCommands } from './commands';
import {
  buildInputRuleSettingsContributions,
  createEditorInputRulesRegistry,
  describeEditorInputRulesConfig,
  EDITOR_INPUT_RULES_CONFIG_SCHEMA,
  migrateLegacyChineseInputPreferences,
  parseEditorInputRulesConfig,
  registerEditorInputRulesRegistry,
  validateEditorInputRulesConfig,
} from './input-rules';
import MarkdownEditorTopbarTools from './MarkdownEditorTopbarTools.vue';
import MarkdownPane from './MarkdownPane.vue';
import { createMarkdownSettingsContributions } from './settings';

export const markdownEditorContribution: FactoryContributionDefinition = {
  id: 'editor.markdown',
  provides: [EDITOR_INPUT_RULES_CAPABILITY],
  create: ({ store }) => ({
    ...createMarkdownSettingsContributions(store),
    fileHandlers: [{
      id: 'editor.markdown',
      component: MarkdownPane,
      matches: ({ document }) => !!document,
    }],
    regions: [
      { id: 'document-inspector', component: DocumentInspector },
      { id: 'editor-tools', component: MarkdownEditorTopbarTools },
    ],
    documentToolItems: [
      { id: 'markdown-reveal', get label() { return t('光标展开源码'); } },
      { id: 'source-mode', get label() { return t('源码模式'); } },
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
  activate: ({ pinia }, moduleCtx) => {
    const inputRulesRegistry = createEditorInputRulesRegistry();
    migrateLegacyChineseInputPreferences(inputRulesRegistry);
    const detachRegistry = registerEditorInputRulesRegistry(pinia, inputRulesRegistry);

    const contributions = useWorkbenchContributions(pinia);
    let withdrawRuleSettings: (() => Promise<void>) | undefined;
    const syncRuleSettings = () => {
      void withdrawRuleSettings?.().catch(() => {});
      withdrawRuleSettings = undefined;
      if (!isFeatureEnabled('editorInputRules')) return;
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
      unsubscribeRegistry();
      void withdrawRuleSettings?.().catch(() => {});
      detachRegistry();
    };
  },
};
