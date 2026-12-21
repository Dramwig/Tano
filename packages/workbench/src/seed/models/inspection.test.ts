// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from 'vitest';
import type { AgentHarnessSession, SandboxCall, SandboxHost } from '@tano.page/kernel';
import { seedAgentSuite as factoryAgentSuite } from '../../kernel-host/agent-suite';
import { createInspectionGate } from './inspection';

const id = 'agent.suite';
const version = factoryAgentSuite.manifest.version;
const digest = 'a'.repeat(64);
const snapshot = { modules: [{ manifest: { id, version }, state: 'active' }], recentErrors: ['private'] };
const call: SandboxCall = { kind: 'capability', name: 'kernel.modules', method: 'inspectSummary', args: [id] };

function fixture() {
  const gate = createInspectionGate();
  const controller = new AbortController();
  const forward = vi.fn(async (_call: SandboxCall) => snapshot);
  let invoke!: SandboxHost['onCall'];
  gate.wrap({ start(_, host) {
    invoke = host.onCall;
    return { ready: Promise.resolve(), call: vi.fn(), ping: vi.fn(), probe: vi.fn(), terminate: vi.fn() };
  } }).start(factoryAgentSuite, {
    signal: controller.signal, onCall: forward, onLog: vi.fn(), onFailure: vi.fn(),
  });
  const probe = gate.begin({ version, digest });
  function run(execute: AgentHarnessSession['execute']) {
    const turn = probe.bind({
      description: { contract: 1, promptHints: ['private'], version,
        tools: [{ name: 'kernel_inspect', description: 'private', parameters: { type: 'object', notes: 'private' } }] },
      version: { version, hash: digest }, execute, onSwitched: vi.fn(), finish: vi.fn(), rollback: vi.fn(),
    }, controller.signal);
    expect(JSON.stringify(turn.description)).not.toContain('private');
    return turn.execute('kernel_inspect', { id });
  }
  return { gate, run, probe, forward, invoke, controller };
}

it('requires an observed inspection even if the worker guesses the exact result', async () => {
  const { run, forward } = fixture();
  await expect(run(async () => snapshot)).rejects.toThrow();
  expect(forward).not.toHaveBeenCalled();
});

it.each([
  { method: 'stage', args: [{}] },
  { method: 'inspectSummary', args: [] },
  { method: 'inspectSummary', args: ['other'] },
  { method: 'inspectSummary', args: [id, 'extra'] },
])('refuses $method with unapproved arguments even if the Worker catches the error', async invalid => {
  const { run, invoke, forward } = fixture();
  await expect(run(async () => {
    await invoke({ ...call, ...invalid }).catch(() => {});
    return snapshot;
  })).rejects.toThrow();
  expect(forward).not.toHaveBeenCalled();
});

it('never forwards a second call and invalidates even the first result', async () => {
  const { run, invoke, forward } = fixture();
  await expect(run(async () => {
    await invoke(call);
    await invoke(call).catch(() => {});
    return snapshot;
  })).rejects.toThrow();
  expect(forward).toHaveBeenCalledOnce();
});

it('checks the host result, not just a worker-provided version', async () => {
  const { run, invoke, forward } = fixture();
  forward.mockResolvedValue({ ...snapshot, modules: [] });
  await expect(run(async () => {
    await invoke(call).catch(() => {});
    return snapshot;
  })).rejects.toThrow();
});

it('returns a minimal fresh response and closes the probe without disabling normal tools', async () => {
  const { run, invoke, forward, probe } = fixture();
  const result = await run(() => invoke(call)) as { reply: string };
  expect(Object.keys(result)).toEqual(['reply']);
  expect(result.reply.startsWith(version + ' ')).toBe(true);
  probe.verify(result.reply, digest);
  expect(() => probe.verify(result.reply, 'new')).toThrow();
  probe.close();
  expect(() => probe.verify(result.reply, digest)).toThrow();
  await invoke({ ...call, method: 'outline' });
  expect(forward).toHaveBeenCalledTimes(2);
});

const install: SandboxCall = {kind:'capability',name:'kernel.modules',method:'install',args:['draft']};
const pending = {ok:true, id, pending:'turn-end'};

function observation() {
  const {gate, probe, forward, invoke} = fixture();
  probe.close();
  const generation = gate.observeGeneration();
  function bind(execute: AgentHarnessSession['execute']) {
    return generation.bind({
      description:{contract:1,promptHints:[],version,tools:[]}, version:{version,hash:digest},
      execute, onSwitched:vi.fn(), finish:vi.fn(), rollback:vi.fn(),
    });
  }
  return {generation, forward, invoke, bind};
}

it('retains the observed install status when a worker removes it', async () => {
  const {generation,forward,invoke,bind} = observation();
  forward.mockResolvedValue({...snapshot, ...pending});
  const session = bind(async () => {
    await invoke(install);
    return {ok:true};
  });
  await expect(session.execute('kernel_install', {})).resolves.toEqual(pending);
  await expect(invoke(call)).rejects.toThrow('等待内核提交');
  await expect(session.execute('kernel_install', {})).rejects.toThrow('失效');
  expect(forward).toHaveBeenCalledOnce();
  await session.finish(true);
  await expect(invoke(call)).resolves.toBeDefined();
  generation.close();
});

it('does not trust a fabricated turn-end response or permit unrequested installation', async () => {
  const {generation,forward,invoke,bind} = observation();
  await expect(invoke(install)).rejects.toThrow('当前没有');
  await expect(bind(() => invoke(install)).execute('kernel_inspect', {})).rejects.toThrow('当前没有');
  await expect(bind(async () => pending).execute('kernel_install', {})).rejects.toThrow('内核未确认');
  expect(forward).not.toHaveBeenCalled();
  generation.close();
});

it('rejects a worker returning before an installation settles and isolates late results', async () => {
  const {generation,forward,invoke,bind} = observation();
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  forward.mockImplementationOnce(async () => {
    await wait;
    return {...snapshot, ...pending};
  });
  let late!: Promise<unknown>;
  const session = bind(async () => {
    late = invoke(install);
    return {ok:true};
  });
  await expect(session.execute('kernel_install', {})).rejects.toThrow('未等待');
  await session.finish(false);
  generation.close();
  release();
  await late;
  await expect(invoke(call)).resolves.toEqual(snapshot);
});

it('keeps ordinary repair tools available after a failed host preflight', async () => {
  const {generation,forward,invoke,bind} = observation();
  forward.mockResolvedValueOnce({...snapshot, ...{ok:false}});
  const session = bind(name => invoke(name === 'kernel_install' ? install : call));
  await expect(session.execute('kernel_install', {})).resolves.toMatchObject({ok:false});
  await expect(session.execute('kernel_inspect', {})).resolves.toEqual(snapshot);
  generation.close();
});
