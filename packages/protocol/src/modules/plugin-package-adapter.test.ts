// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { PluginPackage } from '../plugins/extensions';
import {
  convertPluginPackageToKernelPackage,
  isKernelSandboxPackageShape,
  parseUnifiedModuleOrPluginPackage,
  summarizeUnifiedModuleManifest,
} from './plugin-package-adapter';

describe('Plugin V2 -> Kernel Module unified adapter', () => {
  it('automatically converts a multi-view Plugin V2 package into ABI 1 SandboxedModulePackage', () => {
    const legacyPkg: PluginPackage = {
      packageVersion: 1,
      manifest: {
        manifestVersion: 2,
        apiVersion: 1,
        id: 'task-insights',
        name: '任务洞察',
        version: '1.2.0',
        description: 'Task analytics',
        objectTypes: [],
        relationTypes: [],
        permissions: ['documents.read', 'ui', 'storage'],
        networkOrigins: [],
        nativeCommands: [],
        commands: [{ id: 'open', label: '打开任务洞察' }],
        views: [
          { id: 'dashboard', label: '仪表板', location: 'tab' },
          { id: 'summary', label: '摘要', location: 'panel' },
        ],
      },
      source: 'self.onActivate = () => {};',
      ui: {
        dashboard: { html: '<div id="dash"></div>', css: '', source: 'console.log("dash");' },
        summary: { html: '<div id="sum"></div>', css: '', source: 'console.log("sum");' },
      },
    };

    const parsed = parseUnifiedModuleOrPluginPackage(JSON.stringify(legacyPkg), {
      origin: 'community',
      pathScopes: ['projects/'],
      assets: [
        {
          path: 'assets/chart.wasm',
          digest: 'a'.repeat(64),
          bytes: 512_000,
          mimeType: 'application/wasm',
        },
      ],
    });

    expect(parsed.format).toBe('legacy-plugin-v2');
    expect(isKernelSandboxPackageShape(parsed.kernelPackage)).toBe(true);
    expect(parsed.kernelPackage.manifest).toMatchObject({
      id: 'task-insights',
      version: '1.2.0',
      abi: 1,
      origin: 'community',
      domain: 'sandboxed',
    });
    expect(Object.keys(parsed.kernelPackage.views ?? {})).toEqual(['dashboard', 'summary']);
    expect(parsed.kernelPackage.assets).toHaveLength(1);

    const summary = summarizeUnifiedModuleManifest(parsed.kernelPackage.manifest);
    expect(summary.pathScopes).toEqual(['projects/']);
    expect(summary.isHighRisk).toBe(false);
    expect(summary.capabilitySummaries.some((s) => s.includes('2 个沙箱视图'))).toBe(true);
  });

  it('recognizes native kernel ABI 1 packages without altering them and classifies high-risk capabilities', () => {
    const kernelPkg = {
      manifest: {
        id: 'team.exporter',
        version: '1.0.0',
        abi: 1,
        origin: 'workspace',
        domain: 'sandboxed',
        requires: [
          { name: 'tano.documents.write', config: { pathScopes: ['exports/'] } },
          { name: 'tano.network', config: { origins: ['https://api.example.com'] } },
          { name: 'tano.native', config: { commands: ['pandoc.convert'] } },
        ],
      },
      worker: 'console.log("exporter");',
    };

    const parsed = parseUnifiedModuleOrPluginPackage(JSON.stringify(kernelPkg));
    expect(parsed.format).toBe('kernel-abi-1');
    expect(parsed.legacyPluginPackage).toBeUndefined();

    const summary = summarizeUnifiedModuleManifest(parsed.kernelPackage.manifest);
    expect(summary.isHighRisk).toBe(true);
    expect(summary.highRiskCapabilities).toEqual(['tano.documents.write', 'tano.network', 'tano.native']);
    expect(summary.networkOrigins).toEqual(['https://api.example.com']);
    expect(summary.nativeCommands).toEqual(['pandoc.convert']);
    expect(summary.pathScopes).toEqual(['exports/']);
  });

  it('converts declarative V1 object plugins with a no-op worker placeholder', () => {
    const v1: PluginPackage = {
      packageVersion: 1,
      manifest: {
        manifestVersion: 1,
        id: 'research',
        name: 'Research',
        version: '1.0.0',
        description: 'Papers',
        objectTypes: [{ type: 'research.paper', label: 'Paper', fields: [] }],
        relationTypes: [],
      },
    };
    const converted = convertPluginPackageToKernelPackage(v1);
    expect(converted.manifest.id).toBe('research');
    expect(converted.manifest.requires.map((r) => r.name)).toEqual(['tano.schema.object-types']);
    expect(converted.worker).toContain('Declarative');
  });
});
