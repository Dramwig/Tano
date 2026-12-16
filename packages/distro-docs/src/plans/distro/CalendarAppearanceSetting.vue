<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { t } from '@tano.page/workbench/i18n/i18n';
import {
  normalizeCalendarPanMode,
  setCalendarPanMode,
  useCalendarPanMode,
  type CalendarPanMode,
} from '../calendar-preferences';

const calendarPanMode = useCalendarPanMode();
const calendarPanOptions: { value: CalendarPanMode; readonly label: string }[] = [
  { value: 'drag', get label() { return t('直接拖拽'); } },
  { value: 'alt-drag', get label() { return t('按住 Alt 拖拽'); } },
  { value: 'off', get label() { return t('不使用鼠标拖拽'); } },
];
</script>

<template>
  <section class="settings-section" :aria-label="t('日历')">
    <h3>{{ t('日历') }}</h3>
    <div class="settings-card" data-surface-role="section">
      <div class="settings-row" data-settings-key="appearance-calendar-pan">
        <div>
          <strong>{{ t('拖拽空白处平移视图') }}</strong>
          <p>{{ t('在日、周等时间轴视图中，用鼠标拖拽空白处上下左右移动视图。不平移时，拖拽空白处会直接框选时间范围。仅保存在当前设备。') }}</p>
        </div>
        <select
          :value="calendarPanMode"
          :aria-label="t('拖拽空白处平移视图')"
          @change="setCalendarPanMode(normalizeCalendarPanMode(($event.target as HTMLSelectElement).value))"
        >
          <option v-for="option in calendarPanOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
        </select>
      </div>
    </div>
  </section>
</template>
