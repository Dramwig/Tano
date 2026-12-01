<script setup lang="ts">
import { CornerDownLeft, ListOrdered, Pencil, Play, X } from 'lucide-vue-next';
import { t } from '../../i18n/i18n';
import { queuedMessagePreview, type AssistantQueuedMessage } from '../composer/message-queue';

defineProps<{
  items: readonly AssistantQueuedMessage[];
  busy: boolean;
  disabled?: boolean;
}>();

defineEmits<{
  steer: [id: string];
  edit: [id: string];
  remove: [id: string];
  resume: [];
  clear: [];
}>();

function contextSummary(item: AssistantQueuedMessage): string {
  const parts: string[] = [];
  const refs = item.files.length + item.pluginContextKeys.length;
  if (refs > 0) parts.push(t('{0} 引用', [refs]));
  if (item.attachments.length > 0) parts.push(t('{0} 附件', [item.attachments.length]));
  return parts.join(' · ');
}
</script>

<template>
  <section
    v-if="items.length"
    class="assistant-queue-tray"
    :aria-label="t('待发送队列')"
  >
    <header class="assistant-queue-header">
      <span class="assistant-queue-title">
        <ListOrdered :size="13" aria-hidden="true" />
        <span>{{ t('待发送队列') }}</span>
        <span class="assistant-queue-count">{{ items.length }}</span>
        <span v-if="!busy" class="assistant-queue-paused">{{ t('已暂停') }}</span>
      </span>
      <div class="assistant-queue-header-actions">
        <button
          v-if="!busy"
          type="button"
          class="assistant-queue-text-btn assistant-queue-resume"
          :disabled="disabled"
          @click="$emit('resume')"
        >
          <Play :size="11" aria-hidden="true" />
          <span>{{ t('继续发送') }}</span>
        </button>
        <button
          type="button"
          class="assistant-queue-text-btn"
          :disabled="disabled"
          @click="$emit('clear')"
        >
          {{ t('清空') }}
        </button>
      </div>
    </header>
    <ul class="assistant-queue-list panel-scrollbar">
      <li
        v-for="(item, index) in items"
        :key="item.id"
        class="assistant-queue-item"
        :data-queued-id="item.id"
      >
        <span class="assistant-queue-index" aria-hidden="true">{{ index + 1 }}</span>
        <button
          type="button"
          class="assistant-queue-preview"
          :disabled="disabled"
          :title="item.prompt || queuedMessagePreview(item)"
          @click="$emit('edit', item.id)"
        >
          <span class="assistant-queue-text">{{ queuedMessagePreview(item) }}</span>
          <small v-if="contextSummary(item)" class="assistant-queue-meta">{{ contextSummary(item) }}</small>
        </button>
        <div class="assistant-queue-actions">
          <button
            type="button"
            class="icon-button assistant-queue-action"
            :disabled="disabled"
            :aria-label="busy ? t('中断当前生成并立即发送') : t('立即发送')"
            :data-tooltip="busy ? t('中断当前生成并立即发送') : t('立即发送')"
            @click="$emit('steer', item.id)"
          >
            <CornerDownLeft :size="13" />
          </button>
          <button
            type="button"
            class="icon-button assistant-queue-action"
            :disabled="disabled"
            :aria-label="t('编辑这条消息')"
            :data-tooltip="t('编辑')"
            @click="$emit('edit', item.id)"
          >
            <Pencil :size="13" />
          </button>
          <button
            type="button"
            class="icon-button assistant-queue-action"
            :disabled="disabled"
            :aria-label="t('从队列移除')"
            :data-tooltip="t('移除')"
            @click="$emit('remove', item.id)"
          >
            <X :size="13" />
          </button>
        </div>
      </li>
    </ul>
  </section>
</template>

<style scoped>
@layer components {
.assistant-queue-tray {
  margin: 0 12px -1px;
  border: 1px solid color-mix(in srgb, var(--line) 75%, var(--paper));
  border-bottom: 0;
  border-radius: 14px 14px 0 0;
  background: color-mix(in srgb, var(--surface) 72%, var(--paper));
  overflow: hidden;
}

.assistant-queue-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px 5px 12px;
  border-bottom: 1px solid color-mix(in srgb, var(--line) 55%, transparent);
  font-size: 11px;
  color: var(--muted);
}

.assistant-queue-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  font-weight: 500;
  color: var(--text-secondary);
}

.assistant-queue-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 5px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--text) 10%, transparent);
  color: var(--text);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}

.assistant-queue-paused {
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--warning, #b97a16) 14%, transparent);
  color: var(--warning, #9a620b);
  font-size: 10px;
  font-weight: 500;
}

.assistant-queue-header-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.assistant-queue-text-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 7px;
  border-radius: 6px;
  color: var(--muted);
  font-size: 11px;
  line-height: 1.4;
  transition: background-color var(--motion-quick) var(--ease-standard), color var(--motion-quick) var(--ease-standard);
}

.assistant-queue-text-btn:hover:not(:disabled) {
  background: var(--hover);
  color: var(--text);
}

.assistant-queue-resume {
  color: var(--text);
  background: color-mix(in srgb, var(--text) 7%, transparent);
}

.assistant-queue-list {
  list-style: none;
  margin: 0;
  padding: 4px 6px;
  max-height: 144px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.assistant-queue-item {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  padding: 2px 4px 2px 6px;
  border-radius: 8px;
  transition: background-color var(--motion-quick) var(--ease-standard);
}

.assistant-queue-item:hover,
.assistant-queue-item:focus-within {
  background: color-mix(in srgb, var(--hover) 85%, transparent);
}

.assistant-queue-index {
  flex: 0 0 14px;
  font-size: 10px;
  color: var(--muted);
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.assistant-queue-preview {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: baseline;
  gap: 6px;
  padding: 2px 0;
  text-align: left;
  color: var(--text);
  font-size: 12px;
  line-height: 1.4;
}

.assistant-queue-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.assistant-queue-meta {
  flex-shrink: 0;
  font-size: 10px;
  color: var(--muted);
  white-space: nowrap;
}

.assistant-queue-actions {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  flex-shrink: 0;
  opacity: 0.65;
  transition: opacity var(--motion-quick) var(--ease-standard);
}

.assistant-queue-item:hover .assistant-queue-actions,
.assistant-queue-item:focus-within .assistant-queue-actions {
  opacity: 1;
}

@media (hover: none) {
  .assistant-queue-actions {
    opacity: 1;
  }
}

.assistant-queue-action {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  color: var(--muted);
}

.assistant-queue-action:hover:not(:disabled) {
  background: var(--paper);
  color: var(--text);
}
}
</style>
