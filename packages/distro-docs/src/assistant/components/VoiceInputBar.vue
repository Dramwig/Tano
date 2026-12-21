<script setup lang="ts">
import { computed } from 'vue';
import { Check, LoaderCircle, X } from 'lucide-vue-next';
import { t } from '@tano.page/workbench/i18n/i18n';
import { shortcutAriaLabel, shortcutKeys, type ShortcutBinding } from '@tano.page/workbench/shell/navigation/shortcuts';
import { formatRecordingDuration, type VoiceInputMode, type VoiceInputState } from '../composer/voice-input';

const props = withDefaults(defineProps<{
  state: VoiceInputState;
  mode: VoiceInputMode | null;
  elapsedMs: number;
  levels: readonly number[];
  interimText?: string;
  showInterim?: boolean;
  compact?: boolean;
  voiceShortcut?: ShortcutBinding;
}>(), {
  interimText: '',
  showInterim: false,
  compact: false,
});

defineEmits<{
  confirm: [];
  cancel: [];
}>();

const durationLabel = computed(() => formatRecordingDuration(props.elapsedMs));
const confirmShortcuts = computed(() => {
  const first = shortcutKeys(props.voiceShortcut)[0];
  return first ? [first, 'Enter'] : ['Enter'];
});
</script>

<template>
  <div
    class="voice-input-bar"
    :class="{ 'voice-input-bar-compact': compact, 'voice-input-bar-transcribing': state === 'transcribing' }"
    role="status"
    aria-live="polite"
  >
    <button
      type="button"
      class="icon-button voice-input-btn voice-input-cancel"
      :aria-label="t('取消语音输入')"
      aria-keyshortcuts="Escape"
      :data-tooltip="t('取消')"
      data-tooltip-shortcut="Escape"
      @click="$emit('cancel')"
    >
      <X :size="compact ? 14 : 16" />
    </button>

    <div v-if="state === 'transcribing' || state === 'requesting'" class="voice-input-status">
      <LoaderCircle :size="14" class="spinning" aria-hidden="true" />
      <span>{{ state === 'requesting' ? t('等待授权') : t('正在转录语音…') }}</span>
    </div>

    <div v-else class="voice-input-live">
      <span class="voice-input-dot" aria-hidden="true" />
      <span v-if="showInterim && interimText" class="voice-input-interim" :title="interimText">
        {{ interimText }}
      </span>
      <div v-else class="voice-input-wave" aria-hidden="true">
        <span
          v-for="(level, index) in levels"
          :key="index"
          class="voice-input-bar-col"
          :style="{ transform: `scaleY(${Math.max(0.14, Math.min(1, level))})` }"
        />
      </div>
      <span class="voice-input-timer">{{ durationLabel }}</span>
    </div>

    <button
      v-if="state === 'recording'"
      type="button"
      class="voice-input-btn voice-input-confirm"
      :aria-label="t('完成语音输入')"
      :aria-keyshortcuts="shortcutAriaLabel(confirmShortcuts) || undefined"
      :data-tooltip="t('完成并转文字')"
      :data-tooltip-shortcut="confirmShortcuts.join(',')"
      @click="$emit('confirm')"
    >
      <Check :size="compact ? 14 : 16" :stroke-width="2.25" />
    </button>
  </div>
</template>

<style scoped>
@layer components {
.voice-input-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 32px;
  width: 100%;
  padding: 0;
}

.voice-input-bar-compact {
  min-height: 28px;
  gap: 6px;
  padding: 0;
}

.voice-input-live {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 10px;
  height: 32px;
  padding: 0 12px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--surface) 80%, var(--paper));
}

.voice-input-bar-compact .voice-input-live {
  height: 28px;
  gap: 8px;
  padding: 0 10px;
  border-radius: 999px;
}

.voice-input-dot {
  flex: 0 0 7px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--danger, #d93025);
  animation: voice-dot-pulse 1.2s ease-in-out infinite;
}

.voice-input-wave {
  flex: 1;
  min-width: 0;
  height: 18px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 2px;
  overflow: hidden;
}

.voice-input-bar-col {
  flex: 0 1 3px;
  min-width: 2px;
  height: 100%;
  border-radius: 999px;
  background: color-mix(in srgb, var(--text) 65%, transparent);
  transform-origin: center;
  transition: transform 70ms linear;
}

.voice-input-interim {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.voice-input-timer {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}

.voice-input-status {
  flex: 1;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 32px;
  padding: 0 12px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--surface) 80%, var(--paper));
  color: var(--text-secondary);
  font-size: 12.5px;
}

.voice-input-bar-compact .voice-input-status {
  height: 28px;
  padding: 0 10px;
  font-size: 12px;
}

.voice-input-btn {
  display: grid;
  place-items: center;
  flex: 0 0 32px;
  width: 32px;
  height: 32px;
  min-height: 32px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  cursor: pointer;
  transition:
    background-color var(--motion-quick, 120ms) var(--ease-standard, ease),
    color var(--motion-quick, 120ms) var(--ease-standard, ease),
    transform var(--motion-quick, 120ms) var(--ease-spring-smooth, ease);
}

.voice-input-btn:active {
  transform: scale(0.9);
}

.voice-input-bar-compact .voice-input-btn {
  flex: 0 0 26px;
  width: 26px;
  height: 26px;
  min-height: 26px;
}

.voice-input-cancel {
  background: var(--surface);
  color: var(--text-secondary);
}

.voice-input-cancel:hover {
  background: var(--hover);
  color: var(--text);
}

.voice-input-confirm {
  background: var(--text);
  color: var(--paper);
}

.voice-input-confirm:hover {
  background: var(--text-secondary);
}

@keyframes voice-dot-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}

@media (prefers-reduced-motion: reduce) {
  .voice-input-dot { animation: none; }
  .voice-input-bar-col { transition: none; }
}
}
</style>
