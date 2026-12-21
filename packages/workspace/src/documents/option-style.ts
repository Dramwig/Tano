// SPDX-License-Identifier: Apache-2.0
import type { DataField, DataOptionColor } from '@tano.page/protocol';
export const optionPalette: { value: DataOptionColor; label: string; color: string }[] = [
  { value: 'default', label: '默认', color: 'var(--muted)' },
  { value: 'gray', label: '灰色', color: '#82827e' },
  { value: 'brown', label: '棕色', color: '#a87858' },
  { value: 'orange', label: '橙色', color: '#c87e39' },
  { value: 'yellow', label: '黄色', color: '#b99b35' },
  { value: 'green', label: '绿色', color: '#538c6f' },
  { value: 'blue', label: '蓝色', color: '#548ac2' },
  { value: 'purple', label: '紫色', color: '#9a72b4' },
  { value: 'pink', label: '粉色', color: '#bc7195' },
  { value: 'red', label: '红色', color: '#c56e65' },
];
export function optionStyle(field: DataField, option: string) {
  const color =
    optionPalette.find((item) => item.value === field.optionColors?.[option])?.color ??
    'var(--muted)';
  return {
    backgroundColor: `color-mix(in srgb, ${color} 19%, var(--paper))`,
    color: `color-mix(in srgb, ${color} 70%, var(--text))`,
  };
}
