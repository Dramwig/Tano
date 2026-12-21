// SPDX-License-Identifier: Apache-2.0
import { computed, shallowRef } from 'vue';
import type { Pinia } from 'pinia';
import type { FactoryCapabilityContext } from '@tano.page/workbench/shell/contributions/types';
import type { useAgentInboxController } from '../agents/agent-controller';

type Controller = ReturnType<typeof useAgentInboxController>;
type Inbox = Pick<Controller, 'configure' | 'session'> & {
  snapshot(): { [K in 'error' | 'tasks' | 'bindings']: Controller[K]['value'] };
};
type Tasks = Pick<Controller, 'cancelTask' | 'retryTask' | 'settle' | 'resume'>;
const contexts = new WeakMap<Pinia, ReturnType<typeof createContext>>();
function createContext() { return shallowRef<FactoryCapabilityContext>(); }
function context(pinia: Pinia) {
  if (!contexts.has(pinia)) contexts.set(pinia, createContext());
  return contexts.get(pinia)!;
}

export function attachInbox(pinia: Pinia, ctx?: FactoryCapabilityContext) {
  const ref = context(pinia);
  ref.value = ctx;
  return () => { if (ref.value === ctx) ref.value = undefined; };
}

export function inboxView(pinia: Pinia) {
  const inbox = () => context(pinia).value?.optionalCapability<Inbox>('agent.inbox');
  const tasks = () => context(pinia).value?.optionalCapability<Tasks>('agent.tasks');
  const absent = () => { throw new Error('Agent 运行环境未启用'); };
  return {
    tasks: computed(() => inbox()?.snapshot().tasks ?? []),
    bindings: computed(() => inbox()?.snapshot().bindings ?? []),
    error: computed(() => inbox()?.snapshot().error ?? ''),
    configure: (...args: Parameters<Inbox['configure']>) => (inbox() ?? absent()).configure(...args),
    session: (id: string) => (inbox() ?? absent()).session(id),
    retryTask: (id: string) => (tasks() ?? absent()).retryTask(id),
    cancelTask: (id: string) => (tasks() ?? absent()).cancelTask(id),
    settle: async () => { await tasks()?.settle(); },
    resume: () => tasks()?.resume(),
  };
}
