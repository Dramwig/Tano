// SPDX-License-Identifier: Apache-2.0
// Only used by inbox_fences_interrupted_runner_across_sqlite_reopen.
// The parent owns SQLite and kills this process before acknowledging a write.
import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

const phase = process.argv[2];
assert.ok(['reserve','begin','recover'].includes(phase) && !process.stdin.isTTY);
const lines = createInterface({input:process.stdin})[Symbol.asyncIterator]();
const read = async () => JSON.parse((await lines.next()).value);
const bundle = await build({
  stdin: { contents: `
    export {AgentTaskQueue} from '@tano.page/protocol/agent-inbox';
    export {parseAgentInbox} from '@tano.page/protocol';`, resolveDir:process.cwd() },
  bundle:true, format:'esm', platform:'node', write:false,
});
const {AgentTaskQueue,parseAgentInbox} = await import('data:text/javascript;base64,' +
  Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const id = 'workspace';
let current = parseAgentInbox(await read(), id);
const queue = new AgentTaskQueue({
  load: async () => structuredClone(current),
  compareExchange: async (next, expected) => {
    assert.equal(current.revision, expected);
    process.stdout.write(JSON.stringify(parseAgentInbox(next,id))+'\n');
    assert.equal(await read(),true);
    current = next;
    return true;
  },
});
if (phase === 'reserve') {
  await queue.update(id, inbox => inbox.bindings.push({
    personId:'a00001', connectionId:'local', model:'test', enabled:true,
  }));
  const source = {kind:'discussion',fileId:'f00001',threadId:'thread-0001',messageId:'message-0001'};
  await queue.reconcile(id,source,[{id:'event-0001',workspaceId:id,personId:'a00001',
    actorId:'user',body:'Check',revision:'first',createdAt:Date.now(),source}]);
  await queue.reserve(id,'first',1000);
  assert.fail('Reservation receipt unexpectedly delivered');
} else {
  const previous = current.tasks[0];
  await delay(Math.max(0,previous.claim.until - Date.now() + 20));
  const task = await queue.reserve(id,'next',1000);
  if (phase === 'begin') {
    assert.equal(task.id,previous.id);
    assert.notEqual(task.claim.token,previous.claim.token);
    await assert.rejects(queue.beginExecution(id,task.id,previous.claim.token));
    await queue.beginExecution(id,task.id,task.claim.token);
    assert.fail('Start receipt unexpectedly delivered');
  }
  assert.equal(task,undefined);
  assert.equal(current.tasks[0].status,'uncertain');
  await lines.return();
  process.stdin.destroy();
}
