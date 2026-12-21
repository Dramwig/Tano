// SPDX-License-Identifier: Apache-2.0
// The host applies this plan locally. No file, folder, path, click, or icon crosses RPC.
await kernel.provide('collection.directory', {
  describe() {
    return {
      contract: 1,
      columns: ['name', 'modified', 'type', 'size'],
      sort: { by: 'name', numeric: true, descending: false, directoriesFirst: true },
      icons: { documents: true, directoryCover: 'workspace-preference' },
      parent: true,
    };
  },
});
