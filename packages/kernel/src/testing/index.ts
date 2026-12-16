// SPDX-License-Identifier: Apache-2.0
import { SANDBOX_LIMITS, type SandboxExecutor, type SandboxedModulePackage } from '../sandbox/index.js';

export type ConformanceCase =
  | 'lifecycle'
  | 'message-size'
  | 'message-rate'
  | 'navigation'
  | 'capability-events'
  | 'capability-event-bail';
export const conformanceCases: readonly ConformanceCase[] = [
  'lifecycle',
  'message-size',
  'message-rate',
  'navigation',
  'capability-events',
  'capability-event-bail',
];

/** Run each case in a connected, visible DOM container reserved for this test. */
export async function checkExecutor(executor: SandboxExecutor, container: HTMLElement, scenario: ConformanceCase) {
  const controller = new AbortController();
  let failed!: (reason: unknown) => void;
  const failure = new Promise<unknown>(resolve => { failed = resolve; });
  const worker = {
    lifecycle: "await kernel.provide('echo', { echo: value => kernel.capability('peer').echo(value) });",
    'message-size': `postMessage({ type: 'log', level: 'info', message: 'a'.repeat(${SANDBOX_LIMITS.messageBytes}) });`,
    'message-rate': `for (let i = 0; i <= ${SANDBOX_LIMITS.callsPerSecond}; i++) kernel.log('info', 'sample');`,
    navigation: '',
    'capability-events': `
      const received = [];
      const unsub = kernel.events.subscribe('peer', 'changed', payload => { received.push(payload); });
      await kernel.provide('echo', {
        received: () => received,
        unsubscribe: () => { unsub(); return true; },
      });
    `,
    'capability-event-bail': `
      kernel.events.subscribe('peer', 'before-execute', payload => {
        if (payload && payload.action === 'deny') return { deny: 'blocked-by-worker' };
        if (payload && payload.action === 'zero') return 0;
        if (payload && payload.action === 'false') return false;
        if (payload && payload.action === 'null') return null;
        return undefined;
      });
    `,
  }[scenario];
  const pkg: SandboxedModulePackage = {
    manifest: { id: 'conformance', version: '1', abi: 1, domain: 'sandboxed', origin: 'user', surfaces: ['root'] },
    worker, ui: { html: '<p>View ready</p>', css: '', source: 'kernelView.onState(() => {});' },
  };
  const subscribed: string[] = [];
  const unsubscribed: string[] = [];
  const instance = executor.start(pkg, {
    signal: controller.signal, uiHost: container,
    async onCall(call) {
      if (call.kind === 'subscribe') { subscribed.push(`${call.name}:${call.event}`); return null; }
      if (call.kind === 'unsubscribe') { unsubscribed.push(`${call.name}:${call.event}`); return null; }
      return call.kind === 'capability' ? call.args[0] : null;
    },
    onLog() {}, onFailure: failed,
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Executor conformance timed out: ${scenario}`)), SANDBOX_LIMITS.startupMs);
  });
  async function check() {
    if (scenario === 'capability-events') {
      await instance.ready;
      const waitFor = async (predicate: () => boolean, label: string) => {
        for (let i = 0; i < 40 && !predicate(); i++) await new Promise(r => setTimeout(r, 25));
        if (!predicate()) throw new Error(`Missing ${label}`);
      };
      await waitFor(() => subscribed.includes('peer:changed'), 'capability subscribe call');
      instance.emitCapabilityEvent?.('peer', 'changed', { seq: 1 });
      await new Promise(r => setTimeout(r, 30));
      const first = await instance.call('echo', 'received', []) as Array<{ seq: number }>;
      if (!Array.isArray(first) || first.length !== 1 || first[0]?.seq !== 1) {
        throw new Error('Capability event delivery failed');
      }
      await instance.call('echo', 'unsubscribe', []);
      await waitFor(() => unsubscribed.includes('peer:changed'), 'capability unsubscribe call');
      instance.emitCapabilityEvent?.('peer', 'changed', { seq: 2 });
      const second = await instance.call('echo', 'received', []) as Array<{ seq: number }>;
      if (second.length !== 1) throw new Error('Unsubscribed capability event still delivered');
      return;
    }
    if (scenario === 'capability-event-bail') {
      await instance.ready;
      const waitFor = async (predicate: () => boolean, label: string) => {
        for (let i = 0; i < 40 && !predicate(); i++) await new Promise(r => setTimeout(r, 25));
        if (!predicate()) throw new Error(`Missing ${label}`);
      };
      await waitFor(() => subscribed.includes('peer:before-execute'), 'capability bail subscribe call');
      if (typeof instance.dispatchCapabilityEvent !== 'function') {
        throw new Error('Executor does not implement dispatchCapabilityEvent');
      }
      const passReply = await instance.dispatchCapabilityEvent('peer', 'before-execute', { action: 'pass' }, 500);
      if (passReply !== undefined) throw new Error('Expected undefined for pass-through bail reply');
      const denyReply = await instance.dispatchCapabilityEvent('peer', 'before-execute', { action: 'deny' }, 500) as { deny?: string } | undefined;
      if (denyReply?.deny !== 'blocked-by-worker') throw new Error('Expected structured bail deny reply');
      const zeroReply = await instance.dispatchCapabilityEvent('peer', 'before-execute', { action: 'zero' }, 500);
      if (zeroReply !== 0) throw new Error('Expected falsy 0 bail reply to be preserved');
      const falseReply = await instance.dispatchCapabilityEvent('peer', 'before-execute', { action: 'false' }, 500);
      if (falseReply !== false) throw new Error('Expected falsy false bail reply to be preserved');
      const nullReply = await instance.dispatchCapabilityEvent('peer', 'before-execute', { action: 'null' }, 500);
      if (nullReply !== null) throw new Error('Expected null bail reply to be preserved');
      return;
    }
    if (scenario === 'lifecycle' || scenario === 'navigation') {
      await instance.ready;
      const probe = await instance.probe();
      if (!probe || probe.emptyRender || probe.rootRect.width <= 0) throw new Error('Missing view probe');
      if (scenario === 'lifecycle') {
        await instance.ping();
        if (await instance.call('echo', 'echo', [42]) !== 42) throw new Error('RPC echo failed');
        instance.terminate();
        const closed = await instance.ping().then(() => false, () => true);
        if (!closed || container.querySelector('iframe')) throw new Error('Termination did not retire the instance');
        return;
      }
      const frame = container.querySelector('iframe');
      if (!frame) throw new Error('Missing view frame');
      frame.srcdoc = '<p>Navigation fixture</p>';
    }
    const reason = String(await failure);
    const expected = { 'message-size': /size|limit|large/i, 'message-rate': /rate/i, navigation: /./ }[scenario];
    if (scenario === 'navigation' && container.querySelector('iframe')) throw new Error('Unapproved navigation retained a live frame');
    if (!expected.test(reason)) throw new Error(`Unexpected failure for ${scenario}: ${reason}`);
  }
  try { await Promise.race([check(), deadline]); }
  finally { clearTimeout(timer); controller.abort(); instance.terminate(); }
}
