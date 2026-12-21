// SPDX-License-Identifier: Apache-2.0
await kernel.provide('plans.provider.microsoft', {
  reads() {
    return { contract: 1, protocol: 'microsoft', commands: {
      collections: ['GET', 'lists'],
      list: ['GET', 'lists/{collection}/tasks'],
      item: ['GET', 'lists/{collection}/tasks/{item}'],
    } };
  },
  mutations() {
    return { contract: 1, protocol: 'microsoft', commands: {
      update: ['PATCH', 'lists/{collection}/tasks/{item}', 'title body dueDateTime status', 'compare'],
      create: ['POST', 'lists/{collection}/tasks', 'title body dueDateTime status', 'once'],
    } };
  },
  describe() {
    return { contract: 1, protocol: 'microsoft', pageSize: 50 };
  },
});
