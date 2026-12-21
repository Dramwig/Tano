// SPDX-License-Identifier: Apache-2.0
import { bootSeed } from '@tano.page/workbench/seed';
import { createNativeChannel, nativeInvoke } from '@tano.page/workbench/platform/native-bridge';

const probeConfig = (window as Window & { probeConfig?: { model:string; protocol:'openai'; baseUrl:string } }).probeConfig;
const goal = (window as Window & { probeGoal?: string }).probeGoal;
const receipts: unknown[] = [];
const container = () => {
  const node = document.createElement('section');
  node.style.cssText = 'position:relative;width:800px;height:500px';
  document.body.append(node);
  return node;
};
async function run() {
  if (localStorage.length) throw new Error('not-empty');
  const host = await bootSeed({
    storage: localStorage, chat: container(), views: container(),
    limits: { requests: 2, outputPerRequest: goal ? 2048 : 512, tokens: 16384, tools: 1, timeoutMs: 120000 },
    record: receipt => receipts.push(receipt), notice: () => {},
  });
  const initial = host.inspect();
  if (!initial.ready || initial.authorized || initial.modules.length !== 5) throw new Error('boot');
  let proposal;
  let sent = 0;
  if (probeConfig) {
    let revoked: Promise<void> | undefined;
    host.authorizeDesktop(probeConfig, {
      async send(_, body) {
        sent++;
        const channel = createNativeChannel<number[]>();
        const parts: Uint8Array<ArrayBuffer>[] = [];
        let finish!: () => void;
        const end = new Promise<void>(resolve => { finish = resolve; });
        channel.onmessage = bytes => { if (bytes.length) parts.push(new Uint8Array(bytes)); else finish(); };
        const status = await nativeInvoke<number>('probe_model', { body, channel });
        await end;
        return new Response(new Blob(parts), { status });
      },
      revoke() { revoked = nativeInvoke<void>('models_cancel', { token: 'probe' }); },
    });
    try {
      if (goal) proposal = await host.proposeTests(goal);
      else await host.checkConnection();
    } finally {
      host.revoke();
      await revoked;
    }
  }
  const expected = !probeConfig ? 0 : goal ? 1 : 2;
  async function checkDisabled() {
    const denied = await host.checkConnection().then(() => false,
      error => error instanceof Error && error.message === '请先授权模型连接');
    if (!denied || sent !== expected || host.inspect().authorized) throw new Error('disabled');
  }
  await checkDisabled();
  if (!(await host.restoreAgent()).ok || !host.inspect().ready) throw new Error('recovery');
  await checkDisabled();
  const digest = initial.modules.find(m => m.id === 'agent.suite')?.digest;
  if (!digest || !host.inspect().modules.some(m => m.id === 'agent.suite' && m.state === 'active' &&
      m.digest === digest)) throw new Error('image');
  await host.dispose();
  return { initial, receipts, restored: true, proposal, sent, deniedBeforeAndAfterRestore: true };
}
void run().then(report => nativeInvoke('probe_result', { ok: true, report }))
  .catch(error => nativeInvoke('probe_result', { ok: false, report: { receipts, error: String(error).slice(0, 120) } }));

