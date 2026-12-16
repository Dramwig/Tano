<script setup lang="ts">
import { t } from '@tano.page/workbench/i18n/i18n';
import { computed } from 'vue';
import { markdownDiff } from '@tano.page/markdown';
const props = withDefaults(
  defineProps<{ before: string; after: string; beforeLabel?: string; afterLabel?: string; compact?: boolean }>(),
  { get beforeLabel() { return t('修改前'); }, get afterLabel() { return t('修改后'); }, compact: false },
);
const diff = computed(() => markdownDiff(props.before, props.after));
</script>
<template>
  <section class="change-diff" :class="{ 'is-compact': compact }" :aria-label="t('修改差异')">
    <div v-if="!compact" class="diff-summary">
      <span>{{ beforeLabel }} → {{ afterLabel }}</span
      ><span v-if="!diff.limited"
        ><b class="diff-add">+{{ diff.added }}</b> /
        <b class="diff-remove">−{{ diff.removed }}</b></span
      >
    </div>
    <p v-if="diff.limited" class="panel-hint">
      {{ t('内容过大或差异过于复杂，请查看原文。为保持界面响应，此处不展开逐行差异。') }}
    </p>
    <p v-else-if="before === after" class="panel-hint">{{ t('内容相同。') }}</p>
    <div v-else class="diff-lines panel-scrollbar" tabindex="0" :aria-label="t('逐行差异，可滚动')">
      <div v-for="(row, index) in diff.rows" :key="index" class="diff-line" :class="row.kind">
        <span v-if="row.kind === 'omitted'" class="diff-omitted">{{ row.text }}</span>
        <template v-else>
          <span class="diff-number" aria-hidden="true">{{ row.after ?? '' }}</span>
          <code class="diff-code">{{ row.text }}</code>
        </template>
      </div>
    </div>
  </section>
</template>
