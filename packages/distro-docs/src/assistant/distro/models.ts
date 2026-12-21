// SPDX-License-Identifier: Apache-2.0
import { claimNativeActivation, isNativeRuntime, type InvokeArgs } from '@tano.page/workbench/platform/native-bridge';
import { createApp } from 'vue';
import type { FactoryContributionDefinition } from '@tano.page/workbench/shell/contributions/types';
import { createSeedModelClient, provideModels } from '@tano.page/workbench/seed/models';

const openers = new WeakMap<AbortSignal, () => Promise<void>>();
export const modelsContribution: FactoryContributionDefinition = {
  id: 'models',
  requires: ['workbench.factory.commands'],
  provides: ['models.providers', 'models.completion'],
  create: (_, signal) => ({
    commands: [{ id: 'models.connection', label: '授权或撤销模型连接', run: () => signal && !signal.aborted ? openers.get(signal)?.() : undefined }],
  }),
  activate({ native, mobile }, ctx) {
    if (!ctx) return;
    const client = createSeedModelClient();
    const { signal } = ctx;
    let retired = false;
    let destroy: (() => void) | undefined;
    function retire() {
      if (retired) return;
      retired = true;
      signal.removeEventListener('abort', retire);
      openers.delete(signal);
      try { client.revoke(); } finally { destroy?.(); }
    }
    const lease = native && !mobile && isNativeRuntime() ? claimNativeActivation('tano.models', () => {
      if (retired || signal.aborted) return;
      try { retire(); } finally {
        ctx.reportFailure(new Error('模型连接原生授权已失效'));
        ctx.requestDeactivation?.();
      }
    }) : undefined;
    if (lease) {
      ctx.waitUntilReady?.(lease.ready);
      ctx.onDispose(lease.release);
    }
    const dispatch = lease ? <T>(cmd: string, args?: InvokeArgs) => lease.invoke<T>('document_' + cmd, args) : undefined;
    provideModels(ctx, client, ['tano.agent-harness', 'tano.model-gateway', 'tano.session', 'tano.assistant']);
    let show: (() => void) | undefined;
    const open = async () => {
      if (retired || signal.aborted) return;
      if (show) return show();
      const { default: Connection } = await import('./models/Connection.vue');
      if (retired || signal.aborted || destroy) return;
      const root = document.createElement('div');
      document.body.append(root);
      const app = createApp(Connection, { client, desktop: native && !mobile, dispatch });
      const modal = app.mount(root) as unknown as { open(): void };
      destroy = () => { app.unmount(); root.remove(); };
      show = () => modal.open();
      show();
    };
    openers.set(signal, open);
    signal.addEventListener('abort', retire, { once: true });
    return retire;
  },
};
