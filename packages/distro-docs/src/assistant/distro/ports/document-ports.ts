// SPDX-License-Identifier: Apache-2.0
import type { Pinia } from 'pinia';
import type { AssistantProposal } from '@tano.page/protocol';
import { useWorkbenchRuntime, type WorkbenchRuntime } from '@tano.page/workbench/runtime';
import type { FactoryCapabilityContext } from '@tano.page/workbench/shell/contributions/types';

type Owner = 'panel' | 'harness';
type Consumers = Partial<Record<Owner, FactoryCapabilityContext>>;
const consumers = new WeakMap<WorkbenchRuntime, Consumers>();

export function attachDocumentPorts(pinia: Pinia, owner: Owner, ctx: FactoryCapabilityContext) {
  const runtime = useWorkbenchRuntime(pinia);
  const current = consumers.get(runtime) ?? {};
  current[owner] = ctx;
  consumers.set(runtime, current);
  ctx.onDispose(() => { if (current[owner] === ctx) delete current[owner]; });
}

export function panelCapabilities(runtime: WorkbenchRuntime) {
  return consumers.get(runtime)?.panel;
}

export function extractAttachment(runtime: WorkbenchRuntime, owner: Owner, bytes: Uint8Array, name: string) {
  const port = consumers.get(runtime)?.[owner]?.optionalCapability<{
    extract(bytes: Uint8Array, filename: string): Promise<string>;
  }>('attachments.text');
  if (!port) throw new Error('附件文本提取不可用，请先启用附件预览');
  return port.extract(bytes, name);
}

export function publishProposal(runtime: WorkbenchRuntime, proposal: AssistantProposal) {
  const port = consumers.get(runtime)?.panel?.optionalCapability<{
    publish(proposal: AssistantProposal): Promise<void>;
  }>('suggestions.publish');
  if (!port) throw new Error('请先启用修订建议模块');
  return port.publish(proposal);
}
