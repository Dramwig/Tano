// SPDX-License-Identifier: Apache-2.0
/**
 * Neutral tab-ID conventions shared by shell navigation, file-tree selection,
 * and history routing without statically importing business domains.
 */
export const TABLE_TAB_PREFIX = 'table:';
export const CALENDAR_TAB_ID = 'view:calendar';
export const PLUGINS_TAB_ID = 'view:plugins';

export function isTableTab(id: string): boolean {
  return id.startsWith(TABLE_TAB_PREFIX);
}

export function tableFileId(id: string): string {
  return isTableTab(id) ? id.slice(TABLE_TAB_PREFIX.length) : id;
}
