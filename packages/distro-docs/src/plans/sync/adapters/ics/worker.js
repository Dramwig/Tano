// SPDX-License-Identifier: Apache-2.0
await kernel.provide('plans.provider.ics', {
  reads() {
    return { contract: 1, protocol: 'ics', commands: {
      list: ['GET', ''],
    } };
  },
  mutations() {
    return { contract: 1, protocol: 'ics', commands: {
    } };
  },
  describe() {
    return { contract: 1, protocol: 'ics', rejectPartial: true };
  },
});
