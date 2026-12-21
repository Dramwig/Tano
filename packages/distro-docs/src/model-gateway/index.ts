// SPDX-License-Identifier: Apache-2.0
import { createApp } from 'vue';
import type { CapabilityCaller } from '@tano.page/kernel';
import type { FactoryContributionDefinition } from '@tano.page/workbench/shell/contributions/types';
import { claimNativeActivation } from '@tano.page/workbench/platform/native-bridge';
import { panelStatus, type NativeStatus } from './status';

const openers = new WeakMap<AbortSignal, () => void>();
export const modelGatewayContribution: FactoryContributionDefinition = {
  id: 'model-gateway',
  requires: ['models.providers', 'models.completion', 'workbench.factory.commands'],
  provides: ['models.gateway', 'models.gateway.admin'],
  create: (_, signal) => ({
    commands: [{
      id: 'models.gateway.manage',
      label: '管理模型网关',
      run: () => { if (signal && !signal.aborted) openers.get(signal)?.(); },
    }],
  }),
  activate({ native, mobile }, ctx) {
    if (!ctx || !native || mobile) return;
    const signal = ctx.signal;
    const activation = claimNativeActivation('tano.model-gateway', () => {
      if (disposed) return;
      retire();
      ctx.reportFailure(new Error('模型网关原生授权已失效'));
      ctx.requestDeactivation?.();
    });
    const status = () => manage<NativeStatus>('model_gateway_status');
    function checkLive() {
      if (disposed || signal.aborted) throw new Error('模型网关已停用');
    }
    let internalToken = '';
    async function manage<T>(command: string, args?: Record<string, unknown>) {
      checkLive();
      const result = await (args ? activation.invoke<T>(command, args) : activation.invoke<T>(command));
      checkLive();
      if (command === 'model_gateway_configure') internalToken = '';
      if (args?.id === 'tano.agent-harness') {
        if (command === 'model_gateway_issue_client' && typeof result === 'string') internalToken = result;
        if (command === 'model_gateway_revoke_client') internalToken = '';
      }
      return result;
    }
    const root = document.createElement('div');
    document.body.append(root);
    let disposed = false;
    let unmount: (() => void) | undefined;
    const ready = activation.ready.then(async () => {
      const { default: Management } = await import('./Management.vue');
      if (disposed) return;
      const app = createApp(Management, { invoke: manage });
      const surface = app.mount(root) as unknown as { open(): void };
      unmount = () => app.unmount();
      openers.set(signal, () => surface.open());
    });
    function retire() {
      if (disposed) return;
      disposed = true;
      internalToken = '';
      openers.delete(signal);
      try { unmount?.(); } finally { root.remove(); }
    }
    signal.addEventListener('abort', retire, { once: true });
    ctx.onDispose(async () => {
      signal.removeEventListener('abort', retire);
      try { retire(); } finally { await activation.release(); }
    });
    ctx.waitUntilReady?.(ready);
    ctx.provide('models.gateway.admin', {
      forCaller({ manifest }: CapabilityCaller) {
        if (manifest.domain !== 'sandboxed' || manifest.id !== 'tano.model-gateway-panel') {
          throw new Error('未授权查看模型网关状态');
        }
        return { status: async () => panelStatus(await status()) };
      },
    }, { reads: ['status'] });
    ctx.provide('models.gateway', {
      forCaller({ manifest }: CapabilityCaller) {
        if (manifest.domain !== 'trusted' || manifest.origin !== 'factory' || manifest.id !== 'tano.agent-harness') {
          throw new Error('此模块无权调用模型网关');
        }
        return { async status() {
          const { running, clients } = await status();
          const aliases = clients.find(client => client.id === 'tano.agent-harness')?.aliases ?? [];
          return { running, aliases: internalToken ? aliases : [] };
        }, complete(input: unknown, session: string) {
          checkLive();
          if (!internalToken) throw new Error('请在模型网关中为 tano.agent-harness 签发本机密钥，或重新选择连接');
          return manage('model_gateway_complete', { token: internalToken, body: JSON.stringify(input), session });
        } };
      },
    }, { reads: ['status'], writes: ['complete'] });
  },
};
