// SPDX-License-Identifier: Apache-2.0
import { createLucideIcon, ExternalLink } from 'lucide-vue-next';
import { t, uiLocale } from '@tano.page/workbench/i18n';

export function createAssistantDisplayIcon(
  name: string,
  region: { x: string; y: string; width: string; height: string },
) {
  return createLucideIcon(name, [
    ['rect', { x: '2', y: '4', width: '20', height: '16', rx: '2', key: 'frame' }],
    ['rect', { ...region, rx: '0.5', fill: 'currentColor', stroke: 'none', class: 'assistant-mode-region', key: 'region' }],
  ]);
}

export const allAssistantDisplayModes = [
  { id: 'sidebar', get label() { return t('侧栏'); }, icon: createAssistantDisplayIcon('AssistantSidebar', { x: '15', y: '6', width: '5', height: '12' }) },
  { id: 'floating', get label() { return t('浮动'); }, icon: createAssistantDisplayIcon('AssistantFloating', { x: '15', y: '12', width: '5', height: '6' }) },
  { id: 'fullscreen', get label() { return t('全屏'); }, icon: createAssistantDisplayIcon('AssistantFullscreen', { x: '4', y: '6', width: '16', height: '12' }) },
  { id: 'window', get label() { return t('独立窗口'); }, icon: ExternalLink },
] as const;

export function formatAssistantHistoryTime(timestamp: number): string {
  const age = Math.max(0, Date.now() - timestamp);
  if (age < 60_000) return t('刚刚');
  if (age < 3_600_000) return t('{0} 分钟前', [Math.floor(age / 60_000)]);
  if (age < 86_400_000) return t('{0} 小时前', [Math.floor(age / 3_600_000)]);
  return new Date(timestamp).toLocaleDateString(uiLocale.value, { month: 'numeric', day: 'numeric' });
}

export function formatAssistantMessageTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString(uiLocale.value, { hour: '2-digit', minute: '2-digit' });
}
