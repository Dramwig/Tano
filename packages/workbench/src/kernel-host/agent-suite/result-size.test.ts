// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { AGENT_HARNESS, createKernel, packageBytes, SANDBOX_LIMITS, type ModuleVersion } from '@tano.page/kernel';
import { expect, it } from 'vitest';
import { factoryAgentSuite } from './index';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

it('keeps every factory kernel tool result below the assistant limit with a near-limit module', async () => {
  const versions = new Map<string, readonly ModuleVersion[]>();
  const kernel = createKernel({
    factoryAgentSuite,
    approve: async () => true,
    bootGuard: { read: () => [], setPending() {} },
    moduleStore: {
      ids: () => [...versions.keys()], history: id => versions.get(id) ?? [],
      save: (id, entries) => { versions.set(id, entries); },
    },
    stageCheck: pkg => ({
      errors: [],
      warnings: pkg.manifest.version === '2'
        ? Array.from({ length: 30 }, () => ({ code: 'notice', location: 'worker', message: '\u0001'.repeat(10_000) }))
        : [],
    }),
    sandboxExecutor: {
      start(pkg, host) {
        let methods: Record<string, (...args: unknown[]) => unknown> = {};
        const ready = pkg.manifest.id === factoryAgentSuite.manifest.id
          ? new AsyncFunction('kernel', pkg.worker)({
            manifest: pkg.manifest,
            capability: (name: string) => new Proxy({}, {
              get: (_, method: string) => (...args: unknown[]) => host.onCall({ kind: 'capability', name, method, args }),
            }),
            async provide(name: string, implementation: typeof methods) {
              methods = implementation;
              await host.onCall({ kind: 'provide', name, methods: Object.keys(methods) });
            },
          })
          : Promise.resolve();
        return {
          ready, ping: async () => {}, probe: async () => undefined, terminate() {},
          async call(name, method, args) {
            if (name !== AGENT_HARNESS) throw new Error('Unexpected fixture provider');
            return methods[method]!(...args);
          },
        };
      },
    },
  });
  await kernel.restoreAfterBoot();
  const configSchema = { type: 'object', properties: { title: { type: 'string' } } };
  for (let index = 0; index < 30; index++) {
    const capability = `test.contribution${index}`;
    await kernel.load({
      manifest: {
        id: `test.inspection${index}`, abi: 1, origin: 'factory', domain: 'trusted', version: '1', provides: [capability],
      },
      activate(ctx) {
        ctx.provide(capability, { read() {}, write() {} }, {
          reads: ['read'],
          writes: ['write'],
          documentation: { description: 'A test contribution.', configSchema },
          binding: { validate() {}, describe: () => [], bind: () => () => {} },
        });
      },
    });
  }
  const turn = kernel.harness()!;
  const exercised = new Set<string>();
  const tool = async (name: string, args = {}) => {
    const result = await turn.execute(name, args);
    expect(bytes(result), name).toBeLessThan(64_000);
    exercised.add(name);
    return result as Record<string, any>;
  };
  const id = 'test.large-source';
  const manifest = { id, version: '1', origin: 'user', domain: 'sandboxed', abi: 1 } as const;
  const worker = '// ' + 'x'.repeat(SANDBOX_LIMITS.sourceBytes - 1100) + '\n// end';
  expect(packageBytes({ manifest, worker }).length).toBeGreaterThan(SANDBOX_LIMITS.sourceBytes - 1200);
  try {
    expect(await tool('kernel_inspect')).toMatchObject({ truncationNotice: expect.stringContaining('id') });
    expect((await tool('kernel_capabilities')).capabilities).toContainEqual({
      name: 'test.contribution0',
      description: 'A test contribution.',
      reads: ['read'],
      writes: ['write'],
      supportsConfig: true,
      configSchema,
    });
    const created = await tool('kernel_create_module', { manifest });
    const { copyId } = created;
    expect(await tool('kernel_write_module_file', { copyId, path: 'worker.js', content: worker })).toMatchObject({ ok: true });
    const first = await tool('kernel_stage', { copyId });
    expect(await tool('kernel_install', { draftId: first.draftId })).toMatchObject({ ok: true, version: '1' });
    expect(await tool('kernel_inspect', { id })).toMatchObject({ modules: [{ manifest: { id }, state: 'active' }] });
    const { copyId: checked } = await tool('kernel_checkout', { id });
    expect(await tool('kernel_read_module_source', { ref: checked })).toMatchObject({
      manifest: { version: '1' }, readHint: expect.stringContaining('kernel_read_module_file'),
    });
    const read = await tool('kernel_read_module_file', { ref: checked, path: 'worker.js' });
    expect(read).toMatchObject({ nextOffset: 1, nextColumn: expect.any(Number) });
    expect(bytes(read)).toBeLessThanOrEqual(24_000);
    const metadata = await tool('kernel_read_module_file', { ref: checked, path: 'manifest.json' });
    expect(await tool('kernel_edit_module_file', {
      copyId: checked, path: 'manifest.json', oldText: '"version": "1"', newText: '"version": "2"', baseHash: metadata.baseHash,
    })).toMatchObject({ ok: true });
    const second = await tool('kernel_stage', { copyId: checked });
    expect(second.report.warnings.at(-1).code).toBe('truncated');
    expect(await tool('kernel_install', { draftId: second.draftId })).toMatchObject({ ok: true, version: '2' });
    expect(await tool('kernel_rollback', { id })).toMatchObject({ ok: true, version: '1' });
    expect(await tool('kernel_discard_copy', { copyId: checked })).toMatchObject({ discarded: true });
    expect(await tool('kernel_exit_takeover')).toMatchObject({ ok: true });
    expect(exercised).toEqual(new Set(turn.description.tools.map(tool => tool.name)));
    expect(exercised.size).toBe(13);
  } finally {
    await turn.finish(true);
  }
}, 15_000);
