<script setup lang="ts">
import { computed } from 'vue';
import { CalendarDays, FileUp, Link2 } from 'lucide-vue-next';
import feishu from '../../assets/plan-provider-icons/feishu.png';
import googleCalendar from '../../assets/plan-provider-icons/google-calendar.svg';
import googleTasks from '../../assets/plan-provider-icons/google-tasks.png';
import microsoftTodo from '../../assets/plan-provider-icons/microsoft-todo.svg';
import ticktick from '../../assets/plan-provider-icons/ticktick.png';
import todoist from '../../assets/plan-provider-icons/todoist.svg';
import outlook from '../../assets/mail-provider-icons/outlook.svg';
import icloud from '../../assets/mail-provider-icons/icloud.svg';

/** Brand mark for a calendar / task provider, sized like the mail provider icons. */
const props = withDefaults(defineProps<{ provider: string; size?: 'sm' | 'md' }>(), { size: 'md' });
const icons = new Map([
  ['google', googleCalendar],
  ['outlook', outlook],
  ['icloud', icloud],
  ['feishu', feishu],
  ['google_tasks', googleTasks],
  ['dida365', ticktick],
  ['ticktick', ticktick],
  ['todoist', todoist],
  ['microsoft', microsoftTodo],
]);
const icon = computed(() => icons.get(props.provider));
const glyph = computed(() => {
  if (props.provider === 'file') return FileUp;
  if (props.provider === 'ics') return Link2;
  return CalendarDays;
});
</script>

<template>
  <span class="plan-provider-icon" :class="[`size-${size}`, { generic: !icon }]" aria-hidden="true">
    <img v-if="icon" :src="icon" alt="" />
    <component :is="glyph" v-else :size="size === 'sm' ? 11 : 15" />
  </span>
</template>

<style scoped>
@layer components {
.plan-provider-icon { display: inline-grid; flex: none; place-items: center; width: 30px; height: 30px; border-radius: 8px; }
.plan-provider-icon img { display: block; width: 24px; height: 24px; object-fit: contain; }
.plan-provider-icon.size-sm { width: 18px; height: 18px; border-radius: 5px; }
.plan-provider-icon.size-sm img { width: 15px; height: 15px; }
.plan-provider-icon.generic { background: var(--surface); color: var(--text-secondary); box-shadow: inset 0 0 0 1px var(--line); }
}
</style>
