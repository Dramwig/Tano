// SPDX-License-Identifier: Apache-2.0
await kernel.provide('plans.provider.ticktick', {
  reads() {
    return { contract: 1, protocol: 'ticktick', commands: {
      collections: ['GET', 'project'],
      list: ['GET', 'project/{collection}/data'],
      item: ['GET', 'project/{collection}/task/{item}'],
    } };
  },
  mutations() {
    return { contract: 1, protocol: 'ticktick', commands: {
      update: ['POST', 'task/{item}', 'id projectId title content dueDate status', 'compare'],
      create: ['POST', 'task', 'projectId title content dueDate', 'once'],
      close: ['POST', 'project/{collection}/task/{item}/complete', '', 'compare'],
    } };
  },
  describe() {
    return { contract: 1, protocol: 'ticktick', rejectPartial: true };
  },
});
