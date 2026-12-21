// SPDX-License-Identifier: Apache-2.0
await kernel.provide('plans.provider.caldav', {
  reads() {
    return { contract: 1, protocol: 'caldav', commands: {
      collections: ['PROPFIND', '{resource}'],
      list: ['REPORT', '{resource}'],
      item: ['GET', '{resource}'],
    } };
  },
  mutations() {
    return { contract: 1, protocol: 'caldav', commands: {
      update: ['PUT', '{resource}', 'calendar', 'match'],
      create: ['PUT', '{resource}', 'calendar', 'absent'],
    } };
  },
  describe() {
    return { contract: 1, protocol: 'caldav', requireExplicitWrite: true };
  },
});
