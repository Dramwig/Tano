<script setup lang="ts">
import type { BrowserSearchEngineId } from '../types';

withDefaults(
  defineProps<{
    engineId: BrowserSearchEngineId;
    size?: number;
  }>(),
  { size: 15 },
);
</script>

<template>
  <!-- Google -->
  <svg
    v-if="engineId === 'google'"
    class="tano-engine-icon"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
  >
    <path
      d="M21.8 12.23c0-.72-.06-1.41-.18-2.08H12v3.94h5.5a4.7 4.7 0 0 1-2.04 3.09v2.56h3.3c1.93-1.78 3.04-4.4 3.04-7.51Z"
      fill="#4285F4"
    />
    <path
      d="M12 22c2.76 0 5.07-.91 6.76-2.47l-3.3-2.56c-.91.61-2.08.98-3.46.98-2.66 0-4.91-1.8-5.72-4.21H2.87v2.64A10.22 10.22 0 0 0 12 22Z"
      fill="#34A853"
    />
    <path
      d="M6.28 13.74A6.14 6.14 0 0 1 5.96 11.8c0-.67.12-1.32.32-1.94V7.22H2.87A10.22 10.22 0 0 0 1.8 11.8c0 1.65.4 3.21 1.07 4.58l3.41-2.64Z"
      fill="#FBBC05"
    />
    <path
      d="M12 5.65c1.5 0 2.85.52 3.91 1.53l2.93-2.93C17.06 2.59 14.76 1.6 12 1.6A10.22 10.22 0 0 0 2.87 7.22l3.41 2.64C7.09 7.45 9.34 5.65 12 5.65Z"
      fill="#EA4335"
    />
  </svg>

  <!-- Bing -->
  <svg
    v-else-if="engineId === 'bing'"
    class="tano-engine-icon"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
  >
    <path
      d="M5.4 2.5 9.6 4v12.8l6.1-3.5-2.9-1.3-1.8-4.5 9.2 3.2v4.7L9.6 21.5 5.4 19.1V2.5Z"
      fill="#008373"
    />
    <path
      d="M9.6 16.8 15.7 13.3l4.5 2.1L9.6 21.5v-4.7Z"
      fill="#25B7A3"
    />
  </svg>

  <!-- Baidu -->
  <svg
    v-else-if="engineId === 'baidu'"
    class="tano-engine-icon"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
  >
    <ellipse cx="6.2" cy="10.2" rx="2.1" ry="2.8" transform="rotate(-14 6.2 10.2)" fill="#2932E1" />
    <ellipse cx="10.1" cy="6.6" rx="2.1" ry="2.8" transform="rotate(-6 10.1 6.6)" fill="#2932E1" />
    <ellipse cx="14.5" cy="6.8" rx="2.1" ry="2.8" transform="rotate(8 14.5 6.8)" fill="#2932E1" />
    <ellipse cx="18.1" cy="10.5" rx="2.1" ry="2.7" transform="rotate(16 18.1 10.5)" fill="#2932E1" />
    <path
      d="M12.1 11.4c-3.1 0-5.9 2.5-5.9 5.5 0 2.1 1.5 3.6 3.7 3.6 1 0 1.6-.3 2.2-.3.6 0 1.3.3 2.3.3 2.2 0 3.7-1.5 3.7-3.6 0-3-2.9-5.5-6-5.5Z"
      fill="#2932E1"
    />
  </svg>

  <!-- DuckDuckGo -->
  <svg
    v-else
    class="tano-engine-icon"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
  >
    <circle cx="12" cy="12" r="10.2" fill="#DE5833" />
    <path
      d="M9.1 18.8c-.4-2.5-.6-5.1-.5-7.4.1-2.5 1.7-4.5 4.2-4.5 2.1 0 3.7 1.3 3.9 3.4.1 1-.2 1.9-.9 2.5 1.4.2 2.9.6 3.5 1.3.4.5.2 1.2-.5 1.4-1.2.4-2.8.4-4.3.2-.2 1.1-.4 2.2-.6 3.2-1.6.3-3.2.2-4.8-.1Z"
      fill="#FFFFFF"
    />
    <circle cx="12.5" cy="10.4" r="1" fill="#1F2937" />
    <path
      d="M13.7 12.2c1.7-.2 4.1.2 4.9.9.4.4.3 1.1-.4 1.3-1.4.4-3.7.3-4.9-.2-.5-.2-.6-.7-.5-1.2.1-.4.4-.7.9-.8Z"
      fill="#F4B400"
    />
    <path d="M9.6 16.5 12 17.6 14.4 16.5v2.2L12 17.8l-2.4.9v-2.2Z" fill="#65BC46" />
  </svg>
</template>

<style scoped>
.tano-engine-icon {
  display: block;
  flex-shrink: 0;
}
</style>
