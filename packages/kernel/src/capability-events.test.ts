// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  KERNEL_ABI_VERSION,
  createKernel,
  type ModuleContext,
  type ModuleVersion,
  type SandboxExecutor,
  type SandboxHost,
  type SandboxedModulePackage,
} from './index.js';

describe('Capability-gated push event subscriptions (ABI 1 additive)', () => {
  it('delivers events only to active modules that declared the capability and cleans up on unsubscribe or unload', async () => {
    const hosts = new Map<string, SandboxHost>();
    const received = new Map<string, Array<{ capability: string; event: string; payload: unknown }>>();
    const history = new Map<string, readonly ModuleVersion[]>();

    const sandboxExecutor: SandboxExecutor = {
      start(pkg, host) {
        const id = pkg.manifest.id;
        hosts.set(id, host);
        received.set(id, []);
        return {
          ready: Promise.resolve(),
          call: async () => null,
          ping: async () => {},
          probe: async () => undefined,
          emitCapabilityEvent(capability, event, payload) {
            received.get(id)?.push({ capability, event, payload });
          },
          terminate() {
            hosts.delete(id);
          },
        };
      },
    };

    const kernel = createKernel({
      sandboxExecutor,
      bootGuard: { read: () => [], setPending() {} },
      moduleStore: {
        ids: () => [...history.keys()],
        history: (id) => history.get(id) ?? [],
        save: (id, versions) => history.set(id, versions),
      },
      sandboxObserveMs: 0,
      approve: async () => true,
    });

    let providerCtx!: ModuleContext;
    await kernel.load({
      manifest: {
        id: 'host.provider',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        provides: ['data.read'],
      },
      activate(ctx) {
        providerCtx = ctx;
        ctx.provide('data.read', { list: () => [] }, { reads: ['list'], events: ['changed'] });
      },
    });

    const installPkg = async (id: string, requires: SandboxedModulePackage['manifest']['requires']) => {
      const staged = await kernel.stage({
        manifest: {
          id,
          version: '1.0.0',
          abi: KERNEL_ABI_VERSION,
          origin: 'user',
          domain: 'sandboxed',
          ...(requires ? { requires } : {}),
        },
        worker: '// ok',
      });
      if (!staged.ok) throw new Error(staged.error);
      const installed = await kernel.install(staged.draftId);
      if (!installed.ok) throw new Error(installed.error);
    };

    await installPkg('reader.mod', [{ name: 'data.read' }]);
    await installPkg('unprivileged.mod', []);

    // Authorized module subscribes and receives events
    await hosts.get('reader.mod')!.onCall({ kind: 'subscribe', name: 'data.read', event: 'changed' });

    // Module without capability is rejected on subscribe
    await expect(
      hosts.get('unprivileged.mod')!.onCall({ kind: 'subscribe', name: 'data.read', event: 'changed' }),
    ).rejects.toThrow(/did not declare required capability "data.read"/);

    // Undeclared event name is rejected
    await expect(
      hosts.get('reader.mod')!.onCall({ kind: 'subscribe', name: 'data.read', event: 'unknown' }),
    ).rejects.toThrow(/does not declare event "unknown"/);

    providerCtx.emitCapabilityEvent('data.read', 'changed', { seq: 1 });
    expect(received.get('reader.mod')).toEqual([
      { capability: 'data.read', event: 'changed', payload: { seq: 1 } },
    ]);
    expect(received.get('unprivileged.mod')).toEqual([]);

    // Unsubscribe stops delivery
    await hosts.get('reader.mod')!.onCall({ kind: 'unsubscribe', name: 'data.read', event: 'changed' });
    providerCtx.emitCapabilityEvent('data.read', 'changed', { seq: 2 });
    expect(received.get('reader.mod')).toHaveLength(1);

    // Re-subscribe then unload -> auto-cleanup prevents further delivery
    await hosts.get('reader.mod')!.onCall({ kind: 'subscribe', name: 'data.read', event: 'changed' });
    providerCtx.emitCapabilityEvent('data.read', 'changed', { seq: 3 });
    expect(received.get('reader.mod')).toHaveLength(2);

    await kernel.unload('reader.mod');
    providerCtx.emitCapabilityEvent('data.read', 'changed', { seq: 4 });
    expect(received.get('reader.mod')).toHaveLength(2);
  });
});
