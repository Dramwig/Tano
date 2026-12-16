// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { createCapabilityBridge } from '@tano.page/workbench/kernel-host/factory/capability-bridge';
import { listDistroSandboxModules } from './distro-manifest';
import { createPluginV2DistroSandboxLoader } from '@tano.page/workbench/kernel-host/factory/sandbox-loader';

describe('capability bridge provider ownership', () => {
  it('rejects a second module providing the same capability but allows same-module hot swap', () => {
    const bridge = createCapabilityBridge();
    const withdrawOld = bridge.registerTrustedCapability('tano.git', 'git.query');
    expect(() => bridge.registerTrustedCapability('tano.other', 'git.query')).toThrow('tano.git');

    // Hot swap: the new version binds before the old one is withdrawn.
    const withdrawNew = bridge.registerTrustedCapability('tano.git', 'git.query');
    withdrawOld();
    expect(bridge.listTrustedCapabilities()).toHaveLength(1);
    withdrawNew();
    expect(bridge.listTrustedCapabilities()).toHaveLength(0);
    expect(() => bridge.registerTrustedCapability('tano.other', 'git.query')).not.toThrow();
  });
});

describe('pinned factory sandbox digests', () => {
  it('every factory sandboxed module loads against its build-time pinned digest', async () => {
    const entries = listDistroSandboxModules();
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(entry.sandboxLoader?.expectedDigest, `${entry.id} has no pinned digest; run npm run distro:digests`).toMatch(/^[a-f0-9]{64}$/);
      // Vitest does not process CSS, so `?raw` CSS imports of kernel seeds (agent.chat) are empty
      // here; their pins are verified against the real files by `npm run distro:digests:check`.
      if (entry.sandboxLoader!.format !== 'plugin-v2') continue;
      const loaded = await entry.sandboxLoader!.load();
      expect(loaded.digest).toBe(entry.sandboxLoader!.expectedDigest);
    }
  });

  it('refuses a bundle that drifts from its pin', async () => {
    const [word] = listDistroSandboxModules().filter((entry) => entry.id === 'word-preview');
    const original = (await word!.sandboxLoader!.load()).pluginPackage!;
    const tampered = createPluginV2DistroSandboxLoader({
      id: 'word-preview',
      expectedDigest: word!.sandboxLoader!.expectedDigest,
      loadBundle: async () => ({ ...original, source: `${original.source}\n// tampered` }),
    });
    await expect(tampered.load()).rejects.toThrow('摘要校验失败');
  });
});
