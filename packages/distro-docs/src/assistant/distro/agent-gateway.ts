// SPDX-License-Identifier: Apache-2.0
import type { FactoryContributionDefinition } from '@tano.page/workbench/shell/contributions/types';
import { startDesktopLiveBridge } from '../agents/live-bridge';

/** Desktop-only trusted transport. No assistant store, model or editor is required.
 * The host can expose running state, never the listener token or its local address. */
export const agentGatewayContribution: FactoryContributionDefinition = {
  id: 'agent-gateway',
  provides: ['agent.gateway'],
  requires: ['workbench.agent-tools', { name: 'workspace.session', optional: true }],
  create: () => ({}),
  activate({ native, mobile, pinia }, ctx) {
    if (!native || mobile || !ctx) return;
    const gateway = startDesktopLiveBridge(
      pinia,
      () => !!ctx.optionalCapability<{ current(): unknown }>('workspace.session')?.current(),
      () => {
        if (ctx.signal.aborted) return;
        ctx.reportFailure(new Error('外部 Agent 网关原生授权已失效'));
        ctx.requestDeactivation?.();
      },
    );
    ctx.onDispose(gateway.stop);
    ctx.waitUntilReady?.(gateway.ready);
    ctx.provide('agent.gateway', { status: gateway.status }, { reads: ['status'] });
  },
};
