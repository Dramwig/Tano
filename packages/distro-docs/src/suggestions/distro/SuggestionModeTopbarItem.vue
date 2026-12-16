<script setup lang="ts">
// SPDX-License-Identifier: Apache-2.0
import { inject, toRefs } from 'vue';
import { MessageSquareDiff, X } from 'lucide-vue-next';
import { t } from '@tano.page/workbench/i18n/i18n';
import { workbenchDocumentsKey } from '@tano.page/workbench/shell/workbench-context';
import type { OpenDocument } from '@tano.page/workspace/stores/workspace-types';
import { useSuggestionStore } from '../store';

defineOptions({ inheritAttrs: false });
defineProps<{ active?: OpenDocument }>();

const documents = inject(workbenchDocumentsKey);
if (!documents) throw new Error('Workbench context is required');
const { editing, suggestionModeBusy, toggleSuggestionMode } = toRefs(documents);
const suggestions = useSuggestionStore();
</script>

<template>
  <div
    v-if="active && active.format !== 'code' && suggestions.get(active.id)?.mode && !editing.isManaging(active.id)"
    class="suggestion-mode-badge"
    role="status"
    :aria-label="t('建议模式已开启')"
  >
    <MessageSquareDiff :size="14" /><span>{{ t('建议模式') }}</span>
    <button
      type="button"
      :aria-label="t('退出建议模式')"
      :data-tooltip="t('退出建议模式')"
      :disabled="suggestionModeBusy || suggestions.get(active.id)?.reviewing"
      @click="toggleSuggestionMode(active.id)"
    >
      <X :size="14" />
    </button>
  </div>
</template>
