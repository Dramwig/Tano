// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { pluginPermissions, type ExecutablePluginManifest } from '../plugins/extensions';
import type { ObjectPluginManifest } from '../plugins/plugins';
import {
  TANO_DECLARATIVE_CAPABILITIES,
  TANO_EXTRA_RUNTIME_CAPABILITIES,
  TANO_PERMISSION_TO_CAPABILITY,
  TANO_SDK_CAPABILITY_DESCRIPTORS,
  kernelCapabilityToPluginPermission,
  pluginManifestToKernelManifest,
  pluginManifestToKernelRequirements,
  pluginPermissionToKernelCapability,
  summarizeTanoCapabilities,
  tanoServiceCapabilityName,
} from './sdk-capabilities';

describe('tano.* SDK capability mapping', () => {
  it('maps every single PluginPermission bijectively to a canonical tano.* capability', () => {
    expect(Object.keys(TANO_PERMISSION_TO_CAPABILITY).sort()).toEqual([...pluginPermissions].sort());
    for (const permission of pluginPermissions) {
      const capability = pluginPermissionToKernelCapability(permission);
      expect(capability.startsWith('tano.')).toBe(true);
      expect(kernelCapabilityToPluginPermission(capability)).toBe(permission);
      expect(TANO_SDK_CAPABILITY_DESCRIPTORS.some((d) => d.capability === capability)).toBe(true);
    }
    expect(kernelCapabilityToPluginPermission('tano.unknown')).toBeNull();
  });

  it('maps declarative V1 object/relation/appearance manifests to kernel requires', () => {
    const v1: ObjectPluginManifest = {
      manifestVersion: 1,
      id: 'research',
      name: 'Research',
      version: '1.0.0',
      description: 'Research schema',
      objectTypes: [{ type: 'research.paper', label: 'Paper', fields: [] }],
      relationTypes: [
        {
          type: 'research.cites',
          label: 'Cites',
          sourceTypes: ['research.paper'],
          targetTypes: ['research.paper'],
          level: 2,
          plugin: 'research',
        },
      ],
      appearance: {
        version: 2,
        iconRefs: [{ id: 'paper-icons', label: 'Paper Icons' }],
      },
    };

    const seed = pluginManifestToKernelManifest(v1, { origin: 'workspace' });
    expect(seed).toMatchObject({
      id: 'research',
      version: '1.0.0',
      abi: 1,
      origin: 'workspace',
      domain: 'sandboxed',
      provides: [],
    });
    expect(seed.requires.map((r) => r.name)).toEqual([
      TANO_DECLARATIVE_CAPABILITIES.objectTypes,
      TANO_DECLARATIVE_CAPABILITIES.relationTypes,
      TANO_DECLARATIVE_CAPABILITIES.appearance,
    ]);
  });

  it('maps full Plugin V2 manifest with permissions, pathScopes, multi-view, codeBlockRenderers, fileHandlers, assistant, native, automations, and services', () => {
    const v2: ExecutablePluginManifest = {
      manifestVersion: 2,
      apiVersion: 1,
      id: 'excalidraw',
      name: 'Excalidraw',
      version: '2.1.0',
      description: 'Whiteboard plugin',
      objectTypes: [{ type: 'excalidraw.board', label: 'Board', fields: [] }],
      relationTypes: [],
      permissions: ['documents.read', 'documents.write', 'attachments.read', 'ui', 'network', 'native'],
      networkOrigins: ['https://cdn.example.com'],
      nativeCommands: ['export.svg'],
      commands: [{ id: 'open-board', label: 'Open Board' }],
      slashCommands: [{ id: 'board', label: 'Insert Board', command: 'open-board' }],
      views: [
        { id: 'canvas', label: 'Canvas', location: 'tab', layout: 'fill' },
        { id: 'preview', label: 'Preview', location: 'panel' },
      ],
      codeBlockRenderers: [{ languages: ['excalidraw'], view: 'preview', height: 320 }],
      fileHandlers: [{ extensions: ['.excalidraw.md'], mode: 'editor', view: 'canvas', command: 'open-board' }],
      assistantTools: [
        {
          name: 'summarize_board',
          label: 'Summarize board',
          description: 'Reads diagram nodes',
          effect: 'read',
          parameters: { type: 'object', properties: {} },
        },
      ],
      settingsSchema: [{ key: 'grid', label: 'Show Grid', type: 'boolean', default: true }],
      automations: [{ id: 'nightly-export', label: 'Nightly Export' }],
      services: [{ name: 'render', description: 'Render SVG' }],
      usesServices: [{ pluginId: 'math', service: 'eval', optional: true }],
    };

    const { requires, provides } = pluginManifestToKernelRequirements(v2, {
      pathScopes: ['boards/'],
    });
    expect(provides).toEqual([tanoServiceCapabilityName('excalidraw', 'render')]);

    const byName = new Map(requires.map((r) => [r.name, r]));
    expect(byName.get('tano.documents.read')?.config).toEqual({ pathScopes: ['boards/'] });
    expect(byName.get('tano.documents.write')?.config).toEqual({ pathScopes: ['boards/'] });
    expect(byName.get('tano.attachments.read')?.config).toEqual({ pathScopes: ['boards/'] });
    expect(byName.get('tano.network')?.config).toEqual({ origins: ['https://cdn.example.com'] });
    expect(byName.get('tano.native')?.config).toEqual({ commands: ['export.svg'] });
    expect(byName.get(TANO_EXTRA_RUNTIME_CAPABILITIES.automations)?.config).toEqual({
      automations: [{ id: 'nightly-export', label: 'Nightly Export' }],
    });
    expect(byName.get(TANO_DECLARATIVE_CAPABILITIES.views)?.config).toEqual({ views: v2.views });
    expect(byName.get(TANO_DECLARATIVE_CAPABILITIES.codeBlockRenderers)?.config).toEqual({
      codeBlockRenderers: v2.codeBlockRenderers,
    });
    expect(byName.get(TANO_DECLARATIVE_CAPABILITIES.fileHandlers)?.config).toEqual({
      fileHandlers: v2.fileHandlers,
    });
    expect(byName.get(TANO_DECLARATIVE_CAPABILITIES.assistantExtensions)?.config).toEqual({
      tools: v2.assistantTools,
    });
    expect(byName.get(TANO_DECLARATIVE_CAPABILITIES.settingsSchema)?.config).toEqual({
      fields: v2.settingsSchema,
    });
    expect(byName.get('tano.service.math.eval')).toEqual({
      name: 'tano.service.math.eval',
      optional: true,
    });

    const summaries = summarizeTanoCapabilities(requires);
    expect(summaries.some((line) => line.includes('限定目录：boards/'))).toBe(true);
    expect(summaries.some((line) => line.includes('https://cdn.example.com'))).toBe(true);
    expect(summaries.some((line) => line.includes('export.svg'))).toBe(true);
    expect(summaries.some((line) => line.includes('2 个沙箱视图'))).toBe(true);
  });
});
