// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, beforeEach } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { editableDocumentKind } from '@tano.page/protocol';

describe('SSH store and editable code file defaults', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('enables editable code files by default', () => {
    expect(editableDocumentKind('src/index.ts')).toBe('code');
  });

  it('exposes SshStore challenge queue management cleanly', async () => {
    const { useSshStore } = await import('./store');
    const ssh = useSshStore();
    expect(ssh.activeChallenge).toBeNull();
    ssh.challengeQueue = [
      {
        type: 'host-key',
        event: {
          challengeId: 'req-1',
          hostId: 'prod',
          hostLabel: 'Prod',
          hostname: '10.0.0.5',
          port: 22,
          algorithm: 'ssh-ed25519',
          fingerprint: 'SHA256:abc',
          mismatch: false,
        },
      },
    ];
    expect(ssh.activeChallenge?.event.challengeId).toBe('req-1');
  });
});
