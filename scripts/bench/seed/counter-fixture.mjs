// SPDX-License-Identifier: Apache-2.0
// Shared only by isolated browser tests. Never shipped in the seed.
export const counterWorker = `const store = kernel.capability('app.data');
    const api = kernel.capability('workbench.autp');
    async function publish() {
      const value = (await store.read()).content || '0';
      kernel.ui.post(value);
      await api.publish([{id:'add',kind:'button',label:'增加',actions:['press']},{id:'count',kind:'text',label:value}]);
    }
    kernel.events.on('autp.ready', publish);
    async function increment() {
      const before = await store.read();
      const result = await store.writeIfMatch(String(Number(before.content) + 1), before.hash);
      if (result.ok) await publish();
      else if (result.reason === 'conflict') kernel.ui.post(result.reason + '/' + result.current.content);
    }
    kernel.ui.onMessage(increment);
    kernel.events.on('autp.action', async ({requestId}) => { await increment(); await api.finish(requestId,true); });`;
