// SPDX-License-Identifier: Apache-2.0
await kernel.provide('mail.rule', {
  describe() {
    return {
      contract: 1,
      filters: ['all', 'unread', 'flagged', 'calendar', 'attachments'],
      reply: { prefix: 'Re', lines: 40 },
      forward: { prefix: 'Fwd', headers: ['from', 'date', 'subject'] },
    };
  },
});
