// SPDX-License-Identifier: Apache-2.0
const columns = ['name', 'modified', 'type', 'size'] as const;
export type Column = typeof columns[number];
export interface DirectoryLayout {
  contract: 1;
  columns: readonly Column[];
  sort: { by: 'name' | 'size' | 'modified'; numeric: boolean; descending: boolean; directoriesFirst: boolean };
  icons: { documents: boolean; directoryCover: 'none' | 'workspace-preference' };
  parent: boolean;
}

// Existing standalone renderers without a Worker use the static presentation.
export const standaloneLayout: DirectoryLayout = {
  contract: 1, columns,
  sort: { by: 'name', numeric: true, descending: false, directoriesFirst: true },
  icons: { documents: true, directoryCover: 'workspace-preference' },
  parent: true,
};

export function parseDirectoryLayout(input: unknown): DirectoryLayout {
  const exact = (value: unknown, keys: string[]) =>
    !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
  const data = input as DirectoryLayout;
  if (!exact(data, ['contract', 'columns', 'sort', 'icons', 'parent']) || data.contract !== 1 ||
    !Array.isArray(data.columns) || data.columns.length > columns.length ||
    data.columns[0] !== 'name' || new Set(data.columns).size !== data.columns.length ||
    data.columns.some(key => !columns.includes(key)) ||
    !exact(data.sort, ['by', 'numeric', 'descending', 'directoriesFirst']) ||
    !['name', 'modified', 'size'].includes(data.sort.by) ||
    !exact(data.icons, ['documents', 'directoryCover']) ||
    !['none', 'workspace-preference'].includes(data.icons.directoryCover) ||
    [data.sort.numeric, data.sort.descending, data.sort.directoriesFirst, data.icons.documents, data.parent]
      .some(flag => typeof flag !== 'boolean')) throw new Error('Invalid directory layout');
  return data;
}
