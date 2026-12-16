// SPDX-License-Identifier: Apache-2.0
import { computed } from 'vue';
import type { Pinia } from 'pinia';
import { defaultSelectionContext } from '@tano.page/editor/selection-context';
import { t } from '@tano.page/workbench/i18n/i18n';
import { editorPaletteCommands, type WorkbenchCommand } from '@tano.page/workbench/shell/navigation/command-palette';
import type { WorkbenchCommandsDeps } from '@tano.page/workbench/shell/navigation/use-workbench-commands';
import type { WorkbenchContributionRegistry } from '@tano.page/workbench/shell/contributions/registry';

export function createMarkdownEditorCommands(
  deps: WorkbenchCommandsDeps,
  _pinia: Pinia,
  contributions: WorkbenchContributionRegistry,
) {
  const {
    store,
    editing,
    shortcuts,
    editorReadonly,
    source,
    revealMarkdown,
    showOutline,
    editor,
    paneSelections,
  } = deps;
  const active = computed(() => store.active);

  return computed<WorkbenchCommand[]>(() => {
    const hasDocument = !!active.value && !!contributions.get('fileHandlers', 'editor.markdown');
    const standardEditor = hasDocument && !editing.active && !editing.activeBusy;
    const editable = standardEditor && !editorReadonly.value && !active.value?.missing;
    return [
      ...editorPaletteCommands({
        editable: editable && !!editor.value,
        source: source.value,
        context: paneSelections[store.activePaneId] ?? defaultSelectionContext,
        features: store.capabilities.features,
        run: (name, value) => editor.value?.command(name, value),
      }),
      {
        id: 'workbench.source',
        category: t('视图'),
        label: source.value ? t('返回可视化编辑') : t('切换源码模式'),
        shortcut: shortcuts.value.toggleSource,
        available: standardEditor,
        keywords: 'Markdown source',
        run: () => {
          source.value = !source.value;
        },
      },
      {
        id: 'workbench.markdown-reveal',
        category: t('视图'),
        get label() {
          return t('光标展开源码');
        },
        shortcut: shortcuts.value.toggleMarkdownReveal,
        available: standardEditor && !source.value,
        keywords: 'Markdown source cursor',
        run: () => {
          revealMarkdown.value = !revealMarkdown.value;
        },
      },
      {
        id: 'workbench.outline',
        category: t('视图'),
        label: showOutline.value ? t('隐藏文档目录') : t('显示文档目录'),
        available: hasDocument,
        keywords: t('大纲'),
        run: () => {
          showOutline.value = !showOutline.value;
        },
      },
    ];
  });
}
