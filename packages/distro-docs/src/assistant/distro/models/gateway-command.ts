// SPDX-License-Identifier: Apache-2.0
import { createApp } from 'vue';
import { t } from '@tano.page/workbench/i18n/i18n';
import type { FactoryCapabilityContext } from '@tano.page/workbench/shell/contributions/types';

interface Gateway {
  status(): Promise<{ running: boolean; aliases: string[] }>;
  complete(input: unknown, session: string): Promise<{
    choices: { message: { content: string }; finish_reason: string }[];
  }>;
}
const openers = new WeakMap<AbortSignal, () => Promise<void>>();
export function gatewayCommand(signal?: AbortSignal) {
  return { id: 'agent-harness.gateway', label: t('通过模型网关提问'), run: () => signal && openers.get(signal)?.() };
}

// The harness never retries this route through a direct connection. Each
// question starts a clean session with no workspace, tools or prior chat.
export function gatewayConsumer(ctx: FactoryCapabilityContext, signal = ctx.signal) {
  function check() {
    ctx.signal.throwIfAborted();
    signal.throwIfAborted();
  }
  const unavailable = () => new Error(t('模型网关不可用，请重新选择连接并检查本机授权。'));
  async function routes() {
    check();
    const gateway = ctx.optionalCapability<Gateway>('models.gateway');
    if (!gateway) throw unavailable();
    const status = await gateway.status();
    check();
    if (!status.running || !status.aliases.length) throw unavailable();
    return { gateway, aliases: status.aliases };
  }
  return {
    async aliases() { return (await routes()).aliases; },
    async ask(alias: string, prompt: string) {
      const { gateway, aliases } = await routes();
      check();
      if (!aliases.includes(alias) || !prompt.trim() || prompt.length > 8192) throw unavailable();
      const result = await gateway.complete({ model: alias, messages: [{ role: 'user', content: prompt }],
        stream: false, max_tokens: 1024 }, crypto.randomUUID());
      check();
      const answer = result?.choices?.[0];
      if (answer?.finish_reason !== 'stop' || typeof answer.message?.content !== 'string') throw unavailable();
      return answer.message.content;
    },
  };
}
export function bindGatewayCommand(ctx: FactoryCapabilityContext, signal: AbortSignal) {
  let dispose: (() => void) | undefined;
  let show: (() => void) | undefined;
  const open = async () => {
    const { default: Dialog } = await import('./GatewayQuestion.vue');
    if (ctx.signal.aborted || signal.aborted) return;
    if (!show) {
      const root = document.createElement('div');
      document.body.append(root);
      const app = createApp(Dialog, { client: gatewayConsumer(ctx, signal) });
      const view = app.mount(root) as unknown as { open(): void };
      dispose = () => { app.unmount(); root.remove(); };
      show = () => view.open();
    }
    show();
  };
  openers.set(ctx.signal, open);
  signal.addEventListener('abort', () => {
    if (openers.get(ctx.signal) === open) openers.delete(ctx.signal);
    dispose?.();
  }, { once: true });
}
