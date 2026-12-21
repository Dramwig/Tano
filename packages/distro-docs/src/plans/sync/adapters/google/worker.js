// SPDX-License-Identifier: Apache-2.0
await kernel.provide('plans.provider.google', {
  reads() {
    return { contract: 1, protocol: 'google', commands: {
      collections: ['GET', 'users/me/calendarList?maxResults={size}'],
      list: ['GET', 'calendars/{collection}/events?singleEvents=true&showDeleted=true&maxResults=2500&timeMin={from}&timeMax={until}'],
      item: ['GET', 'calendars/{collection}/events/{item}'],
    } };
  },
  mutations() {
    return { contract: 1, protocol: 'google', commands: {
      update: ['PATCH', 'calendars/{collection}/events/{item}?sendUpdates=none', 'summary description status start end', 'match'],
      create: ['POST', 'calendars/{collection}/events?sendUpdates=none', 'summary description status start end id', 'id'],
    } };
  },
  describe() {
    return { contract: 1, protocol: 'google', pageSize: 200, preferOverride: true };
  },
});
