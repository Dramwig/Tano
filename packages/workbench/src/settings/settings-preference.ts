import { isFeatureEnabled } from '../features';
import { mapSettingsPageId } from './registry/navigation';

export const settingsPagePreferenceKey = 'tano.preference.settingsPage';

export function readSettingsPage(fallback?: string): string {
  const useRegistry = isFeatureEnabled('settingsRegistry');
  const resolvedFallback = fallback ?? (useRegistry ? 'general' : 'appearance');
  try {
    const raw = window.localStorage.getItem(settingsPagePreferenceKey);
    return raw ? mapSettingsPageId(raw, useRegistry) : resolvedFallback;
  } catch {
    return resolvedFallback;
  }
}

export function rememberSettingsPage(page: string): void {
  try {
    window.localStorage.setItem(settingsPagePreferenceKey, page);
  } catch {
    // Settings remain usable when device storage is unavailable.
  }
}
