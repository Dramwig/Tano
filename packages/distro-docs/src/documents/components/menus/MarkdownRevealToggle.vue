<script setup lang="ts">
import { t } from '@tano.page/workbench/i18n/i18n';
import { shortcutAriaLabel, shortcutKeys } from '@tano.page/workbench/shell/navigation/shortcuts';
import type { ShortcutBinding } from '@tano.page/workbench/shell/navigation/shortcuts';

defineProps<{ modelValue: boolean; source: boolean; shortcut?: ShortcutBinding }>();
defineEmits<{ 'update:modelValue': [value: boolean] }>();
</script>

<template>
  <button
    type="button"
    class="icon-button markdown-reveal-toggle"
    :aria-label="t('光标展开源码')"
    :aria-pressed="modelValue"
    :aria-keyshortcuts="shortcutAriaLabel(shortcut) || undefined"
    :data-tooltip-shortcut="shortcutKeys(shortcut)[0]"
    :disabled="source"
    :data-tooltip="source
      ? t('当前为完整源码模式；返回编辑后可切换光标展开源码')
      : modelValue
        ? t('光标展开源码：已开启，点击关闭')
        : t('光标展开源码：已关闭，点击开启')"
    @mousedown.prevent
    @click="$emit('update:modelValue', !modelValue)"
  >
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
      <path d="m6 8-4 4 4 4M18 8l4 4-4 4M10 4h4M10 20h4" />
      <path v-if="modelValue" d="M12 4v16" />
      <path v-else d="M12 4v5M12 15v5M3 3l18 18" />
    </svg>
  </button>
</template>
