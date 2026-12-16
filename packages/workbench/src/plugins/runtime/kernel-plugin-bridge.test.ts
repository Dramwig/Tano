// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  KERNEL_ABI_VERSION,
  SANDBOX_LIMITS,
  createKernel,
  type ModuleApproval,
  type ModuleVersion,
  type SandboxExecutor,
} from '@tano.page/kernel';
import { parsePluginPackage, type PluginPackage } from '@tano.page/protocol';
import { provideTanoSdkCapabilities, tanoSdkCapabilityNames } from '../../kernel-host/kernel/tano-sdk-capabilities';
import excalidrawBundle from '@tano.page/distro-docs/plugins/excalidraw/bundle.tano-plugin.json';
import presentationPreviewBundle from '@tano.page/distro-docs/plugins/presentation-preview/bundle.tano-plugin.json';
import wordPreviewBundle from '@tano.page/distro-docs/plugins/word-preview/bundle.tano-plugin.json';
import {
  buildKernelApprovalRequestForPlugin,
  convertPluginToKernelSandboxPackage,
  createUnifiedPluginBootGuard,
  requestKernelPluginApproval,
} from './kernel-plugin-bridge';

function createTestKernel() {
  const history = new Map<string, readonly ModuleVersion[]>();
  const approvals: ModuleApproval[] = [];
  const sandboxExecutor: SandboxExecutor = {
    start() {
      return {
        ready: Promise.resolve(),
        call: async () => null,
        ping: async () => {},
        probe: async () => undefined,
        terminate() {},
      };
    },
  };
  const kernel = createKernel({
    sandboxExecutor,
    bootGuard: { read: () => [], setPending() {} },
    moduleStore: {
      ids: () => [...history.keys()],
      history: (id) => history.get(id) ?? [],
      save: (id, versions) => {
        history.set(id, versions);
      },
    },
    approve: async (req) => {
      approvals.push(req);
      return true;
    },
  });

  return {
    kernel,
    approvals,
    async bootHost() {
      await kernel.load({
        manifest: {
          id: 'tano.sdk.host',
          version: '1.0.0',
          abi: KERNEL_ABI_VERSION,
          origin: 'factory',
          domain: 'trusted',
          provides: [...tanoSdkCapabilityNames],
        },
        activate(ctx) {
          provideTanoSdkCapabilities(ctx);
        },
      });
    },
  };
}

function loadTaskInsightsPluginPackage(): PluginPackage {
  const root = path.resolve(process.cwd(), 'examples/plugins/task-insights');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  delete manifest.$schema;
  return parsePluginPackage(
    JSON.stringify({
      packageVersion: 1,
      manifest,
      source: 'self.onActivate = () => {};',
      ui: {
        dashboard: {
          html: '<div id="task-insights"></div>',
          css: '.ti { display: block; }',
          source: 'console.log("task-insights");',
        },
      },
    }),
  );
}

afterEach(() => vi.useRealTimers());

describe('kernel-plugin-bridge (M6b Plugin V2 -> Kernel Module unification)', () => {
  it('converts and stages all 4 bundled plugins (excalidraw, word-preview, presentation-preview, task-insights) on @tano.page/kernel', async () => {
    const { kernel, bootHost } = createTestKernel();
    await bootHost();

    const bundled: Array<{ name: string; pkg: PluginPackage; expectExternalAssets: boolean }> = [
      {
        name: 'excalidraw',
        pkg: parsePluginPackage(JSON.stringify(excalidrawBundle)),
        expectExternalAssets: true,
      },
      {
        name: 'word-preview',
        pkg: parsePluginPackage(JSON.stringify(wordPreviewBundle)),
        expectExternalAssets: true,
      },
      {
        name: 'presentation-preview',
        pkg: parsePluginPackage(JSON.stringify(presentationPreviewBundle)),
        expectExternalAssets: true,
      },
      {
        name: 'task-insights',
        pkg: loadTaskInsightsPluginPackage(),
        expectExternalAssets: false,
      },
    ];

    for (const item of bundled) {
      const converted = await convertPluginToKernelSandboxPackage(item.pkg, { origin: 'community' });
      expect(converted.pkg.manifest.id).toBe(item.name);
      expect(converted.pkg.manifest.abi).toBe(KERNEL_ABI_VERSION);
      expect(converted.pkg.manifest.domain).toBe('sandboxed');
      expect(converted.bytes).toBeLessThanOrEqual(SANDBOX_LIMITS.sourceBytes);

      if (item.expectExternalAssets) {
        expect(converted.externalizedAssets.size).toBeGreaterThan(0);
        expect(converted.pkg.assets?.length ?? 0).toBeGreaterThan(0);
      }

      const staged = await kernel.stage(converted.pkg);
      expect(staged.ok, `${item.name} failed staging: ${staged.ok ? '' : staged.error}`).toBe(true);
    }
  });

  it('routes plugin approval requests through the unified kernel approval presenter and shares boot guard ledger', async () => {
    const excalidraw = parsePluginPackage(JSON.stringify(excalidrawBundle));
    const request = await buildKernelApprovalRequestForPlugin(excalidraw, {
      operation: 'install',
      origin: 'community',
      pathScopes: ['boards/'],
    });
    expect(request.manifest.id).toBe('excalidraw');
    expect(request.bindings.some((line) => line.includes('限定目录：boards/'))).toBe(true);

    const presenter = vi.fn(async () => true);
    const decision = await requestKernelPluginApproval(excalidraw, { presenter, origin: 'community' });
    expect(decision).toBe(true);
    expect(presenter).toHaveBeenCalledTimes(1);

    const memory = new Map<string, string>();
    const bootGuard = createUnifiedPluginBootGuard({
      getItem: (k) => memory.get(k) ?? null,
      setItem: (k, v) => {
        memory.set(k, v);
      },
    });
    expect(bootGuard.read()).toEqual([]);
    bootGuard.setPending('excalidraw', true);
    expect(bootGuard.read()).toEqual(['excalidraw']);
    bootGuard.setPending('excalidraw', false);
    expect(bootGuard.read()).toEqual([]);
  });
});
