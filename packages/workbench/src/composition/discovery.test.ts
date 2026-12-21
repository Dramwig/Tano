// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from 'vitest';
import { parsePluginManifest } from '@tano.page/protocol';
import { validateDistroManifest } from '../kernel-host/factory/distro-manifest-schema';
import { activationSearch } from './discovery';
import { resolveActivationHints } from './index';
import type { CompositionSession } from './session';

it('discovers validated Plugin V2 metadata without loading or running a command', async () => {
  const load = vi.fn(async () => { throw new Error('must not load'); });
  const pluginManifest = parsePluginManifest({
    manifestVersion: 2, apiVersion: 1, id: 'reader', name: 'Reader', version: '1.0.0',
    description: 'Preview', objectTypes: [], relationTypes: [], permissions: [], nativeCommands: [],
    networkOrigins: [], commands: [], views: [],
    activationHints: { commands: ['demo.open'], extensions: ['.abc.json'], schemes: ['abc'] },
  });
  const product = validateDistroManifest({
    manifestVersion: 1, id: 'test', name: 'Test', version: '1.0.0', shell: ['shell'],
    modules: [{ id: 'reader', domain: 'sandboxed', sandboxLoader: {
      format: 'plugin-v2', pluginManifest, lockedDigest: () => undefined, load,
    } }],
  });
  const context = { platform: 'web' } as const;
  const propose = vi.fn(async () => 'cancelled');
  const session = { product, context, enabled: [], propose, busy: { value: false } } as unknown as CompositionSession;
  for (const resource of ['example.ABC.JSON', 'abc:item']) {
    expect(resolveActivationHints(product, context, [], { resource })).toEqual(['reader']);
    expect(resolveActivationHints(product, context, ['reader'], { resource })).toEqual([]);
  }
  expect(activationSearch(session, '> ')).toEqual([]);
  expect(activationSearch(session, 'other')).toEqual([]);
  const result = activationSearch(session, '> demo.op');
  expect(result).toHaveLength(1);
  expect(propose).not.toHaveBeenCalled();
  expect(await result[0].run()).toBe('cancelled');
  expect(propose).toHaveBeenCalledWith({ enable: ['reader'], disable: [], reason: expect.any(String) }, false);
  expect(load).not.toHaveBeenCalled();
});
