// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  KERNEL_ABI_VERSION,
  createKernel,
  type CapabilityRequirement,
  type ModuleApproval,
  type ModuleVersion,
  type SandboxExecutor,
  type SandboxedModulePackage,
} from '@tano.page/kernel';
import {
  TANO_DECLARATIVE_CAPABILITIES,
  pluginManifestToKernelManifest,
  type ExecutablePluginManifest,
} from '@tano.page/protocol';
import { provideTanoSdkCapabilities, tanoSdkCapabilityNames } from './tano-sdk-capabilities';

const fakeSandboxExecutor: SandboxExecutor = {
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

function createTestKernel(options?: {
  onApproval?: (approval: ModuleApproval) => void;
  onBind?: (capability: string, moduleId: string) => () => void;
}) {
  const history = new Map<string, readonly ModuleVersion[]>();
  const kernel = createKernel({
    sandboxExecutor: fakeSandboxExecutor,
    bootGuard: { read: () => [], setPending() {} },
    moduleStore: {
      ids: () => [...history.keys()],
      history: (id) => history.get(id) ?? [],
      save: (id, versions) => {
        history.set(id, versions);
      },
    },
    approve: async (approval) => {
      options?.onApproval?.(approval);
      return true;
    },
  });
  return {
    kernel,
    async bootProvider() {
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
          provideTanoSdkCapabilities(ctx, {
            onBind: options?.onBind ? (cap, modId) => options.onBind!(cap, modId) : undefined,
          });
        },
      });
    },
  };
}

afterEach(() => vi.useRealTimers());

describe('provideTanoSdkCapabilities', () => {
  it('stages, describes, binds, and disposes a full multi-view + external-assets Plugin V2 module in @tano.page/kernel', async () => {
    vi.useFakeTimers();
    const approvals: ModuleApproval[] = [];
    const bound: string[] = [];
    const disposed: string[] = [];
    const { kernel, bootProvider } = createTestKernel({
      onApproval: (approval) => approvals.push(approval),
      onBind: (cap, modId) => {
        bound.push(`${modId}:${cap}`);
        return () => disposed.push(`${modId}:${cap}`);
      },
    });
    await bootProvider();

    const pluginManifest: ExecutablePluginManifest = {
      manifestVersion: 2,
      apiVersion: 1,
      id: 'excalidraw',
      name: 'Excalidraw',
      version: '2.0.0',
      description: 'Whiteboard',
      objectTypes: [{ type: 'excalidraw.board', label: '白板', fields: [] }],
      relationTypes: [],
      permissions: ['documents.read', 'documents.write', 'ui', 'network', 'native'],
      networkOrigins: ['https://cdn.example.com'],
      nativeCommands: ['export.svg'],
      commands: [{ id: 'open-board', label: '打开白板' }],
      views: [
        { id: 'canvas', label: '画布', location: 'tab', layout: 'fill' },
        { id: 'preview', label: '预览', location: 'panel' },
      ],
      codeBlockRenderers: [{ languages: ['excalidraw'], view: 'preview', height: 300 }],
      fileHandlers: [{ extensions: ['.excalidraw.md'], mode: 'editor', view: 'canvas', command: 'open-board' }],
      assistantTools: [
        {
          name: 'read_board',
          label: '读取白板',
          description: '读取当前白板元素',
          effect: 'read',
          parameters: { type: 'object', properties: {} },
        },
      ],
      settingsSchema: [{ key: 'grid', label: '显示网格', type: 'boolean', default: true }],
      automations: [{ id: 'sync-svg', label: '导出 SVG' }],
    };

    const seed = pluginManifestToKernelManifest(pluginManifest, {
      origin: 'user',
      pathScopes: ['boards/'],
    });
    const pkg: SandboxedModulePackage = {
      manifest: {
        ...seed,
        requires: seed.requires as CapabilityRequirement[],
      },
      worker: 'self.kernel = self.kernel || {};',
      views: {
        canvas: { html: '<div id="canvas"></div>', css: '', source: 'console.log("canvas");' },
        preview: { html: '<div id="preview"></div>', css: '', source: 'console.log("preview");' },
      },
      assets: [
        {
          path: 'assets/excalidraw.wasm',
          digest: 'a'.repeat(64),
          bytes: 3_700_000,
          mimeType: 'application/wasm',
        },
      ],
    };

    const staged = await kernel.stage(pkg);
    if (!staged.ok) throw new Error(staged.error);
    expect(staged.report.errors).toEqual([]);

    const installing = kernel.install(staged.draftId);
    await vi.advanceTimersByTimeAsync(10_000);
    const installed = await installing;
    expect(installed.ok).toBe(true);
    expect(approvals).toHaveLength(1);
    const descriptions = approvals[0]!.bindings;
    expect(descriptions.some((line) => line.includes('限定目录：boards/'))).toBe(true);
    expect(descriptions.some((line) => line.includes('https://cdn.example.com'))).toBe(true);
    expect(descriptions.some((line) => line.includes('export.svg'))).toBe(true);
    expect(descriptions.some((line) => line.includes('注册 2 个沙箱视图'))).toBe(true);
    expect(descriptions.some((line) => line.includes('注册 1 个代码块渲染器'))).toBe(true);
    expect(descriptions.some((line) => line.includes('注册 1 个文件打开器'))).toBe(true);
    expect(bound.length).toBeGreaterThan(0);

    await kernel.unload('excalidraw');
    expect(disposed.length).toBe(bound.length);
  });

  it('rejects invalid pathScopes, non-HTTPS origins, and undeclared codeBlockRenderer views during staging', async () => {
    const onApproval = vi.fn();
    const { kernel, bootProvider } = createTestKernel({ onApproval });
    await bootProvider();

    const badPkg: SandboxedModulePackage = {
      manifest: {
        id: 'bad.mod',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'user',
        domain: 'sandboxed',
        requires: [
          { name: 'tano.documents.read', config: { pathScopes: ['../escape'] } },
          { name: 'tano.network', config: { origins: ['http://insecure.example.com'] } },
          {
            name: TANO_DECLARATIVE_CAPABILITIES.codeBlockRenderers,
            config: { codeBlockRenderers: [{ languages: ['chart'], view: 'missing-view' }] },
          },
        ],
      },
      worker: 'console.log(1);',
    };

    const staged = await kernel.stage(badPkg);
    expect(staged.ok).toBe(false);
    expect(staged.report?.errors.length ?? 0).toBeGreaterThanOrEqual(3);
    expect(onApproval).not.toHaveBeenCalled();
  });
});
