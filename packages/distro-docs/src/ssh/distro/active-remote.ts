// SPDX-License-Identifier: Apache-2.0
import { getActiveUnifiedSpace, PERSONAL_SPACE_ID } from '@tano.page/workspace/workspace/adapter';
import type { Workspace } from '@tano.page/protocol';

export function activeSshWorkspace(store: {
  workspace?: Workspace | null;
  active?: { path: string } | null;
}): Workspace | undefined {
  if (store.workspace?.remote?.kind === 'ssh') return store.workspace;
  if (store.workspace?.id !== PERSONAL_SPACE_ID) return;
  const space = getActiveUnifiedSpace();
  const focused = space?.resolveMount(store.active?.path ?? '')?.mount;
  if (focused?.mode === 'ssh') return focused.workspace;
  return space?.listMounts().find((mount) => mount.mode === 'ssh')?.workspace;
}
