// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  SANDBOX_LIMITS,
  type SandboxCall,
  type SandboxExecutor,
  type SandboxHost,
  type SandboxInstance,
} from '@tano.page/kernel';
import { createKernelWorkerPrelude, createPackagePackets } from '@tano.page/kernel/sandbox-glue';
import type { ExecutablePluginManifest, PluginPackage, Workspace } from '@tano.page/protocol';
import { PluginPackageCache } from '../catalog/packages';
import { PluginExecutionHost, type PluginRuntimeState } from '../host';
import { PLUGIN_SANDBOX_LIMITS } from './plugin-sandbox-executor';

/**
 * In-process `@tano.page/kernel` `SandboxExecutor` that executes the REAL `createKernelWorkerPrelude`
 * and `createTanoWorkerCompatSource` (injected by `createManagedPluginSandboxController`) without
 * needing a real browser WebWorker. Exercises the exact wire protocol, `globalThis.kernel`,
 * `globalThis.tano`, structured `TanoPluginError`, `tano.settings.onDidChange`, and `onDeactivate`.
 */
function createInProcessRealKernelExecutor(): SandboxExecutor {
  return {
    start(pkg, host: SandboxHost): SandboxInstance {
      const limits = { ...SANDBOX_LIMITS, ...PLUGIN_SANDBOX_LIMITS };
      const packets = createPackagePackets(limits, false);
      const prelude = createKernelWorkerPrelude(pkg.manifest, host.interactive, PLUGIN_SANDBOX_LIMITS);
      let closed = false;
      let resolveReady!: () => void;
      let rejectReady!: (err: Error) => void;
      const ready = new Promise<void>((res, rej) => {
        resolveReady = res;
        rejectReady = rej;
      });
      void ready.catch(() => {});

      const pending = new Map<
        string,
        { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
      >();
      const workerListeners = new Map<string, Set<(event: { data: unknown }) => void>>();

      function postToWorker(msg: Record<string, unknown>) {
        if (closed) return;
        for (const packet of packets.encode(msg, false)) {
          const cloned = structuredClone(packet);
          queueMicrotask(() => {
            if (closed) return;
            for (const fn of workerListeners.get('message') ?? []) fn({ data: cloned });
          });
        }
      }

      const workerGlobal = {
        postMessage(packet: unknown) {
          if (closed) return;
          const decoded = packets.decode(structuredClone(packet));
          if (!decoded) return;
          const msg = decoded.value as Record<string, unknown>;
          if (msg.type === 'ready') {
            resolveReady();
          } else if (msg.type === 'failed') {
            const err = new Error(String(msg.error));
            rejectReady(err);
            host.onFailure(err);
          } else if (msg.type === 'log') {
            host.onLog(msg.level as 'info' | 'warn' | 'error', String(msg.message), msg.data);
          } else if (msg.type === 'pong' || msg.type === 'invoked') {
            const entry = pending.get(String(msg.id));
            if (!entry) return;
            clearTimeout(entry.timer);
            pending.delete(String(msg.id));
            if (typeof msg.error === 'string') entry.reject(new Error(msg.error));
            else entry.resolve(msg.result);
          } else if (msg.type === 'call') {
            const id = Number(msg.id);
            const req = msg.request as SandboxCall;
            void host.onCall(req).then(
              (result) => postToWorker({ type: 'result', id, result: result ?? null }),
              (error) => {
                const errObj = error as { message?: string; code?: string; retryable?: boolean };
                postToWorker({
                  type: 'result',
                  id,
                  error: errObj?.message ?? String(error),
                  ...(typeof errObj?.code === 'string'
                    ? { code: errObj.code, retryable: Boolean(errObj.retryable) }
                    : {}),
                });
              },
            );
          }
        },
        addEventListener(type: string, handler: (event: { data: unknown }) => void) {
          const set = workerListeners.get(type) ?? new Set();
          set.add(handler);
          workerListeners.set(type, set);
        },
        console: { log() {}, info() {}, warn() {}, error() {}, debug() {} },
        setTimeout,
        clearTimeout,
        TextEncoder,
        TextDecoder,
        Object,
        Promise,
        Map,
        Set,
        Proxy,
        Array,
        Error,
        JSON,
        Number,
        String,
        Boolean,
        Math,
        Date,
        RegExp,
      };
      const globalProxy = new Proxy(workerGlobal, {
        has: () => true,
        get(target, prop) {
          if (prop === 'globalThis' || prop === 'self') return globalProxy;
          return Reflect.get(target, prop);
        },
        set(target, prop, value) {
          return Reflect.set(target, prop, value);
        },
        defineProperty(target, prop, desc) {
          return Reflect.defineProperty(target, prop, desc);
        },
      });

      const fullCode = `with (globalThis) {\n${prelude}\n(async () => {\n${pkg.worker}\n})().then(() => postMessage({ type: 'ready' }), error => postMessage({ type: 'failed', error: String(error) }));\n}`;
      const run = new Function('globalThis', fullCode);
      queueMicrotask(() => {
        if (!closed) run(globalProxy);
      });

      function sendReq(body: Record<string, unknown>, timeoutMs = 15000): Promise<unknown> {
        const id = crypto.randomUUID();
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            pending.delete(id);
            reject(new Error('Sandbox request timed out'));
          }, timeoutMs);
          pending.set(id, { resolve, reject, timer });
          postToWorker({ ...body, id });
        });
      }

      return {
        ready,
        call: (name, method, args, timeoutMs) =>
          sendReq({ type: 'invoke', name, method, args }, timeoutMs ?? 15000),
        ping: async () => {
          await sendReq({ type: 'ping' }, 2000);
        },
        probe: async () => undefined,
        emitEvent(name, payload) {
          postToWorker({ type: 'event', name, payload });
        },
        emitCapabilityEvent(capability, event, payload) {
          postToWorker({ type: 'capability-event', capability, event, payload });
        },
        terminate() {
          closed = true;
          for (const entry of pending.values()) {
            clearTimeout(entry.timer);
            entry.reject(new Error('closed'));
          }
          pending.clear();
        },
        dispose() {
          postToWorker({ type: 'deactivate' });
          closed = true;
        },
      };
    },
  };
}

