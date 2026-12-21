// SPDX-License-Identifier: Apache-2.0
import { resolveCompositionSession } from '@tano.page/workbench/distro/composition';
import { attachDocumentPorts } from './ports/document-ports';
import { activateAssistantNative } from './native';
import { isNativeRuntime } from '@tano.page/workbench/platform/native-bridge';
import { gatewayCommand, bindGatewayCommand } from './models/gateway-command';
import { effectScope } from 'vue';
import type { CapabilityCaller } from '@tano.page/kernel';
import type { FactoryContributionDefinition } from '@tano.page/workbench/shell/contributions/types';
import { useAgentInboxController } from '../agents/agent-controller';

export const harnessContribution: FactoryContributionDefinition = {
  id: 'agent-harness',
  requires: ['models.completion', 'workbench.factory.commands', { name: 'models.gateway', optional: true }, 'workbench.agent-tools', { name: 'execution.runtime', optional: true }, { name: 'attachments.text', optional: true }],
  provides: ['agent.inbox', 'agent.tasks'],
  create: ({ native, mobile }, signal) => native && !mobile ? { commands: [gatewayCommand(signal)] } : {},
  activate({ pinia, native, mobile }, ctx) {
    if (!ctx) return;
    attachDocumentPorts(pinia, 'harness', ctx);
    const lifetime = new AbortController();
    const scope = effectScope(true);
    function stop() {
      lifetime.abort();
      scope.stop();
    }
    ctx.signal.addEventListener('abort', stop, { once: true });
    ctx.onDispose(stop);
    if (native && !mobile) bindGatewayCommand(ctx, lifetime.signal);
    if (native && !mobile && isNativeRuntime()) activateAssistantNative(pinia, 'tano.agent-harness', ctx, stop);
    function guard<A extends unknown[], R>(action: (...args: A) => R) {
      return (...args: A) => {
        lifetime.signal.throwIfAborted();
        return action(...args);
      };
    }
    const inbox = scope.run(() => useAgentInboxController(pinia))!;
    const untrack = resolveCompositionSession(pinia)?.trackWork('tano.agent-harness', inbox.hasRunning);
    if (untrack) ctx.onDispose(untrack);
    const trusted = ({ manifest }: CapabilityCaller) => {
      if (manifest.origin !== 'factory' || manifest.domain !== 'trusted' || manifest.id !== 'tano.assistant') {
        throw new Error('未授权访问任务');
      }
    };
    ctx.provide('agent.inbox', {
      forCaller(caller: CapabilityCaller) {
        trusted(caller);
        return { snapshot: guard(() => ({ tasks: inbox.tasks.value, bindings: inbox.bindings.value, error: inbox.error.value })),
          session: guard(inbox.session), configure: guard(inbox.configure) };
      },
    }, { reads: ['snapshot', 'session'], writes: ['configure'] });
    ctx.provide('agent.tasks', {
      forCaller(caller: CapabilityCaller) {
        trusted(caller);
        return { cancelTask: guard(inbox.cancelTask), retryTask: guard(inbox.retryTask), settle: guard(inbox.settle), resume: guard(inbox.resume) };
      },
    }, { writes: ['cancelTask', 'retryTask', 'settle', 'resume'] });
    return async () => { stop(); await inbox.settle(); };
  },
};
