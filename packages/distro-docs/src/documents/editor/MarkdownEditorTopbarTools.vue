<script setup lang="ts">
import { inject, toRefs } from 'vue';
import type { WorkspacePane } from '@tano.page/protocol';
import { t } from '@tano.page/workbench/i18n/i18n';
import { shortcutAriaLabel, shortcutKeys } from '@tano.page/workbench/shell/navigation/shortcuts';
import {
  workbenchDocumentsKey,
  workbenchPrefsKey,
  workbenchShellKey,
} from '@tano.page/workbench/shell/workbench-context';
import type { OpenDocument } from '@tano.page/workspace/stores/workspace-types';
import MarkdownRevealToggle from '../components/menus/MarkdownRevealToggle.vue';
import SourceCodeIcon from '../components/menus/SourceCodeIcon.vue';

defineProps<{
  pane: WorkspacePane;
  active: OpenDocument;
  isVisible: (id: string) => boolean;
}>();

const shell = inject(workbenchShellKey);
const prefs = inject(workbenchPrefsKey);
const documents = inject(workbenchDocumentsKey);
if (!shell || !prefs || !documents) throw new Error('Workbench context is required');

const { store, documentToolItems } = toRefs(shell);
const { shortcuts, revealMarkdown } = toRefs(prefs);
const { editing, paneSource, setPaneSource } = toRefs(documents);
</script>

<template>
  <div
    v-if="active.format !== 'code' && documentToolItems.some((item) => isVisible(item.id))"
    class="document-tool-buttons"
  >
    <MarkdownRevealToggle
      v-if="isVisible('markdown-reveal')"
      v-model="revealMarkdown"
      :source="paneSource(pane.activeId)"
      :shortcut="shortcuts.toggleMarkdownReveal"
    />
    <button
      v-if="isVisible('source-mode')"
      type="button"
      class="icon-button source-mode-button"
      :class="{ active: paneSource(pane.activeId) }"
      :disabled="
        editing.isManaging(pane.activeId) ||
        (pane.id === store.activePaneId && editing.activeBusy)
      "
      :aria-label="paneSource(pane.activeId) ? t('返回编辑') : t('切换源码模式')"
      :aria-pressed="paneSource(pane.activeId)"
      :aria-keyshortcuts="shortcutAriaLabel(shortcuts.toggleSource) || undefined"
      :data-tooltip-shortcut="shortcutKeys(shortcuts.toggleSource)[0]"
      :data-tooltip="
        editing.isManaging(pane.activeId)
          ? t('当前编辑扩展不支持切换源码模式')
          : paneSource(pane.activeId)
            ? t('返回编辑')
            : t('切换源码模式')
      "
      @click="setPaneSource(pane.activeId, !paneSource(pane.activeId))"
    >
      <SourceCodeIcon :size="17" :off="!paneSource(pane.activeId)" />
    </button>
  </div>
</template>
