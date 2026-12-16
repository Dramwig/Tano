<script setup lang="ts">
import { CircleAlert, Eye, EyeOff } from 'lucide-vue-next';
import { t } from '@tano.page/workbench/i18n/i18n';
import PlanProviderIcon from './PlanProviderIcon.vue';

/** One toggleable calendar source in the sidebar: color chip, name, optional provider mark. */
defineProps<{
  name: string;
  color: string;
  checked: boolean;
  provider?: string;
  tag?: string;
  issue?: string | boolean;
}>();
const emit = defineEmits<{ toggle: [] }>();
</script>

<template>
  <label class="plan-source-row" :class="{ 'is-checked': checked }" :style="{ '--source-color': color }">
    <input type="checkbox" class="plan-source-input" :checked="checked" @change="emit('toggle')" />
    <span class="plan-source-chip" aria-hidden="true" />
    <span class="plan-source-name" :title="name">{{ name }}</span>
    <span v-if="tag" class="plan-source-tag">{{ tag }}</span>
    <CircleAlert
      v-if="issue"
      :size="12"
      class="plan-source-issue"
      :data-tooltip="typeof issue === 'string' ? issue : t('同步出现问题')"
      aria-hidden="true"
    />
    <span class="plan-source-trail" aria-hidden="true">
      <PlanProviderIcon v-if="provider" :provider="provider" size="sm" class="plan-source-provider" />
      <component :is="checked ? Eye : EyeOff" :size="13" class="plan-source-eye" />
    </span>
  </label>
</template>

<style scoped>
@layer components {
.plan-source-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 9px;
  min-height: 30px;
  padding: 0 6px 0 8px;
  border-radius: 7px;
  font-size: 12.5px;
  color: var(--text-secondary);
  cursor: pointer;
  user-select: none;
  transition: background-color 140ms ease, color 140ms ease;
}
.plan-source-row:hover { background: var(--hover); color: var(--text); }
.plan-source-row:has(.plan-source-input:focus-visible) { outline: 2px solid var(--green); outline-offset: -2px; }
.plan-source-input { position: absolute; width: 1px; height: 1px; margin: 0; opacity: 0; pointer-events: none; }
.plan-source-chip {
  flex: none;
  width: 10px;
  height: 10px;
  border-radius: 3px;
  background: var(--source-color);
  box-shadow: inset 0 0 0 1.5px var(--source-color);
  transition: background-color 180ms ease, box-shadow 180ms ease, scale 260ms cubic-bezier(0.34, 1.56, 0.64, 1);
}
.plan-source-row:active .plan-source-chip { scale: 0.8; }
.plan-source-row:not(.is-checked) { color: var(--muted); }
.plan-source-row:not(.is-checked) .plan-source-chip {
  background: transparent;
  box-shadow: inset 0 0 0 1.5px color-mix(in srgb, var(--source-color) 55%, var(--control-border));
}
.plan-source-row:not(.is-checked) .plan-source-name { opacity: 0.75; }
.plan-source-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; transition: opacity 140ms ease; }
.plan-source-tag {
  flex: none;
  padding: 0 5px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--green) 10%, transparent);
  color: var(--green);
  font-size: 10px;
  line-height: 16px;
}
.plan-source-issue { flex: none; color: var(--warning); }
.plan-source-trail { position: relative; display: grid; place-items: center; flex: none; width: 18px; height: 18px; }
.plan-source-trail > * { grid-area: 1 / 1; transition: opacity 140ms ease; }
.plan-source-provider { opacity: 0.85; }
.plan-source-row:not(.is-checked) .plan-source-provider { opacity: 0.45; filter: grayscale(1); }
.plan-source-eye { opacity: 0; color: var(--muted); }
.plan-source-row:hover .plan-source-eye { opacity: 1; }
.plan-source-row:hover .plan-source-provider { opacity: 0; }
@media (prefers-reduced-motion: reduce) {
  .plan-source-chip { transition: none; }
}
}
</style>
