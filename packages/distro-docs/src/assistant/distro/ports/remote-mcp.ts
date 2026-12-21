// SPDX-License-Identifier: Apache-2.0
import type { Pinia } from 'pinia';
import type { FactoryCapabilityContext } from '@tano.page/workbench/shell/contributions/types';

interface RemoteMcp {
  syncMcp(hostId: string): Promise<{ uploaded: boolean; remoteScriptPath: string; nodeVersion: string }>;
}

interface HostPort {
  client: RemoteMcp;
  allHosts(): readonly { id: string; name: string; username: string; host: string }[];
  loadHosts(): Promise<void>;
}

const bridges = new WeakMap<Pinia, () => HostPort | undefined>();

export function remoteHosts(pinia?: Pinia) {
  return pinia && bridges.get(pinia)?.();
}

export function attachRemoteMcp(pinia: Pinia, context?: FactoryCapabilityContext) {
  const current = () => context?.optionalCapability<HostPort>('ssh.hosts');
  bridges.set(pinia, current);
  return () => { if (bridges.get(pinia) === current) bridges.delete(pinia); };
}

export function remoteMcp(pinia?: Pinia) {
  const client = remoteHosts(pinia)?.client;
  if (!client) throw new Error('SSH 模块不可用');
  return client;
}
