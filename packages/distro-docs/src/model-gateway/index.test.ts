// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createPinia } from 'pinia';
import { expect, it, vi } from 'vitest';
import type { CapabilityCaller } from '@tano.page/kernel';
import type { FactoryCapabilityContext } from '@tano.page/workbench/shell/contributions/types';
import { modelGatewayContribution } from './index';

let lose: () => void;
const { invoke, release } = vi.hoisted(() => ({ invoke: vi.fn(), release: vi.fn() }));
vi.mock('@tano.page/workbench/platform/native-bridge', () => ({
  claimNativeActivation: (_id: string, lost: () => void) => { lose = lost; return { ready: Promise.resolve(), invoke, release }; },
}));

it('limits sandbox status to the panel and exposes no credential or configuration mutation methods', async () => {
  type Factory = { forCaller(c: CapabilityCaller): { status(): Promise<unknown>; complete?(): unknown } };
  const providers = new Map<string,Factory>();
  const calls: (() => void | Promise<void>)[] = [];
  let ready: Promise<void> | undefined;
  const ctx = {
    signal: new AbortController().signal,
    onDispose: (cb: () => void | Promise<void>) => calls.push(cb),
    waitUntilReady: (p: Promise<void>) => { ready = p; },
    provide: (id: string, factory: Factory) => providers.set(id, factory),
  } as unknown as FactoryCapabilityContext;
  modelGatewayContribution.activate!({ native:true, mobile:false, pinia:createPinia(), store:{} },ctx);
  await ready;
  const caller = (id: string, domain = 'sandboxed') => ({manifest:{id,domain,origin:'factory'}} as CapabilityCaller);
  const admin = providers.get('models.gateway.admin')!;
  const gateway = providers.get('models.gateway')!;
  try {
    expect(() => admin.forCaller(caller('other'))).toThrow('未授权');
    expect(() => gateway.forCaller(caller('tano.model-gateway-panel'))).toThrow('无权');
    expect(() => gateway.forCaller(caller('tano.agent-harness','trusted')).complete!()).toThrow('重新选择');
    const panel = admin.forCaller(caller('tano.model-gateway-panel'));
    expect(Object.keys(panel)).toEqual(['status']);
    invoke.mockResolvedValueOnce({
      running: true, port: 16870, aliases: ['private'],
      connections: [{ id: 'private-upstream', health: 'ready', calls: 1, reserved: 1500, budget: 123456, reportedTokens: 19, unreported: 0 }],
      clients: [{ id: 'private-client', remaining: 9000 }],
      routes: [{ alias: 'private', strategy: 'ordered', protocols: ['chat'], lastMatch: { id: 'private-upstream', reason: 'ordered' } }],
    });
    const projected = await panel.status();
    expect(projected).toMatchObject({ running: true, clients: 1, routes: [{ lastMatch: { id: '1', reason: 'ordered' } }] });
    expect(JSON.stringify(projected)).not.toMatch(/private|16870|9000|123456|budget|remaining/);
    expect(invoke.mock.calls).toEqual([['model_gateway_status']]);
  } finally {
    for (const dispose of calls) await dispose();
  }
  expect(release).toHaveBeenCalledTimes(1);
  expect(document.querySelector('dialog')).toBeNull();
});

it('rejects a retired launcher and detaches the new gateway on lease loss', async () => {
  const context = { native:true, mobile:false, pinia:createPinia(), store:{} };
  async function start() {
    const controller = new AbortController();
    let ready!: Promise<void>;
    let dispose!: () => Promise<void>;
    const requestDeactivation = vi.fn();
    const ctx = {
      signal: controller.signal, reportFailure: vi.fn(), requestDeactivation,
      onDispose: (cb: () => Promise<void>) => { dispose = cb; },
      waitUntilReady: (p: Promise<void>) => { ready = p; },
      provide: vi.fn(),
    } as unknown as FactoryCapabilityContext;
    const command = modelGatewayContribution.create(context, controller.signal)!.commands![0]!;
    if (!('run' in command)) throw new Error('Expected direct command');
    modelGatewayContribution.activate!(context,ctx);
    await ready;
    return { run: () => command.run(), requestDeactivation, stop() { controller.abort(); return dispose(); } };
  }
  const first = await start();
  await first.stop();
  const second = await start();
  const dialog = document.querySelector('dialog')!;
  const open = vi.fn();
  dialog.showModal = open;
  try {
    first.run();
    expect(open).not.toHaveBeenCalled();
    second.run();
    expect(open).toHaveBeenCalledOnce();
    lose();
    expect(second.requestDeactivation).toHaveBeenCalledOnce();
    expect(dialog.isConnected).toBe(false);
    second.run();
    expect(open).toHaveBeenCalledOnce();
  } finally {
    await second.stop();
  }
});
