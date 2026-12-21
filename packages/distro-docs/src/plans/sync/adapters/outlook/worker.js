// SPDX-License-Identifier: Apache-2.0
await kernel.provide('plans.provider.outlook', {
  reads() {
    return { contract: 1, protocol: 'outlook', commands: {
      collections: ['GET', 'calendars?$top=100'],
      list: ['GET', 'calendars/{collection}/calendarView?startDateTime={from}&endDateTime={until}&$top={size}'],
    } };
  },
  mutations() {
    return { contract: 1, protocol: 'outlook', commands: {
      update: ['PATCH', 'calendars/{collection}/events/{item}', 'subject body isAllDay start end', 'match'],
      create: ['POST', 'calendars/{collection}/events', 'subject body isAllDay start end transactionId', 'transaction'],
    } };
  },
  describe() {
    return { contract: 1, protocol: 'outlook', pageSize: 100 };
  },
});
