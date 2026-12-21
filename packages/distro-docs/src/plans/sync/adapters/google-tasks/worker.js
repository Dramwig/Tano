// SPDX-License-Identifier: Apache-2.0
await kernel.provide('plans.provider.google-tasks', {
  reads() {
    return { contract: 1, protocol: 'google-tasks', commands: {
      collections: ['GET', 'users/@me/lists?maxResults={size}'],
      list: ['GET', 'lists/{collection}/tasks?showCompleted=true&showHidden=true&showDeleted=true&maxResults={size}'],
      item: ['GET', 'lists/{collection}/tasks/{item}'],
    } };
  },
  mutations() {
    return { contract: 1, protocol: 'google-tasks', commands: {
      update: ['PATCH', 'lists/{collection}/tasks/{item}', 'title notes status completed due', 'compare'],
      create: ['POST', 'lists/{collection}/tasks', 'title notes status due', 'once'],
    } };
  },
  describe() {
    return { contract: 1, protocol: 'google-tasks', pageSize: 80 };
  },
});
