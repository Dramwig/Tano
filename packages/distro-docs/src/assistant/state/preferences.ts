// SPDX-License-Identifier: Apache-2.0
export const displayModePreferenceKey = 'tano.preference.assistantDisplayMode';
export const codingModePreferenceKey = 'tano.preference.assistantCodingMode';
export const autoReferenceActiveFilePreferenceKey = 'tano.preference.assistantAutoReferenceActiveFile';
export const eagerUiTreePreferenceKey = 'tano.preference.assistantEagerUiTree';

export function preferredDisplayMode(): 'sidebar' | 'floating' {
  try {
    return localStorage.getItem(displayModePreferenceKey) === 'sidebar' ? 'sidebar' : 'floating';
  } catch {
    return 'floating';
  }
}

export function preferredCodingMode(): boolean {
  try {
    return localStorage.getItem(codingModePreferenceKey) !== '0';
  } catch {
    return true;
  }
}

export function preferredAutoReferenceActiveFile(): boolean {
  try {
    return localStorage.getItem(autoReferenceActiveFilePreferenceKey) !== '0';
  } catch {
    return true;
  }
}

export function preferredEagerUiTree(): boolean {
  try {
    return localStorage.getItem(eagerUiTreePreferenceKey) === '1';
  } catch {
    return false;
  }
}

export function savePreferenceFlag(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* Storage may be unavailable. */
  }
}
