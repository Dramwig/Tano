// SPDX-License-Identifier: Apache-2.0
import { Calendar } from 'lucide-vue-next';
import {
  calendarPanModeKey,
  setCalendarPanMode,
  useCalendarPanMode,
  type CalendarPanMode,
} from '../calendar-preferences';
import type {
  SettingsSectionDefinition,
  TrustedSettingDefinition,
} from '@tano.page/workbench/settings/registry';

export function createPlanSettingsContributions(): {
  settingSections: SettingsSectionDefinition[];
  settings: TrustedSettingDefinition[];
} {
  const panMode = useCalendarPanMode();
  return {
    settingSections: [
      {
        id: 'module.calendar',
        group: 'modules',
        label: '日历与计划',
        description: '管理时间轴视图交互与计划偏好。',
        icon: Calendar,
        order: 20,
        owner: { kind: 'builtin', id: 'tano.plans', name: '日历与计划' },
        legacyPage: 'appearance',
      },
    ],
    settings: [
      {
        key: 'calendar.panMode',
        type: 'select',
        scope: 'device',
        section: 'module.calendar',
        order: 10,
        label: '拖拽空白处平移视图',
        description:
          '在日、周等时间轴视图中，用鼠标拖拽空白处上下左右移动视图。不平移时，拖拽空白处会直接框选时间范围。',
        keywords:
          'calendar pan drag alt mouse scroll timeline 日历 拖拽 平移 视图 鼠标 Alt 框选 仅保存在当前设备',
        default: 'drag',
        options: [
          { value: 'drag', label: '直接拖拽' },
          { value: 'alt-drag', label: '按住 Alt 拖拽' },
          { value: 'off', label: '不使用鼠标拖拽' },
        ],
        storage: { legacyKey: calendarPanModeKey },
        legacySearchId: 'appearance-calendar-pan',
        legacyPage: 'appearance',
        backing: {
          get: () => panMode.value,
          set: (value) => setCalendarPanMode(value as CalendarPanMode),
        },
      },
    ],
  };
}
