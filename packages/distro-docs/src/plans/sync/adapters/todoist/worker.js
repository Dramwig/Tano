// SPDX-License-Identifier: Apache-2.0
await kernel.provide('plans.provider.todoist', {
  reads() {
    return { contract: 1, protocol: 'todoist', commands: {
      collections: ['GET', 'projects'],
      list: ['GET', 'tasks?project_id={collection}&limit={size}'],
      item: ['GET', 'tasks/{item}'],
    } };
  },
  mutations() {
    return { contract: 1, protocol: 'todoist', commands: {
      update: ['POST', 'tasks/{item}', 'content description due_date', 'compare'],
      create: ['POST', 'tasks', 'project_id content description due_date', 'request'],
      clearDue: ['POST', 'sync', 'commands', 'compare'],
      close: ['POST', 'tasks/{item}/close', '', 'compare'],
      reopen: ['POST', 'tasks/{item}/reopen', '', 'compare'],
    } };
  },
  describe() {
    return { contract: 1, protocol: 'todoist', pageSize: 100 };
  },
});