describe('Real @tano.page/kernel worker prelude + tano-worker-shim integration', () => {
  it('routes unmodified Plugin V2 tano.* calls through @tano.page/kernel capabilities, enforces permissions with TanoPluginError, and delivers settings.changed events', async () => {
    const storageMap = new Map<string, string>();
    const storage = {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storageMap.set(k, v);
      },
    };
    const manifest: ExecutablePluginManifest = {
      manifestVersion: 2,
      apiVersion: 1,
      id: 'shim-e2e',
      name: 'Shim E2E',
      version: '1.0.0',
      description: 'Tests unmodified Plugin V2 source running on @tano.page/kernel prelude + shim',
      objectTypes: [],
      relationTypes: [],
      permissions: ['documents.read', 'storage'],
      networkOrigins: [],
      nativeCommands: [],
      commands: [{ id: 'run', label: 'Run' }],
      views: [],
      settingsSchema: [{ key: 'prefix', label: '前缀', type: 'string', default: 'hi' }],
    };
    const pkg: PluginPackage = {
      packageVersion: 1,
      manifest,
      source: `
        const seenSettingEvents = [];
        const seenDomainEvents = [];
        tano.settings.onDidChange(ev => {
          seenSettingEvents.push(ev.keys);
          void tano.notify('settings:' + JSON.stringify(seenSettingEvents));
        });
        tano.events.subscribe(ev => {
          seenDomainEvents.push(ev.type);
          void tano.notify('events:' + JSON.stringify(seenDomainEvents));
        });
        await tano.commands.register('run', async () => {
          const ctx = await tano.context();
          const docs = await tano.documents.list();
          await tano.storage.set('k', ctx.settings.prefix + ':' + docs.length);
          const stored = await tano.storage.get('k');
          let deniedCode = '';
          let deniedName = '';
          try {
            await tano.documents.create('evil.md', 'nope');
          } catch (err) {
            deniedCode = err.code;
            deniedName = err.name;
          }
          await tano.notify(JSON.stringify({ stored, deniedCode, deniedName }));
        });
      `,
    };
    const integrity = await new PluginPackageCache(storage).put(pkg);
    const accessCall = vi.fn(async (method: string) => {
      if (method === 'documents.list') return [{ id: 'd1', path: 'a.md', name: 'a.md', readOnly: false }];
      return null;
    });

    let states: PluginRuntimeState[] = [];
    const host = new PluginExecutionHost(
      { call: accessCall },
      (next) => {
        states = next;
      },
      { host: { coreVersion: '0.19.0', platform: 'web' } },
      storage,
      createInProcessRealKernelExecutor(),
    );

    const workspace: Workspace = { id: 'ws-shim', name: 'WS', path: '/ws', files: [] };
    host.sync(workspace, [
      {
        manifest,
        enabled: true,
        authorized: true,
        scope: 'workspace',
        rule: { manifest, integrity, mode: 'recommended', settings: { prefix: 'ok' } },
      },
    ]);

    await vi.waitFor(() => expect(states[0]?.status).toBe('running'));
    expect(states[0]?.commands.map((c) => c.id)).toEqual(['run']);

    await host.invoke('shim-e2e', 'command', 'run', {});
    expect(JSON.parse(states[0]!.message)).toEqual({
      stored: 'ok:1',
      deniedCode: 'PERMISSION_DENIED',
      deniedName: 'TanoPluginError',
    });
    expect(accessCall).toHaveBeenCalledWith('documents.list', {}, expect.any(Function));
    expect(accessCall).not.toHaveBeenCalledWith('documents.create', expect.anything(), expect.anything());

    host.notifySettingsChanged('shim-e2e', ['prefix'], { prefix: 'next' });
    await vi.waitFor(() => expect(states[0]?.message).toBe('settings:[["prefix"]]'));

    // Capability-gated push events: objects.changed is NOT delivered (undeclared), documents.changed IS delivered!
    host.notify({ type: 'objects.changed', changes: [{ id: 'o1', kind: 'updated' }] });
    host.notify({ type: 'documents.changed', changes: [{ id: 'd1', kind: 'updated' }] });
    await vi.waitFor(() => expect(states[0]?.message).toBe('events:["documents.changed"]'));

    host.dispose();
  });

  it('forwards optional createParents options in tano.documents.create through the kernel capability', async () => {
    const storageMap = new Map<string, string>();
    const storage = {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storageMap.set(k, v);
      },
    };
    const manifest: ExecutablePluginManifest = {
      manifestVersion: 2,
      apiVersion: 1,
      id: 'shim-create-parents',
      name: '自动建目录测试',
      version: '1.0.0',
      description: '验证 documents.create options 透传',
      objectTypes: [],
      relationTypes: [],
      permissions: ['documents.write'],
      networkOrigins: [],
      nativeCommands: [],
      commands: [{ id: 'run', label: '运行', menus: ['workspace'] }],
      views: [],
    };
    const pkg: PluginPackage = {
      packageVersion: 1,
      manifest,
      source: `
        await tano.commands.register('run', async () => {
          await tano.documents.create('a.md', 'plain');
          await tano.documents.create('日记/2026/a.md', 'nested', { createParents: true });
        });
      `,
    };
    const integrity = await new PluginPackageCache(storage).put(pkg);
    const accessCall = vi.fn(async (_method: string, params: Record<string, unknown>) => ({
      id: 'd1',
      path: String(params.path ?? ''),
    }));

    let states: PluginRuntimeState[] = [];
    const host = new PluginExecutionHost(
      { call: accessCall },
      (next) => {
        states = next;
      },
      { host: { coreVersion: '0.20.0', platform: 'web' } },
      storage,
      createInProcessRealKernelExecutor(),
    );

    const workspace: Workspace = { id: 'ws-create-parents', name: 'WS', path: '/ws', files: [] };
    host.sync(workspace, [
      {
        manifest,
        enabled: true,
        authorized: true,
        scope: 'workspace',
        rule: { manifest, integrity, mode: 'recommended', settings: {} },
      },
    ]);

    await vi.waitFor(() => expect(states[0]?.status).toBe('running'));
    await host.invoke('shim-create-parents', 'command', 'run', {});

    expect(accessCall).toHaveBeenNthCalledWith(
      1,
      'documents.create',
      { path: 'a.md', content: 'plain' },
      expect.any(Function),
    );
    expect(accessCall).toHaveBeenNthCalledWith(
      2,
      'documents.create',
      { path: '日记/2026/a.md', content: 'nested', options: { createParents: true } },
      expect.any(Function),
    );
    host.dispose();
  });
});
