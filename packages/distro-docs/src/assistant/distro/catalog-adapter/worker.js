// SPDX-License-Identifier: Apache-2.0
// The host invokes the authorized /models proxy once and resolves these slots locally.
await kernel.provide('models.provider', {
  catalog() {
    return { contract: 1, root: 'models', identifiers: ['model', 'id', 'name'] };
  },
  quota() {
    // These are semantic slots in a closed schema. The request, secrets and balances
    // stay in the native proxy. User-defined JSON pointers take precedence.
    return { contract: 1, formats: {
      generic: ['remaining', 'quotaRemaining', 'balance', 'dataBalance', 'dataRemaining'],
      deepseek: ['balanceInfo', 'totalBalance'],
      siliconflow: ['totalBalance', 'dataBalance'],
      openrouter: ['keyLimit', 'credits'],
      newapi: ['newApiQuota'],
      sub2api: ['remaining', 'dataRemaining', 'subscription'],
      codex: ['primaryWindow', 'secondaryWindow', 'creditBalance'],
      claude: ['fiveHour', 'sevenDay', 'sonnet', 'opus'],
    } };
  },
});
